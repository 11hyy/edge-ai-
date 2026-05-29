/* ========== 页面状态管理 ========== */
const state = {
  pageData: null,        // 当前提取的页面数据
  apiConfig: null,       // API 配置
  isLoading: false,      // 是否正在请求中
  screenOcr: false,      // 屏幕OCR模式：截图可见区域 → PaddleOCR本地识别
  autoAnalyze: false     // 自动分析模式：检测页面加载完成后自动提取并分析
};

/* ========== DOM 元素引用 ========== */
const els = {
  quickAnalyzeBtn: document.getElementById('quickAnalyzeBtn'),
  readPageBtn: document.getElementById('readPageBtn'),
  sendBtn: document.getElementById('sendBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  floatBtn: document.getElementById('floatBtn'),
  readerToggleBtn: document.getElementById('readerToggleBtn'),
  readerStatus: document.getElementById('readerStatus'),
  sidebarAdaptToggleBtn: document.getElementById('sidebarAdaptToggleBtn'),
  sidebarAdaptStatus: document.getElementById('sidebarAdaptStatus'),
  screenOcrToggleBtn: document.getElementById('screenOcrToggleBtn'),
  screenOcrStatus: document.getElementById('screenOcrStatus'),
  autoAnalyzeToggleBtn: document.getElementById('autoAnalyzeToggleBtn'),
  autoAnalyzeStatus: document.getElementById('autoAnalyzeStatus'),
  autoAnalyzeInterval: document.getElementById('autoAnalyzeInterval'),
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
  // 检测悬浮窗模式：隐藏侧边栏专属功能
  const isFloatMode = window.location.search.includes('float=true');
  if (isFloatMode) {
    els.floatBtn.style.display = 'none';
    els.sidebarAdaptToggleBtn.parentElement.style.display = 'none';
  } else {
    // 非悬浮窗模式下，监听关闭信号
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.closeSidePanel) {
        window.close();
      }
    });
  }

  bindEvents();
  await loadApiConfig();
  await loadAutoAnalyzeSettings();
  checkReaderState();
  checkSidebarAdaptState();
});

async function loadAutoAnalyzeSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['autoAnalyzeInterval'], (result) => {
      if (result.autoAnalyzeInterval) {
        els.autoAnalyzeInterval.value = result.autoAnalyzeInterval;
      }
      resolve();
    });
  });
}

/** 状态栏脉冲动画 */
function _pulseStatus() {
  els.statusBar.classList.remove('pulse');
  void els.statusBar.offsetWidth;
  els.statusBar.classList.add('pulse');
}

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
    endpoint: 'https://api.deepseek.com/chat/completions',
    apiKey: '',
    model: 'deepseek-v4-pro',
    systemPrompt: '优先执行用户指令。若无指令，则根据网页内容回答问题。严格按照以下格式输出，不允许多写任何无关内容：\n\n第一行：仅写答案本身。选择题写选项字母（如ABE），填空题写"1.xxx 2.xxx"，问答题写一句话结论。\n第二行：---\n后续：逐条写出推理过程，每条不超过3句话。\n\n严禁输出"分析总结""综上"等过渡段落。严禁复述题目。严禁评价题目难度或来源。'
  };
}

/* ========== 事件绑定 ========== */
function bindEvents() {
  els.quickAnalyzeBtn.addEventListener('click', handleQuickAnalyze);
  els.readPageBtn.addEventListener('click', handleReadPage);
  els.sendBtn.addEventListener('click', handleSendToAI);
  els.settingsBtn.addEventListener('click', openSettings);
  els.floatBtn.addEventListener('click', handleToggleFloating);
  els.readerToggleBtn.addEventListener('click', handleToggleReaderMode);
  els.sidebarAdaptToggleBtn.addEventListener('click', handleToggleSidebarAdapt);
  els.screenOcrToggleBtn.addEventListener('click', handleToggleScreenOcr);
  els.autoAnalyzeToggleBtn.addEventListener('click', handleToggleAutoAnalyze);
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
    showStatus('success', `已提取 ${state.pageData.length} 个字符`);
  } finally {
    els.readPageBtn.disabled = false;
  }
}

function updatePageInfo() {
  const data = state.pageData;
  els.pageTitle.textContent = data.title;
  els.pageTitle.title = data.title;
  els.pageLength.textContent = `${data.length} 字符${data.truncated ? '（已截断）' : ''}`;

  // 预览内容格式与 AI 提交格式一致
  const userPrompt = els.promptInput.value.trim();
  const defaultPrompt = '请对以上网页内容进行分析总结';
  const esc = escapeHtml;
  const preview =
    `<div style="color:var(--text-muted);margin-bottom:4px;">以下是我从网页中提取的内容：</div>` +
    `<div><strong>标题：</strong>${esc(data.title)}</div>` +
    `<div><strong>网址：</strong>${esc(data.url)}</div>` +
    `<div style="margin-top:4px;"><strong>正文内容：</strong></div>` +
    `<div style="margin-bottom:4px;">${esc(data.content)}</div>` +
    `<div style="color:var(--accent);">${esc(userPrompt || defaultPrompt)}</div>`;
  els.contentPreview.innerHTML = preview;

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

  showStatus('loading', 'AI 正在分析网页内容...');

  const userPrompt = els.promptInput.value.trim();
  const defaultPrompt = '请对以上网页内容进行分析总结';
  const systemPrompt = state.apiConfig.systemPrompt || getDefaultConfig().systemPrompt;

  const textContent = `以下是我从网页中提取的内容：\n\n标题：${state.pageData.title}\n网址：${state.pageData.url}\n\n正文内容：\n${state.pageData.content}\n\n${userPrompt || defaultPrompt}`;
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: textContent }
  ];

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
    showStatus('success', '分析完成');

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

/* ========== 屏幕OCR（通过沙盒iframe + postMessage） ========== */

let _ocrMsgId = 0;
const _ocrPending = {}; // id → { resolve, reject, onProgress }

/** 向 OCR 沙盒发送消息并等待响应 */
function _sendToSandbox(data, onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++_ocrMsgId;
    _ocrPending[id] = { resolve, reject, onProgress };

    const iframe = document.getElementById('ocrSandbox');
    if (!iframe || !iframe.contentWindow) {
      reject(new Error('OCR 沙盒页面未就绪，请重新加载扩展'));
      return;
    }

    const handler = (event) => {
      const msg = event.data;
      if (!msg || msg.id !== id) return;

      if (msg.type === 'progress') {
        if (onProgress) onProgress(msg.msg);
      } else if (msg.type === 'result') {
        window.removeEventListener('message', handler);
        delete _ocrPending[id];
        resolve(msg.text);
      } else if (msg.type === 'error') {
        window.removeEventListener('message', handler);
        delete _ocrPending[id];
        reject(new Error(msg.message));
      }
    };

    window.addEventListener('message', handler);
    iframe.contentWindow.postMessage({ id, type: 'recognize', basePath: data.basePath, dataUrl: data.dataUrl }, '*');
  });
}

/** 滚动截图并纵向拼接，捕获完整页面内容 */
async function _scrollAndCapture(tab) {
  const screenshots = [];

  // 截取第一屏
  const first = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 });
  if (!first) return null;
  screenshots.push(first);

  // 滚动截取后续屏幕
  let atBottom = false;
  while (!atBottom) {
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const before = window.scrollY;
        window.scrollBy(0, window.innerHeight * 0.85);
        return { atBottom: window.scrollY === before };
      }
    });
    atBottom = result?.[0]?.result?.atBottom ?? true;
    if (atBottom) break;

    await new Promise(r => setTimeout(r, 300)); // 等待渲染
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 });
    if (dataUrl) screenshots.push(dataUrl);
    if (screenshots.length >= 10) break; // 最多10张，避免过长
  }

  // 滚动回顶部
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => window.scrollTo(0, 0)
  });

  if (screenshots.length === 1) return screenshots[0]; // 只有一张，无需拼接

  // 纵向拼接所有截图
  showStatus('loading', '正在拼接 ' + screenshots.length + ' 张截图...');
  return await _stitchImages(screenshots);
}

/** 将多张图片纵向拼接为一张 */
function _stitchImages(dataUrls) {
  return new Promise((resolve, reject) => {
    const images = [];
    let loaded = 0;

    dataUrls.forEach((url, i) => {
      const img = new Image();
      img.onload = () => {
        images[i] = img;
        if (++loaded === dataUrls.length) {
          // 所有图片加载完成，开始拼接
          const totalW = Math.max(...images.map(i => i.width));
          const totalH = images.reduce((sum, i) => sum + i.height, 0);
          // 估算重叠区域（约10%）
          const overlap = Math.round(images[0].height * 0.1);
          const finalH = totalH - overlap * (images.length - 1);

          const canvas = document.createElement('canvas');
          canvas.width = totalW;
          canvas.height = finalH;
          const ctx = canvas.getContext('2d');

          let y = 0;
          images.forEach((img, idx) => {
            ctx.drawImage(img, 0, y);
            y += img.height - (idx < images.length - 1 ? overlap : 0);
          });

          resolve(canvas.toDataURL('image/jpeg', 0.85));
        }
      };
      img.onerror = reject;
      img.src = url;
    });
  });
}

/** 截取当前标签页可见区域，通过沙盒中的本地PaddleOCR识别文字（ONNX推理，完全离线） */
async function captureAndOcr(tab) {
  try {
    showStatus('loading', '正在截取屏幕...');
    const dataUrl = await _scrollAndCapture(tab);
    if (!dataUrl) {
      showStatus('error', '屏幕截图失败，请确认当前页面不是系统页面');
      return null;
    }

    const basePath = chrome.runtime.getURL('ocr/');
    const text = await _sendToSandbox({ basePath, dataUrl }, (msg) => {
      showStatus('loading', '加载OCR模型：' + msg);
    });

    showStatus('loading', '正在本地OCR识别屏幕文字...');

    if (!text || !text.trim()) {
      showStatus('error', '屏幕OCR未识别到文字，当前页面可能不含可见文本');
      return null;
    }

    return {
      title: tab.title || '屏幕OCR',
      url: tab.url || '',
      content: text,
      length: text.length,
      truncated: false
    };
  } catch (err) {
    showStatus('error', '屏幕OCR失败：' + (err.message || '未知错误'));
    return null;
  }
}

function handleToggleScreenOcr() {
  state.screenOcr = !state.screenOcr;
  updateScreenOcrUI(state.screenOcr);
  if (state.screenOcr) {
    showStatus('success', '屏幕OCR已开启——截取可见页面用本地PP-OCRv5模型识别，完全离线');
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

/* ========== 自动分析（定时轮询 + 内容比对） ========== */

let _autoPollTimer = null;    // 轮询定时器
let _lastContentHash = '';    // 上一次提取的内容摘要
let _lastContentLen = 0;      // 上一次内容长度
let _autoAnalyzeStart = 0;    // 轮询开始时间
const _autoAnalyzeMaxMs = 200000; // 最大轮询时长 200 秒

/** 对文本取摘要：全内容哈希 */
function _contentHash(text) {
  if (!text) return '';
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  }
  return text.length + ':' + h;
}

/** 定时提取页面内容并与上次比对 */
async function _autoPollTick() {
  // 超过 200 秒自动停止
  if (Date.now() - _autoAnalyzeStart > _autoAnalyzeMaxMs) {
    handleToggleAutoAnalyze();
    showStatus('success', '自动分析已运行 200 秒，已自动停止');
    return;
  }

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || tab.url.startsWith('chrome://') ||
        tab.url.startsWith('edge://') || tab.url.startsWith('chrome-extension://')) return;

    let content = '';
    if (state.screenOcr) {
      const ocrResult = await captureAndOcr(tab);
      if (ocrResult) content = ocrResult.content;
    } else {
      let response;
      try {
        response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
        try { response = await chrome.tabs.sendMessage(tab.id, { action: 'extractContent' }); }
        catch { response = null; }
      }
      if (response && response.success) content = response.data.content;
    }

    if (!content) return;

    const hash = _contentHash(content);
    const len = content.length;
    const changed = (hash !== _lastContentHash);

    // 始终更新哈希，确保 AI 返回后能检测到最新变化
    _lastContentHash = hash;
    _lastContentLen = len;

    // AI 响应中则跳过分析，但哈希已更新
    if (state.isLoading) return;

    if (changed && _lastContentHash !== '') {
      showStatus('loading', '检测到页面内容变化，自动分析中...');
      _pulseStatus();

      if (state.screenOcr) {
        const [tab2] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab2) {
          const ocrResult = await captureAndOcr(tab2);
          if (ocrResult) state.pageData = ocrResult;
        }
      } else {
        state.pageData = { title: tab.title || '', url: tab.url || '', content, length: len, truncated: false };
      }
      updatePageInfo();
      await handleSendToAI();
    }

  } catch (err) {
    // 静默忽略轮询错误
  }
}

function handleToggleAutoAnalyze() {
  state.autoAnalyze = !state.autoAnalyze;
  updateAutoAnalyzeUI(state.autoAnalyze);

  if (state.autoAnalyze) {
    const seconds = Math.max(1, Math.min(60, parseInt(els.autoAnalyzeInterval.value) || 2));
    els.autoAnalyzeInterval.value = seconds;
    els.autoAnalyzeInterval.disabled = true;
    // 保存用户设置
    chrome.storage.local.set({ autoAnalyzeInterval: seconds });
    // 初始化
    _lastContentHash = '';
    _lastContentLen = 0;
    _autoAnalyzeStart = Date.now();
    // 启动轮询
    _autoPollTimer = setInterval(_autoPollTick, seconds * 1000);
    _autoPollTick();
    showStatus('success', '自动分析已开启——每 ' + seconds + ' 秒检测，持续 200 秒');
  } else {
    clearInterval(_autoPollTimer);
    _autoPollTimer = null;
    _lastContentHash = '';
    _lastContentLen = 0;
    _autoAnalyzeStart = 0;
    els.autoAnalyzeInterval.disabled = false;
    showStatus('success', '自动分析已关闭');
  }
}

function updateAutoAnalyzeUI(active) {
  if (active) {
    els.autoAnalyzeStatus.textContent = '已开启';
    els.autoAnalyzeStatus.className = 'reader-status on';
    els.autoAnalyzeToggleBtn.textContent = '关闭';
    els.autoAnalyzeToggleBtn.className = 'btn-reader-on';
  } else {
    els.autoAnalyzeStatus.textContent = '未开启';
    els.autoAnalyzeStatus.className = 'reader-status off';
    els.autoAnalyzeToggleBtn.textContent = '开启';
    els.autoAnalyzeToggleBtn.className = 'btn-reader-off';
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

/** 切换悬浮窗模式 */
async function handleToggleFloating() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { showStatus('error', '未找到活动标签页'); return; }

    // 先 ping 内容脚本是否存活
    try {
      await chrome.tabs.sendMessage(tab.id, { action: 'ping' });
    } catch {
      showStatus('error', '内容脚本未加载，请刷新页面后重试');
      return;
    }

    const resp = await chrome.tabs.sendMessage(tab.id, { action: 'toggleFloating' });
    if (resp && !resp.success) {
      showStatus('error', '悬浮窗错误：' + (resp.error || '未知'));
    }
  } catch (err) {
    console.error('悬浮窗切换失败:', err);
    showStatus('error', '悬浮窗切换失败：' + err.message);
  }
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
