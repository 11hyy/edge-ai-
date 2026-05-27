/* ========== OCR 沙盒消息处理 ========== */
// 该脚本运行在沙盒 iframe 中，通过 postMessage 与侧边栏通信
// ORT 由 ort.wasm.min.js 提供全局 ort，PaddleOCR 类来自 paddle-ocr.js

const _ocrCache = {}; // basePath → { ocr, ready }

/** 获取或创建 OCR 实例并初始化 */
async function _getOcr(basePath, onProgress) {
  if (!_ocrCache[basePath]) {
    _ocrCache[basePath] = { ocr: new PaddleOCR(), ready: false };
  }
  const entry = _ocrCache[basePath];
  if (!entry.ready) {
    // 预加载 WASM 二进制到内存，避免沙盒 fetch 时可能的跨域问题
    if (!ort.env.wasm.wasmBinary) {
      onProgress('加载WASM运行时...');
      const resp = await fetch(basePath + 'ort-wasm-simd-threaded.wasm');
      ort.env.wasm.wasmBinary = await resp.arrayBuffer();
    }
    await entry.ocr.init(basePath, onProgress);
    entry.ready = true;
  }
  return entry.ocr;
}

window.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg || !msg.id || !msg.type) return;

  const src = event.source;
  const send = (data) => { src.postMessage({ id: msg.id, ...data }, '*'); };

  try {
    if (msg.type === 'recognize') {
      // 沙盒中使用相对路径（所有模型文件在同一目录下）
      const ocr = await _getOcr('./', (progressMsg) => {
        send({ type: 'progress', msg: progressMsg });
      });
      const text = await ocr.recognize(msg.dataUrl);
      send({ type: 'result', text: text || '' });
    }
  } catch (err) {
    send({ type: 'error', message: err.message || 'OCR 识别失败' });
  }
});
