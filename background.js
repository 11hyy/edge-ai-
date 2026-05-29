// 点击扩展图标时打开侧边栏
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

// 统一消息处理
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'openSidePanel') {
    if (sender.tab) {
      chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {});
    }
    sendResponse({ success: true });
  }

  if (request.action === 'fetchImage') {
    fetchImageAsBase64(request.url).then(sendResponse);
    return true; // 异步响应
  }

  // 阅读模式：启用/禁用网络层拦截规则
  if (request.action === 'enableReaderRules') {
    chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: ['reader_rules']
    }).then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'disableReaderRules') {
    chrome.declarativeNetRequest.updateEnabledRulesets({
      disableRulesetIds: ['reader_rules']
    }).then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

async function fetchImageAsBase64(url) {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();

    if (blob.size > 2 * 1024 * 1024) {
      return await compressImage(blob);
    }

    return await blobToDataUrl(blob);
  } catch {
    return null;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

async function compressImage(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const maxDim = 1280;
    let w = bmp.width, h = bmp.height;
    if (w > maxDim || h > maxDim) {
      const ratio = maxDim / Math.max(w, h);
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }
    const offscreen = new OffscreenCanvas(w, h);
    const ctx = offscreen.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    const compressed = await offscreen.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    return await blobToDataUrl(compressed);
  } catch {
    return null;
  }
}
