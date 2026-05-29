/**
 * 悬浮窗注入脚本
 * 在页面中创建一个可拖拽、可缩放的 AI 助手悬浮窗
 */

(function() {
  if (window.__aiFloatInjected) {
    // 已注入，直接触发显示
    if (window.__aiFloatToggle) window.__aiFloatToggle();
    return;
  }
  window.__aiFloatInjected = true;

  let container = null;
  let toggleBtn = null;
  let isVisible = false;

  /** 显示/隐藏悬浮窗 */
  function toggleVisibility() {
    if (!container) return;
    isVisible = !isVisible;
    container.style.display = isVisible ? 'flex' : 'none';
    if (toggleBtn) toggleBtn.style.display = isVisible ? 'none' : 'flex';
  }

  // 暴露给后续调用
  window.__aiFloatToggle = toggleVisibility;

  /** 创建悬浮窗 */
  function createFloatingWindow() {
    container = document.createElement('div');
    container.className = 'ai-float-container';
    container.innerHTML = `
      <div class="ai-float-header">
        <span>网页AI助手</span>
        <div class="ai-float-actions">
          <button class="ai-float-btn" id="aiFloatMin" title="最小化">─</button>
          <button class="ai-float-btn" id="aiFloatClose" title="关闭">×</button>
        </div>
      </div>
      <iframe class="ai-float-body" src="${chrome.runtime.getURL('sidepanel/sidepanel.html')}"></iframe>
      <div class="ai-float-resize"></div>
    `;

    toggleBtn = document.createElement('button');
    toggleBtn.className = 'ai-float-toggle';
    toggleBtn.title = '网页AI助手';
    toggleBtn.textContent = 'AI';
    toggleBtn.addEventListener('click', toggleVisibility);

    document.body.appendChild(container);
    document.body.appendChild(toggleBtn);

    setupDrag();
    setupResize();
    setupButtons();

    // 默认隐藏，等待首次 toggle
    container.style.display = 'none';
  }

  function setupDrag() {
    const header = container.querySelector('.ai-float-header');
    let isDragging = false;
    let startX, startY, startLeft, startTop;

    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('.ai-float-btn')) return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = container.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;
      container.style.transition = 'none';
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      container.style.left = (startLeft + e.clientX - startX) + 'px';
      container.style.top = (startTop + e.clientY - startY) + 'px';
      container.style.right = 'auto';
    });

    document.addEventListener('mouseup', () => {
      isDragging = false;
      container.style.transition = '';
    });
  }

  function setupResize() {
    const handle = container.querySelector('.ai-float-resize');
    let isResizing = false;
    let startX, startY, startW, startH;

    handle.addEventListener('mousedown', (e) => {
      isResizing = true;
      startX = e.clientX;
      startY = e.clientY;
      startW = container.offsetWidth;
      startH = container.offsetHeight;
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isResizing) return;
      container.style.width = Math.max(300, startW + (e.clientX - startX)) + 'px';
      container.style.height = Math.max(400, startH + (e.clientY - startY)) + 'px';
    });

    document.addEventListener('mouseup', () => { isResizing = false; });
  }

  function setupButtons() {
    container.querySelector('#aiFloatMin').addEventListener('click', () => {
      container.classList.toggle('minimized');
    });
    container.querySelector('#aiFloatClose').addEventListener('click', toggleVisibility);
  }

  // 监听来自侧边栏的切换消息
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'toggleFloating') toggleVisibility();
  });

  createFloatingWindow();
  // 首次注入时自动显示
  toggleVisibility();
})();
