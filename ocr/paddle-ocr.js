/* ========== PaddleOCR PP-OCRv5 ONNX 浏览器推理管线 ========== */

let ocrInstance = null;  // 单例
let ortModule = null;    // ORT Web 模块（动态导入缓存）

class PaddleOCR {
  constructor() {
    this.detSession = null;
    this.recSession = null;
    this.chars = [];     // 字符字典
    this.ready = false;
  }

  /** 初始化：动态导入ORT → 加载ONNX模型 → 创建推理会话 */
  async init(basePath, onProgress) {
    if (this.ready) return;

    const report = (msg) => { if (onProgress) onProgress(msg); };

    // 获取 ORT：沙盒环境通过 script 标签全局加载，否则动态导入 ESM
    if (!ortModule) {
      if (typeof globalThis.ort !== 'undefined' && globalThis.ort.InferenceSession) {
        ortModule = globalThis.ort; // 沙盒环境：ort.all.min.js 全局加载
      } else {
        report('加载推理引擎(ORT Web)...');
        ortModule = await import(basePath + 'ort.wasm.bundle.min.mjs');
      }
    }
    const ort = (ortModule.default && ortModule.default.InferenceSession)
      ? ortModule.default : ortModule;

    report('配置推理后端...');
    ort.env.wasm.wasmPaths = basePath;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false; // 禁用 JSEP，只用基础 WASM

    // 加载模型文件
    report('加载检测模型(4.7MB)...');
    const [detBuf, recBuf, keysText] = await Promise.all([
      fetch(basePath + 'det.onnx').then(r => r.arrayBuffer()),
      fetch(basePath + 'rec.onnx').then(r => r.arrayBuffer()),
      fetch(basePath + 'keys.txt').then(r => r.text())
    ]);

    report('加载识别模型(16MB)...');
    this.chars = keysText.split(/\r?\n/).filter(c => c.length > 0);

    // 创建推理会话
    report('初始化检测会话...');
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    this.detSession = await ort.InferenceSession.create(detBuf, opts);

    report('初始化识别会话...');
    this.recSession = await ort.InferenceSession.create(recBuf, opts);

    // 将 ort 引用保存到实例，供后续使用
    this._ort = ort;

    this.ready = true;
    report('模型就绪');
  }

  /** 主入口：识别图片，返回带空间排布的文字（保留表格结构） */
  async recognize(dataUrl) {
    if (!this.ready) throw new Error('OCR模型未初始化');

    const img = await this._loadImage(dataUrl);
    if (img.width < 32 || img.height < 32) return '';

    const boxes = await this._detect(img);

    if (boxes.length === 0) return '';

    // 逐区域识别，保留坐标（用原图裁剪，不经增强处理）
    const items = [];
    for (const box of boxes) {
      const crop = this._cropImage(img, box);
      const text = await this._recognize(crop);
      if (text) items.push({ text, x: box.x, y: box.y, h: box.h });
    }

    if (items.length === 0) return '';

    // 按 y 坐标分行（y 差值小于两个框中较矮高度的 50% 视为同行）
    items.sort((a, b) => a.y - b.y);
    const rows = [];
    for (const item of items) {
      let placed = false;
      for (const row of rows) {
        const refH = row.avgH;
        const threshold = Math.min(item.h, refH) * 0.5;
        if (Math.abs(item.y - row.refY) < threshold) {
          row.items.push(item);
          // 更新行参考 y 和平均高度
          row.refY = (row.refY * (row.items.length - 1) + item.y) / row.items.length;
          row.avgH = (row.avgH * (row.items.length - 1) + item.h) / row.items.length;
          placed = true;
          break;
        }
      }
      if (!placed) {
        rows.push({ refY: item.y, avgH: item.h, items: [item] });
      }
    }

    // 每行按 x 排序，用空格还原水平位置
    const lines = [];
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      let line = '';
      let lastEnd = 0;
      for (const item of row.items) {
        // 每个字符约 8px 宽（按图片宽度估算）
        const charW = Math.max(6, Math.round(img.width / 120));
        const col = Math.round(item.x / charW);
        const gap = Math.max(0, col - lastEnd);
        line += ' '.repeat(gap) + item.text;
        lastEnd = col + item.text.length;
      }
      lines.push(line.trimEnd());
    }

    return lines.join('\n');
  }

  // ────────────────────────────────────
  //  检测：预处理 → 推理 → DB 后处理 → 文本框
  // ────────────────────────────────────

  /** 图像增强：CLAHE 风格对比度拉伸 + 边缘填充（参考 ChineseOCR_Lite） */
  _enhanceImage(img) {
    const padSize = 12; // 白边填充，解决边缘文字漏检
    const eW = img.width + padSize * 2;
    const eH = img.height + padSize * 2;

    const canvas = document.createElement('canvas');
    canvas.width = eW;
    canvas.height = eH;
    const ctx = canvas.getContext('2d');

    // 白色背景填充
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, eW, eH);

    // 绘制原图到中央（带偏移）
    ctx.drawImage(img, padSize, padSize);

    // 读取像素，做 CLAHE 风格对比度拉伸
    const imageData = ctx.getImageData(0, 0, eW, eH);
    const pixels = imageData.data;

    // 只从原图区域采样直方图（排除白边，避免 maxVal 恒为 255）
    let minVal = 255, maxVal = 0;
    for (let y = padSize; y < img.height + padSize; y++) {
      for (let x = padSize; x < img.width + padSize; x++) {
        const i = (y * eW + x) * 4;
        const gray = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        if (gray < minVal) minVal = gray;
        if (gray > maxVal) maxVal = gray;
      }
    }

    // 对比度拉伸（仅当范围过窄时，如低对比度文字）
    if (maxVal - minVal > 20 && maxVal - minVal < 200) {
      const scale = 255 / (maxVal - minVal);
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i]     = Math.min(255, Math.max(0, (pixels[i]     - minVal) * scale));
        pixels[i + 1] = Math.min(255, Math.max(0, (pixels[i + 1] - minVal) * scale));
        pixels[i + 2] = Math.min(255, Math.max(0, (pixels[i + 2] - minVal) * scale));
      }
      ctx.putImageData(imageData, 0, 0);
    }

    return canvas;
  }

  async _detect(img) {
    // 先将原图缩放到模型输入尺寸（1024以内），再做增强，大幅减少像素处理量
    const [dlW, dlH] = this._detResize(img.width, img.height);

    // 缩放到检测尺寸
    const resized = document.createElement('canvas');
    resized.width = dlW;
    resized.height = dlH;
    const rCtx = resized.getContext('2d');
    rCtx.drawImage(img, 0, 0, dlW, dlH);

    // 在缩小后的图像上做增强（像素量仅为原图的 1/4~1/16）
    const enhanced = this._enhanceImage(resized);

    // 缩放到 32 对齐
    const [w, h] = this._detResize(enhanced.width, enhanced.height);

    const tensor = this._imageToTensor(enhanced, w, h,
      [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);

    const inputName = this.detSession.inputNames[0];
    const feeds = { [inputName]: tensor };

    const results = await this.detSession.run(feeds);
    const output = results[this.detSession.outputNames[0]];

    // 传递所有中间尺寸，后处理需要正确的坐标系转换
    return this._detPostProcess(output, img.width, img.height, enhanced.width, enhanced.height, dlW, dlH, w, h);
  }

  /** 检测预处理：计算 resize 尺寸 */
  _detResize(origW, origH) {
    // 参考 ChineseOCR_Lite：长边最大 1024（平衡精度与速度）
    const maxDim = 1024;
    const minShort = 32;
    const ratio = Math.min(maxDim / Math.max(origW, origH), 1.0);
    let w = Math.max(Math.round(origW * ratio), minShort);
    let h = Math.max(Math.round(origH * ratio), minShort);
    // 对齐到 32 的倍数
    w = Math.ceil(w / 32) * 32;
    h = Math.ceil(h / 32) * 32;
    return [w, h];
  }

  /** DB 后处理：概率图 → 二值图 → 轮廓 → 文本框（含 boxScore 过滤）
   *  @param {number} origW/origH — 原始图片尺寸
   *  @param {number} enhW/enhH — 增强后尺寸（缩放+白边填充）
   *  @param {number} dlW/dlH — 第一次缩放的中间尺寸（增强前）
   *  @param {number} modelW/modelH — 模型输入尺寸（32对齐后的最终尺寸）
   */
  _detPostProcess(output, origW, origH, enhW, enhH, dlW, dlH, modelW, modelH) {
    const data = output.cpuData;
    const shape = output.dims;
    const h = shape[2];
    const w = shape[3];

    // 阈值二值化（boxThresh=0.3）
    const threshold = 0.3;
    const bitmap = new Uint8Array(h * w);
    for (let i = 0; i < h * w; i++) {
      bitmap[i] = data[i] > threshold ? 1 : 0;
    }

    const visited = new Uint8Array(h * w);
    const boxes = [];

    // 模型坐标 → 增强图像坐标
    const sxEnh = enhW / w;
    const syEnh = enhH / h;
    // 增强图像 → 中间缩放图像（减去白边）
    const padSize = (enhW - dlW) / 2;
    // 中间缩放图像 → 原图
    const sxOrig = origW / dlW;
    const syOrig = origH / dlH;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (bitmap[idx] === 0 || visited[idx] === 1) continue;

        let minX = x, maxX = x, minY = y, maxY = y;
        let count = 0;
        let scoreSum = 0;
        const queue = [[x, y]];
        visited[idx] = 1;

        while (queue.length > 0) {
          const [cx, cy] = queue.shift();
          count++;
          scoreSum += data[cy * w + cx];
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (const [nx, ny] of [[cx+1,cy],[cx-1,cy],[cx,cy+1],[cx,cy-1]]) {
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const ni = ny * w + nx;
            if (bitmap[ni] === 1 && visited[ni] === 0) {
              visited[ni] = 1;
              queue.push([nx, ny]);
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (bh < 8 || bw < 5 || count < 30) continue;

        const boxScore = scoreSum / count;
        if (boxScore < 0.3) continue;

        // 坐标系转换：模型 → 增强 → 中间缩放 → 原图
        const enhX = Math.round(minX * sxEnh);
        const enhY = Math.round(minY * syEnh);
        const enhW2 = Math.round(bw * sxEnh);
        const enhH2 = Math.round(bh * syEnh);

        // 减去白边得到中间缩放坐标
        const midX = Math.max(0, enhX - padSize);
        const midY = Math.max(0, enhY - padSize);
        const midW = enhW2;
        const midH = enhH2;

        // 缩放到原图坐标
        const clampedX = Math.round(midX * sxOrig);
        const clampedY = Math.round(midY * syOrig);
        const clampedW = Math.round(midW * sxOrig);
        const clampedH = Math.round(midH * syOrig);

        if (clampedW <= 0 || clampedH <= 0) continue;
        if (clampedX >= origW || clampedY >= origH) continue;

        boxes.push({
          x: Math.max(0, clampedX),
          y: Math.max(0, clampedY),
          w: Math.min(origW - clampedX, clampedW),
          h: Math.min(origH - clampedY, clampedH)
        });
      }
    }

    boxes.sort((a, b) => a.y - b.y);
    return this._deduplicateBoxes(boxes);
  }

  /** 去除高度重叠的重复框 */
  _deduplicateBoxes(boxes) {
    if (boxes.length <= 1) return boxes;
    const result = [boxes[0]];
    for (let i = 1; i < boxes.length; i++) {
      const prev = result[result.length - 1];
      const curr = boxes[i];
      // 垂直重叠超过 50% → 保留较宽的那个
      const overlap = Math.min(prev.y + prev.h, curr.y + curr.h) - Math.max(prev.y, curr.y);
      if (overlap > 0 && overlap / Math.min(prev.h, curr.h) > 0.5) {
        if (curr.w > prev.w) result[result.length - 1] = curr;
      } else {
        result.push(curr);
      }
    }
    return result;
  }

  // ─────────────────────────────────────
  //  识别：裁剪（含 unClipRatio 膨胀）→ 预处理 → 推理 → CTC 解码
  // ─────────────────────────────────────

  _cropImage(img, box) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    // unClipRatio 文本框膨胀（参考 ChineseOCR_Lite unClipRatio=1.5~2.0）
    // 使用 1.5x 膨胀避免切断文字
    const expandW = Math.round(box.w * 0.25); // (1.5-1)/2 = 0.25 各边
    const expandH = Math.round(box.h * 0.25);
    const sx = Math.max(0, box.x - expandW);
    const sy = Math.max(0, box.y - expandH);
    const sw = Math.min(img.width - sx, box.w + expandW * 2);
    const sh = Math.min(img.height - sy, box.h + expandH * 2);
    canvas.width = sw;
    canvas.height = sh;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas;
  }

  async _recognize(canvas) {
    // PP-OCRv5 rec 模型要求固定输入高度 48px
    const targetH = 48;
    const ratio = targetH / canvas.height;
    let w = Math.round(canvas.width * ratio);
    w = Math.max(w, 8); // 最短宽度

    const tensor = this._imageToTensor(canvas, w, targetH,
      [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);

    const inputName = this.recSession.inputNames[0];
    const feeds = { [inputName]: tensor };

    const results = await this.recSession.run(feeds);
    const output = results[this.recSession.outputNames[0]]; // shape [1, T, nclass]

    return this._ctcDecode(output);
  }

  /** CTC greedy decode（正确处理连续重复字符） */
  _ctcDecode(output) {
    const data = output.cpuData; // Float32Array
    const dims = output.dims;     // [1, T, nclass]
    const T = dims[1];
    const nclass = dims[2];

    let prev = -1;
    let result = '';

    for (let t = 0; t < T; t++) {
      // argmax
      let maxIdx = 0;
      let maxVal = data[t * nclass];
      for (let c = 1; c < nclass; c++) {
        const v = data[t * nclass + c];
        if (v > maxVal) { maxVal = v; maxIdx = c; }
      }

      if (maxIdx === 0) {
        // blank：重置 prev，允许下一帧输出任何字符
        prev = -1;
      } else if (maxIdx < this.chars.length + 1) {
        if (maxIdx !== prev) {
          // 新字符：直接输出
          result += this.chars[maxIdx - 1];
          prev = maxIdx;
        }
        // maxIdx === prev 时跳过（CTC 合并连续相同字符）
      }
    }

    return result;
  }

  // ───────────────────────────────────────
  //  工具方法
  // ───────────────────────────────────────

  _loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  /** Canvas/Image → NCHW Float32 tensor，标准化 */
  _imageToTensor(img, w, h, mean, std) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    const pixels = imageData.data; // RGBA

    const n = 3 * h * w;
    const data = new Float32Array(n);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const srcIdx = (y * w + x) * 4;
        const r = pixels[srcIdx] / 255.0;
        const g = pixels[srcIdx + 1] / 255.0;
        const b = pixels[srcIdx + 2] / 255.0;

        const dstR = (y * w + x);
        const dstG = (h * w) + (y * w + x);
        const dstB = (2 * h * w) + (y * w + x);

        data[dstR] = (r - mean[0]) / std[0];
        data[dstG] = (g - mean[1]) / std[1];
        data[dstB] = (b - mean[2]) / std[2];
      }
    }

    return new this._ort.Tensor('float32', data, [1, 3, h, w]);
  }
}

/** 获取 OCR 单例，onProgress 回调接收步骤描述 */
async function getOcrInstance(basePath, onProgress) {
  if (!ocrInstance) {
    ocrInstance = new PaddleOCR();
    await ocrInstance.init(basePath, onProgress);
  }
  return ocrInstance;
}
