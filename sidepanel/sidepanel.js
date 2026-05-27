/* ========== 页面状态管理 ========== */
const state = {
  pageData: null,        // 当前提取的页面数据
  apiConfig: null,       // API 配置
  images: [],            // 检测到的图片信息
  isLoading: false,      // 是否正在请求中
  screenOcr: false        // 屏幕OCR模式：截图可见区域 → 本地OCR识别文字
};

/* ========== DOM 元素引用 ========== */
const els = {
  quickAnalyzeBtn: document.getElementById('quickAnalyzeBtn'),
  readPageBtn: document.getElementById('readPageBtn'),
  sendBtn: document.getElementById('sendBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  readerToggleBtn: document.getElementById('readerToggleBtn'),
  readerStatus: document.getElementById('readerStatus'),
  sidebarAdaptToggleBtn: document.getElementById('sidebarAdaptToggleBtn'),
  sidebarAdaptStatus: document.getElementById('sidebarAdaptStatus'),
  screenOcrToggleBtn: document.getElementById('screenOcrToggleBtn'),
  screenOcrStatus: document.getElementById('screenOcrStatus'),
  ocrRadios: document.getElementsByName('ocrMode'),
  toolsToggleBtn: document.getElementById('toolsToggleBtn'),
  toolsArrow: document.getElementById('toolsArrow'),
  toolsBody: document.getElementById('toolsBody'),
  pageInfo: document.getElementById('pageInfo'),
  pageTitle: document.getElementById('pageTitle'),
  pageLength: document.getElementById('pageLength'),
  toggleContent: document.getElementById('toggleContent'),
  contentPreview: document.getElementById('contentPreview'),
  promptInput: document.getElementById('promptInput'),
  statusBar: document.getElementById('statusBar'),
  responseArea: document.getElementById('responseArea'),
  responseContent: document.getElementById('responseContent'),
  copyBtn: document.getElementById('copyBtn')
};

/* ========== 初始化 ========== */
document.addEventListener('DOMContentLoaded', async () => {
  bindEvents();  // 先绑定事件，确保按钮始终可点击
  await loadApiConfig();
  checkReaderState();
  checkSidebarAdaptState();
});

async function loadApiConfig() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(['apiConfig'], (result) => {
      state.apiConfig = result.apiConfig || getDefaultConfig();
      resolve();
    });
  });
}

function getDefaultConfig() {
  return {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    apiKey: '',
    model: 'gpt-3.5-turbo',
    systemPrompt: '优先执行用户指令。若无指令，则根据网页内容回答问题。严格按照以下格式输出，不允许多写任何无关内容：\n\n第一行：仅写答案本身。选择题写选项字母（如ABE），填空题写"1.xxx 2.xxx"，问答题写一句话结论。\n第二行：---\n后续：逐条写出推理过程，每条不超过3句话。\n\n严禁输出"分析总结""综上"等过渡段落。严禁复述题目。严禁评价题目难度或来源。'
  };
}

/* ========== 事件绑定 ========== */
function bindEvents() {
  els.quickAnalyzeBtn.addEventListener('click', handleQuickAnalyze);
  els.readPageBtn.addEventListener('click', handleReadPage);
  els.sendBtn.addEventListener('click', handleSendToAI);
  els.settingsBtn.addEventListener('click', openSettings);
  els.readerToggleBtn.addEventListener('click', handleToggleReaderMode);
  els.sidebarAdaptToggleBtn.addEventListener('click', handleToggleSidebarAdapt);
  els.screenOcrToggleBtn.addEventListener('click', handleToggleScreenOcr);
  els.toolsToggleBtn.addEventListener('click', toggleToolsPanel);
  els.toggleContent.addEventListener('click', toggleContentPreview);
  els.copyBtn.addEventListener('click', copyResponse);
  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleSendToAI();
  });
}

/* ========== 一键提取并分析 ========== */
async function handleQuickAnalyze() {
  if (state.isLoading) return;

  if (!state.apiConfig || !state.apiConfig.apiKey) {
    showStatus('error', '请先配置 API Key（点击右上角⚙进入设置）');
    return;
  }

  els.quickAnalyzeBtn.disabled = true;
  els.readPageBtn.disabled = true;
  els.sendBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { showStatus('error', '无法获取当前标签页'); return; }

    // 第1步：提取正文
    if (state.screenOcr) {
      // 屏幕OCR模式：截图 + 本地OCR
      showStatus('loading', '正在截取屏幕并加载本地OCR引擎...');
      const ocrResult = await captureAndOcr(tab);
      if (!ocrResult) return; // 错误已在 captureAndOcr 中显示
      state.pageData = ocrResult;
    } else {
      // 标准DOM提取
      showStatus('loading', '正在提取页面内容...');
      let response;
      try {
        response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
        try {
          response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' });
        } catch {
          response = null;
        }
      }
      if (!response || !response.success) {
        showStatus('error', response?.error || '内容提取失败，请刷新后重试');
        return;
      }
      state.pageData = response.data;
    }

    updatePageInfo();
    state.images = [];  // 屏幕OCR模式下不做图片检测

    // 第2步：发送给 AI
    await handleSendToAI();

  } catch (err) {
    showStatus('error', '操作失败：' + (err.message || '未知错误'));
  } finally {
    els.quickAnalyzeBtn.disabled = false;
    els.readPageBtn.disabled = false;
    els.sendBtn.disabled = false;
  }
}

/* ========== 读取页面内容 ========== */
async function handleReadPage() {
  els.readPageBtn.disabled = true;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) { showStatus('error', '无法获取当前标签页'); return; }

  try {
    if (state.screenOcr) {
      // 屏幕OCR模式
      showStatus('loading', '正在截取屏幕并加载本地OCR引擎...');
      const ocrResult = await captureAndOcr(tab);
      if (!ocrResult) return;
      state.pageData = ocrResult;
    } else {
      // 标准DOM提取
      showStatus('loading', '正在提取页面内容...');
      let response;
      try {
        response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
        try {
          response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' });
        } catch {
          showStatus('error', '无法读取页面内容，请确认当前页面不是系统页面或扩展页面');
          return;
        }
      }
      if (!response || !response.success) {
        showStatus('error', response?.error || '内容提取失败，请刷新页面后重试');
        return;
      }
      state.pageData = response.data;
    }

    updatePageInfo();
    els.sendBtn.disabled = false;
    state.images = [];
    showStatus('success', `已提取 ${state.pageData.length} 个字符`);
  } finally {
    els.readPageBtn.disabled = false;
  }
}

/* ========== 图片检测与转换 ========== */

async function detectPageImages(tab) {
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'detectImages' }).catch(() => null);
    if (response && response.success && response.images.length > 0) {
      state.images = response.images;
      showStatus('success', `已提取 ${state.pageData.length} 字符 + ${state.images.length} 张图片`);
    } else {
      state.images = [];
    }
  } catch {
    state.images = [];
  }
}

/** 通过 background.js 抓取图片（利用扩展权限绕过 CORS） */
function fetchImageAsBase64(url) {
  return chrome.runtime.sendMessage({ action: 'fetchImage', url });
}

function updatePageInfo() {
  const data = state.pageData;
  els.pageTitle.textContent = data.title;
  els.pageTitle.title = data.title;
  els.pageLength.textContent = `${data.length} 字符${data.truncated ? '（已截断）' : ''}`;
  els.contentPreview.textContent = data.content;
  els.contentPreview.classList.add('hidden');
  els.toggleContent.textContent = '预览内容 ▸';
  els.pageInfo.classList.remove('hidden');
}

function toggleContentPreview() {
  const preview = els.contentPreview;
  const btn = els.toggleContent;
  if (preview.classList.contains('hidden')) {
    preview.classList.remove('hidden');
    btn.textContent = '收起预览 ▾';
  } else {
    preview.classList.add('hidden');
    btn.textContent = '预览内容 ▸';
  }
}

/* ========== OCR 辅助函数 ========== */

/** 获取当前选中的 OCR 模式 */
function getOcrMode() {
  const checked = document.querySelector('input[name="ocrMode"]:checked');
  return checked ? checked.value : 'off';
}

/** 初始化 Tesseract.js（懒加载 + 单例缓存） */
let tesseractWorker = null;
let tesseractLoading = false;
let tesseractLoadPromise = null;

async function initTesseract() {
  if (tesseractWorker) return tesseractWorker;
  if (tesseractLoading) return tesseractLoadPromise;

  tesseractLoading = true;
  tesseractLoadPromise = (async () => {
    // 通过 fetch + blob 加载脚本（绕过 script-src 跨域限制，利用 connect-src *）
    if (typeof Tesseract === 'undefined') {
      const cdns = [
        'https://registry.npmmirror.com/tesseract.js/5.1.1/files/dist/tesseract.min.js',
        'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
        'https://unpkg.com/tesseract.js@5/dist/tesseract.min.js'
      ];
      let loaded = false;
      for (const cdn of cdns) {
        try {
          // 用 fetch 下载脚本内容（connect-src * 已允许）
          const resp = await fetch(cdn);
          if (!resp.ok) continue;
          const code = await resp.text();
          // 创建 blob URL 加载（script-src blob: 已允许）
          const blob = new Blob([code], { type: 'application/javascript' });
          const blobUrl = URL.createObjectURL(blob);
          await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = blobUrl;
            script.onload = () => { URL.revokeObjectURL(blobUrl); resolve(); };
            script.onerror = () => { URL.revokeObjectURL(blobUrl); reject(new Error(cdn)); };
            document.head.appendChild(script);
          });
          loaded = true;
          break;
        } catch { /* 尝试下一个CDN */ }
      }
      if (!loaded) throw new Error('Tesseract.js 加载失败，所有CDN均不可达，请检查网络连接');
    }

    // 创建 worker，语言数据也通过 fetch 加载
    tesseractWorker = await Tesseract.createWorker('chi_sim+eng', 1, {
      langPath: 'https://registry.npmmirror.com/tesseract.js-data/4.1.0/files/lang',
      logger: (info) => {
        if (info.status === 'recognizing text') {
          showStatus('loading', `本地OCR识别中... ${Math.round(info.progress * 100)}%`);
        }
      }
    });
    return tesseractWorker;
  })();

  return tesseractLoadPromise;
}

/* ========== 发送到 AI API ========== */
async function handleSendToAI() {
  if (!state.pageData || state.isLoading) return;

  if (!state.apiConfig || !state.apiConfig.apiKey) {
    showStatus('error', '请先配置 API Key（点击右上角齿轮图标进入设置）');
    return;
  }

  state.isLoading = true;
  els.sendBtn.disabled = true;
  els.responseArea.classList.remove('hidden');
  els.responseContent.innerHTML = '<p style="color:var(--text-muted);text-align:center;padding:20px;">正在分析中...</p>';

  const ocrMode = getOcrMode();
  const hasImages = state.images.length > 0 && ocrMode !== 'off';

  // ── 抓取图片 base64 ──
  let base64Images = [];
  if (hasImages) {
    showStatus('loading', `正在抓取图片 (0/${state.images.length})...`);
    for (let i = 0; i < state.images.length; i++) {
      showStatus('loading', `正在抓取图片 (${i + 1}/${state.images.length})...`);
      const b64 = await fetchImageAsBase64(state.images[i].src);
      if (b64) base64Images.push({ b64, alt: state.images[i].alt });
    }
    if (base64Images.length === 0) {
      showStatus('error', '图片抓取失败，请检查网络后重试');
      state.isLoading = false;
      els.sendBtn.disabled = false;
      return;
    }
  }

  // ── 本地 OCR 模式：用 Tesseract.js 提取图中文字 ──
  let ocrText = '';
  if (hasImages && ocrMode === 'local') {
    showStatus('loading', '正在加载本地OCR引擎...');
    try {
      const worker = await initTesseract();
      for (let i = 0; i < base64Images.length; i++) {
        showStatus('loading', `本地OCR识别中 (${i + 1}/${base64Images.length})...`);
        const { data } = await worker.recognize(base64Images[i].b64);
        const text = data.text.trim();
        if (text) ocrText += `\n[图片${i + 1}文字]：${text}\n`;
      }
    } catch (err) {
      showStatus('error', '本地OCR初始化失败：' + err.message);
      ocrText = '\n[图片OCR失败，以下分析不含图片文字]\n';
    }
  }

  showStatus('loading', 'AI 正在分析网页内容...');

  const userPrompt = els.promptInput.value.trim();
  const defaultPrompt = '请对以上网页内容进行分析总结';
  const systemPrompt = state.apiConfig.systemPrompt || getDefaultConfig().systemPrompt;

  // ── 构建消息（本地OCR / AI多模态 / 纯文本） ──
  let messages;
  if (ocrMode === 'ai') {
    // AI 多模态模式：Vision 格式
    const textPart = `以下是我从网页中提取的内容：\n\n标题：${state.pageData.title}\n网址：${state.pageData.url}\n\n正文内容：\n${state.pageData.content}\n\n${userPrompt || defaultPrompt}\n\n（附图为页面中的 ${base64Images.length} 张图片，请识别图中文字并结合上下文分析）`;
    const userContent = [{ type: 'text', text: textPart }];
    for (const img of base64Images) {
      userContent.push({ type: 'image_url', image_url: { url: img.b64, detail: 'auto' } });
    }
    messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ];
  } else if (ocrMode === 'local') {
    // 本地OCR模式：纯文本，OCR结果追加到正文后
    const textContent = `以下是我从网页中提取的内容：\n\n标题：${state.pageData.title}\n网址：${state.pageData.url}\n\n正文内容：\n${state.pageData.content}\n\n以下是页面图片中识别出的文字内容：${ocrText || '（未识别到文字）'}\n\n${userPrompt || defaultPrompt}`;
    messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: textContent }
    ];
  } else {
    // 无OCR：纯文本
    const textContent = `以下是我从网页中提取的内容：\n\n标题：${state.pageData.title}\n网址：${state.pageData.url}\n\n正文内容：\n${state.pageData.content}\n\n${userPrompt || defaultPrompt}`;
    messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: textContent }
    ];
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 180000);

    const response = await fetch(state.apiConfig.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${state.apiConfig.apiKey}`
      },
      body: JSON.stringify({
        model: state.apiConfig.model,
        messages: messages,
        temperature: 0.7,
        max_tokens: 4096
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text().catch(() => '未知错误');
      let errorMsg;
      try {
        const errJson = JSON.parse(errorText);
        errorMsg = errJson.error?.message || `API 返回错误 (${response.status})`;
      } catch {
        errorMsg = errorText.substring(0, 300);
      }

      switch (response.status) {
        case 404:
          errorMsg = `[404] API 端点不存在：请检查设置中的 API 端点 URL 是否正确。\n\n常见端点格式：\n- OpenAI: https://api.openai.com/v1/chat/completions\n- DeepSeek: https://api.deepseek.com/chat/completions\n\n当前配置：${state.apiConfig.endpoint}\n\n服务端返回：${errorMsg}`;
          break;
        case 401:
          errorMsg = '[401] API Key 无效或未提供，请在设置中检查密钥。';
          break;
        case 403:
          errorMsg = '[403] 访问被拒绝，可能是 API Key 无权限或已过期。';
          break;
        case 429:
          errorMsg = '[429] 请求过于频繁，请稍后重试。';
          break;
        case 500:
          errorMsg = `[500] API 服务器内部错误，请稍后重试。\n服务端返回：${errorMsg}`;
          break;
        default:
          errorMsg = `[${response.status}] ${errorMsg}`;
      }

      throw new Error(errorMsg);
    }

    const data = await response.json();
    const aiResponse = data.choices?.[0]?.message?.content;

    if (!aiResponse) {
      throw new Error('API 返回内容为空，请检查模型配置');
    }

    renderMarkdownResponse(aiResponse);
    showStatus('success', ocrMode === 'ai' ? `分析完成（含 ${base64Images.length} 张图片识别）` : '分析完成');

  } catch (err) {
    console.error('AI API 调用失败：', err);
    if (err.name === 'AbortError') {
      showStatus('error', '请求超时（180秒），请检查网络或 API 服务状态');
    } else {
      showStatus('error', err.message || '请求失败，请检查 API 配置和网络连接');
    }
    els.responseContent.innerHTML = `<p style="color:var(--error);">${escapeHtml(err.message || '未知错误')}</p>`;
  } finally {
    state.isLoading = false;
    els.sendBtn.disabled = false;
  }
}

/* ========== Markdown 渲染 ========== */
function renderMarkdownResponse(text) {
  const html = parseMarkdown(text);
  els.responseContent.innerHTML = html;
}

function parseMarkdown(text) {
  // 先提取并保护代码块，避免被后续规则误处理
  const codeBlocks = [];
  let processed = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (match, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: lang || '', code: code.replace(/\n$/, '') });
    return `\x00CODEBLOCK_${idx}\x00`;
  });

  // 先处理多行内联HTML标签的内容暂存
  // HTML 转义（代码块标记除外）
  processed = escapeHtmlKeepPlaceholders(processed);

  // 还原代码块
  processed = processed.replace(/\x00CODEBLOCK_(\d+)\x00/g, (match, idx) => {
    const block = codeBlocks[parseInt(idx)];
    const escaped = escapeHtml(block.code);
    const langAttr = block.lang ? ` class="language-${escapeHtml(block.lang)}"` : '';
    return `<pre><code${langAttr}>${escaped}</code></pre>`;
  });

  // 标题（需在段落处理前）
  processed = processed.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
  processed = processed.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  processed = processed.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  processed = processed.replace(/^# (.+)$/gm, '<h1>$1</h1>');

  // 粗体与斜体
  processed = processed.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  processed = processed.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  processed = processed.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>');

  // 行内代码（需在粗体后处理，避免冲突）
  processed = processed.replace(/`([^`\n]+)`/g, '<code>$1</code>');

  // 链接
  processed = processed.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');

  // 图片
  processed = processed.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" style="max-width:100%;">');

  // 水平线
  processed = processed.replace(/^[-*_]{3,}$/gm, '<hr>');

  // 引用块
  processed = processed.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
  // 合并连续引用块
  processed = processed.replace(/<\/blockquote>\n<blockquote>/g, '<br>');

  // 无序列表
  processed = processed.replace(/^[\-\*] (.+)$/gm, '<li>$1</li>');
  // 有序列表
  processed = processed.replace(/^\d+\. (.+)$/gm, '<li>$1</li>');

  // 将连续 <li> 包裹在 <ul> 或 <ol> 中
  processed = processed.replace(/((?:<li>.*?<\/li>\n?)+)/g, (match) => {
    // 检查原始内容中是否有序号来判断类型，简化处理统一用 <ul>
    return `<ul>${match}</ul>`;
  });

  // 合并相邻块级元素
  processed = processed.replace(/<\/(ul|ol|blockquote)>\n<\1>/g, '');

  // 段落处理：按双换行分割
  const blocks = processed.split(/\n\n+/);
  processed = blocks.map(block => {
    block = block.trim();
    if (!block) return '';
    // 如果已经是块级 HTML 标签，直接返回
    if (/^<(h[1-4]|ul|ol|pre|hr|blockquote|table)/.test(block)) {
      return block;
    }
    // 否则包裹在 <p> 中
    return `<p>${block.replace(/\n/g, '<br>')}</p>`;
  }).filter(Boolean).join('\n');

  return processed;
}

function escapeHtmlKeepPlaceholders(text) {
  // 保护占位符
  const placeholders = [];
  const safe = text.replace(/\x00CODEBLOCK_\d+\x00/g, (match) => {
    placeholders.push(match);
    return `\x00PH_${placeholders.length - 1}\x00`;
  });

  const escaped = escapeHtml(safe);

  return escaped.replace(/\x00PH_(\d+)\x00/g, (match, idx) => {
    return placeholders[parseInt(idx)];
  });
}

function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  };
  return text.replace(/[&<>"']/g, char => map[char]);
}

/* ========== 工具面板折叠 ========== */
function toggleToolsPanel() {
  const body = els.toolsBody;
  const arrow = els.toolsArrow;
  if (body.classList.contains('collapsed')) {
    body.classList.remove('collapsed');
    arrow.classList.add('open');
  } else {
    body.classList.add('collapsed');
    arrow.classList.remove('open');
  }
}

/* ========== 阅读模式 ========== */
async function handleToggleReaderMode() {
  els.readerToggleBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;

    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { action: 'toggleReaderMode' });
    } catch {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      try {
        response = await chrome.tabs.sendMessage(tab.id, { action: 'toggleReaderMode' });
      } catch {
        showStatus('error', '阅读模式切换失败');
        return;
      }
    }

    if (response && response.mode === 'on') {
      updateReaderUI(true);
      showStatus('success', '阅读模式已开启，页面干扰组件已隐藏');
    } else if (response && response.mode === 'off') {
      updateReaderUI(false);
      showStatus('success', '阅读模式已关闭，页面已恢复');
    }
  } finally {
    els.readerToggleBtn.disabled = false;
  }
}

async function checkReaderState() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'getReaderState' }).catch(() => null);
    if (response) updateReaderUI(response.active);
  } catch { /* 忽略 */ }
}

function updateReaderUI(active) {
  if (active) {
    els.readerStatus.textContent = '已开启';
    els.readerStatus.className = 'reader-status on';
    els.readerToggleBtn.textContent = '关闭';
    els.readerToggleBtn.className = 'btn-reader-on';
  } else {
    els.readerStatus.textContent = '未开启';
    els.readerStatus.className = 'reader-status off';
    els.readerToggleBtn.textContent = '开启';
    els.readerToggleBtn.className = 'btn-reader-off';
  }
}

/* ========== 侧边栏适配 ========== */
async function handleToggleSidebarAdapt() {
  els.sidebarAdaptToggleBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;

    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { action: 'toggleSidebarAdapt' });
    } catch {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      try {
        response = await chrome.tabs.sendMessage(tab.id, { action: 'toggleSidebarAdapt' });
      } catch {
        showStatus('error', '侧边栏适配切换失败');
        return;
      }
    }

    if (response && response.mode === 'on') {
      updateSidebarAdaptUI(true);
      showStatus('success', '侧边栏适配已开启，页面内容已左移避免遮挡');
    } else if (response && response.mode === 'off') {
      updateSidebarAdaptUI(false);
      showStatus('success', '侧边栏适配已关闭，页面已恢复');
    }
  } finally {
    els.sidebarAdaptToggleBtn.disabled = false;
  }
}

async function checkSidebarAdaptState() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'getSidebarAdaptState' }).catch(() => null);
    if (response) updateSidebarAdaptUI(response.active);
  } catch { /* 忽略 */ }
}

function updateSidebarAdaptUI(active) {
  if (active) {
    els.sidebarAdaptStatus.textContent = '已开启';
    els.sidebarAdaptStatus.className = 'reader-status on';
    els.sidebarAdaptToggleBtn.textContent = '关闭';
    els.sidebarAdaptToggleBtn.className = 'btn-reader-on';
  } else {
    els.sidebarAdaptStatus.textContent = '未开启';
    els.sidebarAdaptStatus.className = 'reader-status off';
    els.sidebarAdaptToggleBtn.textContent = '开启';
    els.sidebarAdaptToggleBtn.className = 'btn-reader-off';
  }
}

/* ========== 屏幕OCR ========== */

/** 截取当前标签页可见区域，通过AI多模态识别文字，无需任何CDN */
async function captureAndOcr(tab) {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 });
    if (!dataUrl) {
      showStatus('error', '屏幕截图失败，请确认当前页面不是系统页面');
      return null;
    }

    showStatus('loading', '正在通过AI识别屏幕文字...');

    const messages = [
      { role: 'system', content: '你是一个OCR文字识别助手。请准确提取图片中的所有可见文字，保持原有格式和排版。直接输出文字内容，不要添加任何说明。' },
      { role: 'user', content: [
        { type: 'text', text: '请识别并提取这张截图中的所有文字：' },
        { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } }
      ]}
    ];

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);

    const response = await fetch(state.apiConfig.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${state.apiConfig.apiKey}`
      },
      body: JSON.stringify({
        model: state.apiConfig.model,
        messages: messages,
        temperature: 0.1,
        max_tokens: 4096
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      const errMsg = errData.error?.message || `HTTP ${response.status}`;
      if (response.status === 400 && errMsg.includes('model')) {
        throw new Error('当前模型不支持图片识别，请使用多模态模型（如GPT-4o、Claude 3等）');
      }
      throw new Error('AI接口错误：' + errMsg);
    }

    const data = await response.json();
    const text = data.choices?.[0]?.message?.content?.trim();

    if (!text) throw new Error('AI未返回文字内容，请重试');

    return {
      title: tab.title || '屏幕OCR',
      url: tab.url || '',
      content: text,
      length: text.length,
      truncated: false
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      showStatus('error', '屏幕OCR请求超时（60秒），请检查网络或API服务');
    } else {
      showStatus('error', '屏幕OCR失败：' + (err.message || '未知错误'));
    }
    return null;
  }
}

function handleToggleScreenOcr() {
  state.screenOcr = !state.screenOcr;
  updateScreenOcrUI(state.screenOcr);
  if (state.screenOcr) {
    showStatus('success', '屏幕OCR已开启——截取可见页面通过AI多模态识别文字，需多模态模型');
  } else {
    showStatus('success', '已切换为标准DOM提取模式');
  }
}

function updateScreenOcrUI(active) {
  if (active) {
    els.screenOcrStatus.textContent = 'OCR模式';
    els.screenOcrStatus.className = 'reader-status on';
    els.screenOcrToggleBtn.textContent = '关闭';
    els.screenOcrToggleBtn.className = 'btn-reader-on';
  } else {
    els.screenOcrStatus.textContent = '标准模式';
    els.screenOcrStatus.className = 'reader-status off';
    els.screenOcrToggleBtn.textContent = '开启';
    els.screenOcrToggleBtn.className = 'btn-reader-off';
  }
}

/* ========== 状态显示 ========== */
function showStatus(type, message) {
  const bar = els.statusBar;
  bar.className = 'status-bar ' + type;
  bar.textContent = message;
  bar.classList.remove('hidden');

  // 成功消息 3 秒后自动隐藏
  if (type === 'success') {
    setTimeout(() => {
      if (bar.textContent === message) {
        bar.classList.add('hidden');
      }
    }, 3000);
  }
}

/* ========== 辅助功能 ========== */
function openSettings() {
  chrome.runtime.openOptionsPage();
}

async function copyResponse() {
  const text = els.responseContent.textContent;
  try {
    await navigator.clipboard.writeText(text);
    const btn = els.copyBtn;
    const originalText = btn.textContent;
    btn.textContent = '已复制';
    setTimeout(() => { btn.textContent = originalText; }, 1500);
  } catch {
    // 降级方案：使用传统方法
    const textarea = document.createElement('textarea');
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }
}
