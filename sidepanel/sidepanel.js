/* ========== 页面状态管理 ========== */
const state = {
  pageData: null,        // 当前提取的页面数据
  apiConfig: null,       // API 配置
  images: [],            // 检测到的图片信息
  isLoading: false       // 是否正在请求中
};

/* ========== DOM 元素引用 ========== */
const els = {
  quickAnalyzeBtn: document.getElementById('quickAnalyzeBtn'),
  readPageBtn: document.getElementById('readPageBtn'),
  sendBtn: document.getElementById('sendBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  readerToggleBtn: document.getElementById('readerToggleBtn'),
  readerStatus: document.getElementById('readerStatus'),
  ocrCheckbox: document.getElementById('ocrCheckbox'),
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
  await loadApiConfig();
  bindEvents();
  checkReaderState();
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
    // 第1步：提取正文
    showStatus('loading', '正在提取页面内容...');
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { showStatus('error', '无法获取当前标签页'); return; }

    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' });
    } catch {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' }).catch(() => null);
    }

    if (!response || !response.success) {
      showStatus('error', response?.error || '内容提取失败，请刷新后重试');
      return;
    }

    state.pageData = response.data;
    updatePageInfo();

    // 第2步：OCR 模式下检测图片
    if (els.ocrCheckbox.checked) {
      await detectPageImages(tab);
    } else {
      state.images = [];
    }

    // 第3步：直接发送给 AI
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
  showStatus('loading', '正在提取页面内容...');
  els.readPageBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { showStatus('error', '无法获取当前标签页'); return; }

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
    updatePageInfo();
    els.sendBtn.disabled = false;
    showStatus('success', `已提取 ${state.pageData.length} 个字符`);

    // OCR 模式下同步检测图片
    if (els.ocrCheckbox.checked) {
      await detectPageImages(tab);
    } else {
      state.images = [];
    }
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

/** 抓取图片并转为 base64，大图自动压缩 */
async function fetchImageAsBase64(url) {
  try {
    const resp = await fetch(url, { mode: 'cors' });
    if (!resp.ok) return null;

    const blob = await resp.blob();
    const mime = blob.type || 'image/jpeg';

    // 超过 2MB 的图片进行压缩
    if (blob.size > 2 * 1024 * 1024) {
      return await compressImage(blob, mime);
    }

    return await blobToBase64(blob);
  } catch {
    return null;
  }
}

function blobToBase64(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

function compressImage(blob, mime) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1280;
      let w = img.width, h = img.height;
      if (w > maxDim || h > maxDim) {
        const ratio = maxDim / Math.max(w, h);
        w = Math.round(w * ratio);
        h = Math.round(h * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function updatePageInfo() {
  const data = state.pageData;
  els.pageTitle.textContent = data.title;
  els.pageTitle.title = data.title;
  els.pageLength.textContent = `${data.length} 字符${data.truncated ? '（已截断）' : ''}`;
  els.contentPreview.textContent = data.content.substring(0, 500) + (data.content.length > 500 ? '...' : '');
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

  const useVision = els.ocrCheckbox.checked && state.images.length > 0;

  // ── 图片 OCR 模式：先转换图片 ──
  let base64Images = [];
  if (useVision) {
    showStatus('loading', `正在转换图片 (0/${state.images.length})...`);
    for (let i = 0; i < state.images.length; i++) {
      showStatus('loading', `正在转换图片 (${i + 1}/${state.images.length})...`);
      const b64 = await fetchImageAsBase64(state.images[i].src);
      if (b64) base64Images.push(b64);
    }
    if (base64Images.length === 0) {
      showStatus('error', '图片转换失败，请检查网络或关闭图片识别后重试');
      state.isLoading = false;
      els.sendBtn.disabled = false;
      return;
    }
  }

  showStatus('loading', 'AI 正在分析网页内容...');

  const userPrompt = els.promptInput.value.trim();
  const defaultPrompt = '请对以上网页内容进行分析总结';

  // ── 构建消息（Vision 格式 vs 纯文本） ──
  let messages;
  const systemPrompt = state.apiConfig.systemPrompt || getDefaultConfig().systemPrompt;

  if (useVision) {
    const textPart = `以下是我从网页中提取的内容：\n\n标题：${state.pageData.title}\n网址：${state.pageData.url}\n\n正文内容：\n${state.pageData.content}\n\n${userPrompt || defaultPrompt}\n\n（附图为页面中的 ${base64Images.length} 张图片，请识别图中文字并结合上下文分析）`;

    const userContent = [{ type: 'text', text: textPart }];
    for (const b64 of base64Images) {
      userContent.push({
        type: 'image_url',
        image_url: { url: b64, detail: 'auto' }
      });
    }

    messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ];
  } else {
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
        max_tokens: useVision ? 8192 : 4096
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
    showStatus('success', useVision ? `分析完成（含 ${base64Images.length} 张图片识别）` : '分析完成');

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
