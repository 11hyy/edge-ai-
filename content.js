/**
 * 网页AI助手 - 内容脚本
 * 功能：正文提取 / 纯净提取 / 阅读模式（实时清理页面干扰组件）
 */

// ==================== 阅读模式状态 ====================
let readerModeActive = false;
let readerStyleEl = null;
const readerHiddenEls = [];
let _readerScriptObserver = null; // DOM层：监听动态插入的script标签

// ==================== 侧边栏适配状态 ====================
let sidebarAdaptActive = false;
let sidebarAdaptStyleEl = null;

// ==================== 正文提取 ====================

function extractContent(options = {}) {
  // 1. 优先匹配语义化标签
  const semanticSelectors = [
    'article', '[role="main"]', 'main',
    '.post-content', '.article-content', '.entry-content',
    '.post-body', '#article-content', '.markdown-body',
    // 学习通/超星平台常见容器
    '.ans-cc', '.ans-attach-ct', '.course-list', '.chapter-content',
    '.prevNewDetail', '.timu', '.mark', '.markup', '.Edu_content',
    // 通用 MOOC 平台
    '.courseware', '.lesson-content', '.video-desc', '.tab-content'
  ];

  for (const selector of semanticSelectors) {
    const el = document.querySelector(selector);
    if (el) {
      const text = extractTextFromElement(el);
      if (text.length > 100) return buildResult(text);
    }
  }

  // 2. 通用容器
  const generalSelectors = [
    '.content', '#content', '.post', '.article',
    '.main-content', '#main-content', '.page-content'
  ];

  for (const selector of generalSelectors) {
    const el = document.querySelector(selector);
    if (el) {
      const text = extractTextFromElement(el);
      if (text.length > 100) return buildResult(text);
    }
  }

  // 3. 文本密度算法定位正文区
  const mainEl = findMainContentArea();
  if (mainEl) {
    const text = extractTextFromElement(mainEl);
    if (text.length > 100) return buildResult(text);
  }

  // 4. 全文兜底
  const text = extractTextFromElement(document.body);
  return buildResult(text);
}

/** 深度提取：先滚动页面触发懒加载，再提取全文 + iframe + 视频字幕 */
async function deepExtractContent() {
  const origY = window.scrollY;
  const origX = window.scrollX;

  // 滚动触发懒加载
  const totalHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight
  );
  const step = Math.floor(Math.min(window.innerHeight * 0.6, 500));

  for (let y = 0; y < totalHeight; y += step) {
    window.scrollTo(0, y);
    await new Promise(r => setTimeout(r, 500));
  }

  // 恢复原位
  window.scrollTo(origX, origY);

  // 等待可能的 AJAX 回调完成
  await new Promise(r => setTimeout(r, 300));

  // 合并提取：正文 + iframe + 视频字幕
  let allText = extractContent().content;

  const iframeText = extractIframeContent();
  if (iframeText) allText += '\n\n[iframe内容]\n' + iframeText;

  const subtitleText = extractVideoSubtitles();
  if (subtitleText) allText += '\n\n[视频字幕]\n' + subtitleText;

  return buildResult(allText);
}

/** 提取同源 iframe 内的文本内容 */
function extractIframeContent() {
  const iframes = document.querySelectorAll('iframe');
  const parts = [];

  for (const iframe of iframes) {
    try {
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) continue;
      const text = extractTextFromElement(doc.body);
      if (text.length > 50) parts.push(text);
    } catch {
      // 跨域 iframe 无法访问，跳过
    }
  }

  return parts.join('\n');
}

/** 提取视频字幕轨道文本（<track> 元素的文本内容） */
function extractVideoSubtitles() {
  const tracks = document.querySelectorAll('video track, audio track');
  const texts = [];

  for (const track of tracks) {
    // 尝试从 track 元素获取已加载的字幕文本
    if (track.track && track.track.cues) {
      const cues = [];
      for (let i = 0; i < track.track.cues.length; i++) {
        const cue = track.track.cues[i];
        if (cue.text) cues.push(cue.text);
      }
      if (cues.length > 0) {
        texts.push(`[${track.label || track.kind || '字幕'}]：${cues.join(' ')}`);
      }
    }
  }

  return texts.join('\n');
}

function findMainContentArea() {
  const candidates = document.querySelectorAll('div, section, .post, .article, .entry');
  let bestEl = null;
  let bestScore = 0;

  for (const el of candidates) {
    if (el.offsetHeight < 100) continue;
    if (el.matches('nav, header, footer, aside, .nav, .sidebar, .footer, .header, .menu, .ad, .ads, .comment, .comments')) continue;

    const textLen = el.textContent.replace(/\s+/g, ' ').trim().length;
    if (textLen < 200) continue;

    const tagCount = el.querySelectorAll('*').length;
    const density = tagCount / Math.max(textLen, 1);
    const score = textLen / (1 + density * 10);

    if (score > bestScore) { bestScore = score; bestEl = el; }
  }

  return bestEl;
}

function extractTextFromElement(el) {
  const clone = el.cloneNode(true);
  const noiseSelectors = [
    'script', 'style', 'noscript', 'iframe', 'svg', 'canvas',
    'nav', 'header', 'footer', 'aside',
    'input', 'textarea', 'select', 'button',
    '[aria-hidden="true"]', '[hidden]',
    '.nav', '.navbar', '.sidebar', '.footer', '.header',
    '.menu', '.dropdown', '.breadcrumb',
    '.ad', '.ads', '.advertisement', '.sponsor',
    '.social', '.share', '.comment', '.comments',
    '.related', '.recommend', '.suggestion',
    '.cookie', '.consent', '.popup', '.modal',
    '.pagination', '.page-nav',
    '.author-bio', '.meta', '.posted',
    // 教育平台内嵌AI助手（小U学伴/QChat/青软U+平台）
    '#qst_ai_container', '.qst-ai-container', '.qchat-wrapper',
    '[class*="ai-assistant"]', '[class*="chatbot"]', '[class*="robot"]',
    '[class*="assistant-wrap"]', '[class*="aiHelper"]',
    '[class*="QChat"]', '[class*="qchat"]', '[class*="chat-container"]',
    '[class*="ai-chat"]', '[class*="chat-panel"]', '[class*="chat-window"]'
  ];
  clone.querySelectorAll(noiseSelectors.join(',')).forEach(el => el.remove());

  const paragraphs = [];
  extractParagraphs(clone, paragraphs);

  // 合并选项短前缀（A、 → A、HTML）
  const merged = mergeOptionPrefixes(paragraphs);

  // 过滤内嵌 AI 助手打招呼内容
  const aiChatPatterns = [
    /我是.*(?:学伴|助手|小[Uu])/, /很高兴.*(?:一起学习|为你服务)/,
    /(?:学习|问题|困惑).*(?:告诉|问)我/, /我是你的.*助手/,
    /(?:你好|嗨|嘿).*(?:同学|小伙伴|朋友)/, /(?:AI|Ai|ai).*(?:助手|学伴)/,
    /assistantVisible|QChat|qchat/
  ];
  const filtered = merged.filter(p => {
    for (const re of aiChatPatterns) {
      if (re.test(p)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }
  return filtered.join('\n\n');
}

/** 将 "A、" 后紧跟 "HTML" 这种分离的选项合并为 "A、HTML" */
function mergeOptionPrefixes(paragraphs) {
  if (paragraphs.length < 2) return paragraphs;
  const result = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    // 短前缀（A、 B、 1、 ① 等）+ 后一行不是短前缀 → 合并
    if (p.length <= 6 && /^[A-Za-z0-9①②③④⑤⑥⑦⑧]?[\.、．）\)\s]+$/.test(p) && i + 1 < paragraphs.length) {
      const next = paragraphs[i + 1];
      if (next.length > 6 || !/^[A-Za-z0-9①②③④⑤⑥⑦⑧]?[\.、．）\)\s]+$/.test(next)) {
        result.push(p + next);
        i++;
        continue;
      }
    }
    result.push(p);
  }
  return result;
}

function extractParagraphs(node, result) {
  const blockTags = new Set(['P', 'SECTION', 'ARTICLE', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'TR']);
  const headingTags = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  // DIV 不在此列：太通用，会嵌套大量子元素，textContent 会合并所有内容

  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.textContent.replace(/\s+/g, ' ').trim();
      // 最低 1 字符，确保"3""错误"等短答案不丢失
      if (text.length >= 1) result.push(text);
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = child.tagName;
      if (tag === 'PRE') {
        const text = child.textContent.trim();
        if (text.length >= 5) result.push(text);
      } else if (blockTags.has(tag)) {
        const text = child.textContent.replace(/\s+/g, ' ').trim();
        if (text.length >= 1) result.push(text);
      } else if (tag === 'UL' || tag === 'OL') {
        for (const li of child.children) {
          const text = li.textContent.replace(/\s+/g, ' ').trim();
          if (text.length >= 1) result.push('• ' + text);
        }
      } else if (tag !== 'BR') {
        extractParagraphs(child, result);
      }
    }
  }
}

function buildResult(text) {
  // 长文本上限 24000 字符，避免 AI 上下文溢出
  const maxLength = 24000;

  // ── 去重：移除重复段落（Jaccard ≥ 90% 判为重复，比之前更保守）──
  let content = deduplicateParagraphs(text);

  let truncated = false;
  if (content.length > maxLength) {
    const breakPoints = ['\n\n', '。', '！', '？', '\n', '. '];
    let cutAt = maxLength;
    for (const bp of breakPoints) {
      const idx = content.lastIndexOf(bp, maxLength);
      if (idx > maxLength * 0.6) { cutAt = idx + bp.length; break; }
    }
    content = content.substring(0, cutAt).trim();
    truncated = true;
  }

  return {
    title: document.title,
    url: window.location.href,
    content: content,
    length: content.length,
    truncated: truncated
  };
}

/**
 * 段落级去重：通过指纹 + 相似度比对，过滤重复/高度相似的文本块
 * 解决同一段文字在正文、摘要、推荐位等多次出现的问题
 */
function deduplicateParagraphs(text) {
  const blocks = text.split('\n\n').filter(b => b.trim().length >= 2);
  if (blocks.length <= 1) return text;

  const seen = [];   // { fp, len, words }
  const unique = [];

  for (const block of blocks) {
    if (isDuplicateBlock(block, seen)) continue;
    const fp = makeFingerprint(block);
    seen.push({
      fp: fp,
      len: fp.length,
      words: fp.length >= 80 ? new Set(fp.split(/\s+/)) : null
    });
    unique.push(block);
  }

  return unique.join('\n\n');
}

/** 生成归一化指纹：去标点、统一大小写、压缩空格 */
function makeFingerprint(text) {
  return text.toLowerCase()
    .replace(/[^\w\s一-鿿぀-ゟ゠-ヿ가-힯]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 判断当前块是否与已有块重复 */
function isDuplicateBlock(text, seen) {
  const fp = makeFingerprint(text);
  if (fp.length < 20) return false;  // 太短的不去重，保留

  for (const s of seen) {
    // 快速排除：长度差超过 35%
    if (Math.abs(fp.length - s.len) > s.len * 0.35) continue;

    // 短文本（<100字符）：精确指纹匹配
    if (fp.length < 100) {
      if (fp === s.fp) return true;
      continue;
    }

    // 长文本：Jaccard ≥ 90% 判为重复（保守阈值，保护学术/技术内容）
    const words = new Set(fp.split(/\s+/));
    let overlap = 0;
    for (const w of words) {
      if (s.words.has(w)) overlap++;
    }
    const ratio = overlap / Math.min(words.size, s.words.size);
    if (ratio >= 0.9) return true;
  }

  return false;
}

// ==================== 阅读模式 ====================

function enableReaderMode() {
  if (readerModeActive) return { success: false, message: '阅读模式已开启' };

  // 注入隐藏干扰元素的全局样式（O(1)，不遍历DOM）
  const css = `
    nav, header:not([id]), footer:not([id]), aside,
    .nav, .navbar, .navigation, .menu, .sidebar, .side-nav,
    .footer, .site-footer, .page-footer, .header, .site-header, .page-header,
    .breadcrumb, .pagination, .page-nav, .prev-next,
    .ad, .ads, .advertisement, .sponsor, [class*="ad-"], [class*="ads-"],
    [id*="google_ads"], [id*="adslot"], [id*="banner-ad"],
    [class*="cookie"], [class*="consent"], [class*="gdpr"], [class*="cc-banner"],
    [class*="modal"], [class*="overlay"], [class*="popup"], [class*="lightbox"],
    [role="dialog"], [role="alertdialog"],
    [class*="sidebar"], [class*="toolbar"], [class*="side-bar"], [class*="side-tool"],
    [class*="floating"], [class*="float-"],
    [class*="social"], [class*="share"], [class*="sharing"],
    [class*="comment"], [class*="related"], [class*="recommend"], [class*="suggestion"],
    [class*="chat"], [class*="widget"], [class*="intercom"], [class*="drift"],
    [class*="messenger"], [class*="livechat"], [class*="chatbot"], [class*="zendesk"],
    [class*="newsletter"], [class*="subscribe"], [class*="signup"], [class*="paywall"],
    [class*="back-to-top"], [class*="scroll-to-top"],
    iframe[src*="ad"], iframe[src*="doubleclick"]
    { display: none !important; visibility: hidden !important; height: 0 !important; overflow: hidden !important; }

    /* 正文区域：加宽、居中、舒适排版 */
    article, main, [role="main"],
    .post-content, .article-content, .entry-content, .post-body,
    .content, #content, .post, .article, .main-content, #main-content,
    .markdown-body, .page-content
    {
      max-width: 780px !important;
      margin-left: auto !important;
      margin-right: auto !important;
      padding: 24px 20px !important;
      font-size: 17px !important;
      line-height: 1.85 !important;
      color: #222 !important;
      float: none !important;
      width: auto !important;
    }

    /* 正文内段落间距 */
    article p, main p, .post-content p, .article-content p, .entry-content p,
    .content p, #content p, .post p, .article p
    { margin-bottom: 1.2em !important; }

    body { background: #f0f0f0 !important; }
  `;

  readerStyleEl = document.createElement('style');
  readerStyleEl.id = '__ai_reader_mode__';
  readerStyleEl.textContent = css;
  document.head.appendChild(readerStyleEl);

  // 轻量清理：仅检查有内联 position:fixed/sticky 的元素（不含getComputedStyle，不触发重排）
  const floatTargets = document.querySelectorAll('div, span, aside, section');
  for (let i = 0; i < floatTargets.length; i++) {
    const el = floatTargets[i];
    const inline = el.getAttribute('style') || '';
    if ((inline.includes('position:fixed') || inline.includes('position: fixed') ||
         inline.includes('position:sticky') || inline.includes('position: sticky')) &&
        !isContentElement(el)) {
      readerHiddenEls.push(el);
      el.style.setProperty('display', 'none', 'important');
    }
  }

  // DOM层：实时移除动态插入的<script>标签（仅监听head和body，避免全树遍历卡死）
  _readerScriptObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'SCRIPT') {
          node.remove();
        }
      }
    }
  });
  if (document.head) _readerScriptObserver.observe(document.head, { childList: true });
  if (document.body) _readerScriptObserver.observe(document.body, { childList: true, subtree: true });

  // 网络层：启用 declarativeNetRequest 规则拦截脚本资源
  chrome.runtime.sendMessage({ action: 'enableReaderRules' }).catch(() => {});

  readerModeActive = true;
  return { success: true, mode: 'on', floatHidden: readerHiddenEls.length };
}

function disableReaderMode() {
  if (!readerModeActive) return { success: false, message: '阅读模式未开启' };

  if (readerStyleEl) { readerStyleEl.remove(); readerStyleEl = null; }

  // 停止 DOM 层监听
  if (_readerScriptObserver) { _readerScriptObserver.disconnect(); _readerScriptObserver = null; }

  // 禁用网络层拦截规则
  chrome.runtime.sendMessage({ action: 'disableReaderRules' }).catch(() => {});

  for (const el of readerHiddenEls) {
    el.style.display = '';
  }
  readerHiddenEls.length = 0;

  readerModeActive = false;
  return { success: true, mode: 'off' };
}

function toggleReaderMode() {
  return readerModeActive ? disableReaderMode() : enableReaderMode();
}

function isContentElement(el) {
  if (el.textContent.replace(/\s+/g, '').length > 400) return true;
  if (el.querySelector('article, [role="main"], main, h1, h2, h3')) return true;
  return false;
}

// ==================== 侧边栏适配 ====================

function enableSidebarAdapt() {
  if (sidebarAdaptActive) return { success: false, message: '侧边栏适配已开启' };

  const css = `
    html {
      margin-right: 400px !important;
    }
  `;

  sidebarAdaptStyleEl = document.createElement('style');
  sidebarAdaptStyleEl.id = '__ai_sidebar_adapt__';
  sidebarAdaptStyleEl.textContent = css;
  document.head.appendChild(sidebarAdaptStyleEl);

  sidebarAdaptActive = true;
  return { success: true, mode: 'on' };
}

function disableSidebarAdapt() {
  if (!sidebarAdaptActive) return { success: false, message: '侧边栏适配未开启' };

  if (sidebarAdaptStyleEl) { sidebarAdaptStyleEl.remove(); sidebarAdaptStyleEl = null; }

  sidebarAdaptActive = false;
  return { success: true, mode: 'off' };
}

function toggleSidebarAdapt() {
  return sidebarAdaptActive ? disableSidebarAdapt() : enableSidebarAdapt();
}

// ==================== 图片检测（OCR 前置） ====================

/** 定位正文区域内的有效图片，返回 src 列表供后续 base64 转换 */
function detectImages() {
  const mainEl = findMainContentArea() || document.body;
  const imgs = mainEl.querySelectorAll('img, picture img');
  const result = [];

  for (const img of imgs) {
    // ── 解析真实图片 URL（处理懒加载）──
    let src = (img.src || '').trim();
    if (!src || src.startsWith('data:image/svg') || src.startsWith('data:image/gif;base64')) {
      // 尝试懒加载属性
      src = (img.getAttribute('data-src')
          || img.getAttribute('data-original')
          || img.getAttribute('data-lazy-src')
          || img.getAttribute('data-url')
          || img.getAttribute('srcset')?.split(',')[0]?.trim()?.split(' ')[0]
          || '').trim();
    }
    if (!src) continue;

    // 过滤 SVG 占位和 data URI 小图
    if (src.startsWith('data:image/svg')) continue;

    // 过滤太小或不可见的图（懒加载图可能 naturalWidth=0，跳过尺寸检查）
    const isLazyLoaded = img.naturalWidth === 0;
    if (!isLazyLoaded) {
      if (img.naturalWidth < 80 || img.naturalHeight < 80) continue;
      if (img.clientWidth < 20 || img.clientHeight < 20) continue;
    }

    // 过滤图标/头像/装饰图
    const low = src.toLowerCase();
    if (/[/.](icon|logo|avatar|emoji|favicon|pixel)[/.]/.test(low)) continue;
    if (/(\b|[-_])(icon|avatar|logo|spacer|blank)(\b|[-_])/.test(low)) continue;

    // 超大图标记（> 4MP），后续 resize 处理
    const tooLarge = !isLazyLoaded && img.naturalWidth * img.naturalHeight > 4000000;

    result.push({
      src: src,
      alt: (img.alt || '').trim(),
      width: img.naturalWidth || 0,
      height: img.naturalHeight || 0,
      tooLarge: tooLarge
    });

    if (result.length >= 6) break;
  }

  return result;
}

// ==================== 消息路由 ====================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'ping') {
    sendResponse({ success: true });
    return false;
  }

  if (request.action === 'extractContent') {
    try { sendResponse({ success: true, data: extractContent() }); }
    catch (err) { sendResponse({ success: false, error: '提取失败：' + err.message }); }
    return false;
  }

  if (request.action === 'deepExtract') {
    deepExtractContent()
      .then(data => sendResponse({ success: true, data }))
      .catch(err => sendResponse({ success: false, error: '深度提取失败：' + err.message }));
    return true; // 异步响应
  }

  if (request.action === 'toggleReaderMode') {
    try { sendResponse(toggleReaderMode()); }
    catch (err) { sendResponse({ success: false, error: '阅读模式切换失败：' + err.message }); }
    return false;
  }

  if (request.action === 'getReaderState') {
    sendResponse({ active: readerModeActive });
    return false;
  }

  if (request.action === 'toggleSidebarAdapt') {
    try { sendResponse(toggleSidebarAdapt()); }
    catch (err) { sendResponse({ success: false, error: '侧边栏适配切换失败：' + err.message }); }
    return false;
  }

  if (request.action === 'getSidebarAdaptState') {
    sendResponse({ active: sidebarAdaptActive });
    return false;
  }

  if (request.action === 'detectImages') {
    try { sendResponse({ success: true, images: detectImages() }); }
    catch (err) { sendResponse({ success: false, error: '图片检测失败：' + err.message }); }
    return false;
  }

  if (request.action === 'toggleFloating') {
    try { toggleFloat(); sendResponse({ success: true }); }
    catch (err) { sendResponse({ success: false, error: err.message }); }
    return false;
  }

  return false;
});

// ==================== 悬浮窗 ====================

let _floatContainer = null;
let _floatVisible = false;

function createFloatingWindow() {
  if (_floatContainer) return;

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = chrome.runtime.getURL('floating.css');
  document.head.appendChild(link);

  _floatContainer = document.createElement('div');
  _floatContainer.className = 'ai-float-container';
  _floatContainer.innerHTML = `
    <div class="ai-float-header">
      <span>网页AI助手</span>
      <div class="ai-float-actions">
        <button class="ai-float-btn" id="aiFloatSidebar" title="切换到侧边栏">□</button>
        <button class="ai-float-btn" id="aiFloatMin" title="最小化">─</button>
        <button class="ai-float-btn" id="aiFloatClose" title="关闭">×</button>
      </div>
    </div>
    <iframe class="ai-float-body" src="${chrome.runtime.getURL('sidepanel/sidepanel.html')}?float=true"></iframe>
    <div class="ai-float-resize"></div>
  `;

  document.body.appendChild(_floatContainer);

  _setupFloatDrag();
  _setupFloatResize();

  _floatContainer.querySelector('#aiFloatMin').addEventListener('click', () => {
    _floatContainer.classList.toggle('minimized');
  });
  _floatContainer.querySelector('#aiFloatClose').addEventListener('click', toggleFloat);
  _floatContainer.querySelector('#aiFloatSidebar').addEventListener('click', () => {
    toggleFloat(); // 关闭悬浮窗
    chrome.runtime.sendMessage({ action: 'openSidePanel' }); // 打开侧边栏
  });

  _floatContainer.style.display = 'none';
}

function toggleFloat() {
  if (!_floatContainer) {
    try { createFloatingWindow(); }
    catch (err) { throw new Error('创建悬浮窗失败：' + err.message); }
  }
  if (!_floatContainer) throw new Error('悬浮窗容器创建失败');
  _floatVisible = !_floatVisible;
  _floatContainer.style.display = _floatVisible ? 'flex' : 'none';

  // 打开悬浮窗时通知侧边栏关闭
  if (_floatVisible) {
    chrome.storage.local.set({ closeSidePanel: Date.now() });
  }
}

function _setupFloatDrag() {
  const header = _floatContainer.querySelector('.ai-float-header');
  let dragging = false, sx, sy, sl, st;
  header.addEventListener('mousedown', (e) => {
    if (e.target.closest('.ai-float-btn')) return;
    dragging = true; sx = e.clientX; sy = e.clientY;
    const r = _floatContainer.getBoundingClientRect();
    sl = r.left; st = r.top;
    _floatContainer.style.transition = 'none';
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    _floatContainer.style.left = (sl + e.clientX - sx) + 'px';
    _floatContainer.style.top = (st + e.clientY - sy) + 'px';
    _floatContainer.style.right = 'auto';
  });
  document.addEventListener('mouseup', () => { dragging = false; _floatContainer.style.transition = ''; });
}

function _setupFloatResize() {
  const handle = _floatContainer.querySelector('.ai-float-resize');
  let resizing = false, sx, sy, sw, sh;
  handle.addEventListener('mousedown', (e) => {
    resizing = true; sx = e.clientX; sy = e.clientY;
    sw = _floatContainer.offsetWidth; sh = _floatContainer.offsetHeight;
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    _floatContainer.style.width = Math.max(300, sw + (e.clientX - sx)) + 'px';
    _floatContainer.style.height = Math.max(400, sh + (e.clientY - sy)) + 'px';
  });
  document.addEventListener('mouseup', () => { resizing = false; });
}
