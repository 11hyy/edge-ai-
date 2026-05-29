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
    const boxes = await this._detect(img);

    if (boxes.length === 0) return '';

    // 逐区域识别，保留坐标
    const items = [];
    for (const box of boxes) {
      const crop = this._cropImage(img, box);
      const text = await this._recognize(crop);
      if (text) items.push({ text, x: box.x, y: box.y, h: box.h });
    }

    if (items.length === 0) return '';

    // 按 y 坐标分行（y 差值小于行高 60% 视为同行）
    items.sort((a, b) => a.y - b.y);
    const rows = [];
    for (const item of items) {
      const avgH = item.h;
      let placed = false;
      for (const row of rows) {
        if (Math.abs(item.y - row.refY) < avgH * 0.6) {
          row.items.push(item);
          row.refY = (row.refY + item.y) / 2;
          placed = true;
          break;
        }
      }
      if (!placed) {
        rows.push({ refY: item.y, items: [item] });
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

  // ───────────────────────────────────────
  //  检测：预处理 → 推理 → DB 后处理 → 文本框
  // ───────────────────────────────────────

  async _detect(img) {
    // 预处理：缩放到短边≥32 且 maxDim≤960
    const [w, h] = this._detResize(img.width, img.height);

    const tensor = this._imageToTensor(img, w, h,
      [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);

    const inputName = this.detSession.inputNames[0];
    const feeds = { [inputName]: tensor };

    const results = await this.detSession.run(feeds);
    const output = results[this.detSession.outputNames[0]]; // shape [1, 1, H, W]

    return this._detPostProcess(output, img.width, img.height, w, h);
  }

  /** 检测预处理：计算 resize 尺寸 */
  _detResize(origW, origH) {
    const maxDim = 960;
    const minShort = 32;
    const ratio = Math.min(maxDim / Math.max(origW, origH), 1.0);
    let w = Math.max(Math.round(origW * ratio), minShort);
    let h = Math.max(Math.round(origH * ratio), minShort);
    // 对齐到 32 的倍数
    w = Math.ceil(w / 32) * 32;
    h = Math.ceil(h / 32) * 32;
    return [w, h];
  }

  /** DB 后处理：概率图 → 二值图 → 轮廓 → 文本框 */
  _detPostProcess(output, origW, origH, modelW, modelH) {
    const data = output.cpuData; // Float32Array
    const shape = output.dims;   // [1, 1, H, W]
    const h = shape[2];
    const w = shape[3];

    // 阈值二值化
    const threshold = 0.3;
    const bitmap = new Uint8Array(h * w);
    for (let i = 0; i < h * w; i++) {
      bitmap[i] = data[i] > threshold ? 1 : 0;
    }

    // 找连通域（简化 BFS 4-邻域）
    const visited = new Uint8Array(h * w);
    const boxes = [];

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (bitmap[idx] === 0 || visited[idx] === 1) continue;

        // BFS 提取连通域
        let minX = x, maxX = x, minY = y, maxY = y;
        let count = 0;
        const queue = [[x, y]];
        visited[idx] = 1;

        while (queue.length > 0) {
          const [cx, cy] = queue.shift();
          count++;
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

        // 过滤太小区域（至少 10 像素高）
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (bh < 10 || bw < 5 || count < 40) continue;

        // 映射回原图坐标
        const sx = origW / w;
        const sy = origH / h;
        boxes.push({
          x: Math.round(minX * sx),
          y: Math.round(minY * sy),
          w: Math.round(bw * sx),
          h: Math.round(bh * sy)
        });
      }
    }

    // 按 y 坐标排序（从上到下），去重高度重叠的框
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

  // ───────────────────────────────────────
  //  识别：裁剪 → 预处理 → 推理 → CTC 解码
  // ───────────────────────────────────────

  _cropImage(img, box) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    // 略微扩大裁剪区域
    const padX = Math.round(box.w * 0.05);
    const padY = Math.round(box.h * 0.05);
    const sx = Math.max(0, box.x - padX);
    const sy = Math.max(0, box.y - padY);
    const sw = Math.min(img.width - sx, box.w + padX * 2);
    const sh = Math.min(img.height - sy, box.h + padY * 2);
    canvas.width = sw;
    canvas.height = sh;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas;
  }

  async _recognize(canvas) {
    // 缩放到高度 48px，保持宽高比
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

  /** CTC greedy decode */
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

      if (maxIdx > 0 && maxIdx < this.chars.length + 1 && maxIdx !== prev) {
        result += this.chars[maxIdx - 1]; // idx 0 通常是 blank
        prev = maxIdx;
      } else if (maxIdx === 0) {
        prev = -1; // blank resets repeat suppression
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
