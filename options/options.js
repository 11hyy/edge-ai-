/* ========== 页面初始化 ========== */
document.addEventListener('DOMContentLoaded', () => {
  loadSettings();
  bindEvents();
});

/* ========== 加载已保存的设置 ========== */
function loadSettings() {
  chrome.storage.sync.get(['apiConfig'], (result) => {
    const config = result.apiConfig || getDefaultConfig();
    document.getElementById('endpoint').value = config.endpoint || '';
    document.getElementById('apiKey').value = config.apiKey || '';
    document.getElementById('model').value = config.model || '';
    document.getElementById('systemPrompt').value = config.systemPrompt || '';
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

/* ========== 读取当前表单值 ========== */
function getFormConfig() {
  return {
    endpoint: document.getElementById('endpoint').value.trim(),
    apiKey: document.getElementById('apiKey').value.trim(),
    model: document.getElementById('model').value.trim(),
    systemPrompt: document.getElementById('systemPrompt').value.trim()
  };
}

/* ========== 事件绑定 ========== */
function bindEvents() {
  document.getElementById('settingsForm').addEventListener('submit', handleSave);
  document.getElementById('resetBtn').addEventListener('click', handleReset);
  document.getElementById('toggleKeyBtn').addEventListener('click', toggleKeyVisibility);
  document.getElementById('testBtn').addEventListener('click', handleTestConnection);
}

/* ========== 测试 API 连接 ========== */
async function handleTestConnection() {
  const config = getFormConfig();
  const btn = document.getElementById('testBtn');

  // 基础校验
  if (!config.endpoint) {
    showFormStatus('error', '请先输入 API 端点地址');
    return;
  }
  if (!config.apiKey) {
    showFormStatus('error', '请先输入 API Key');
    return;
  }
  if (!config.model) {
    showFormStatus('error', '请先输入模型名称');
    return;
  }

  try {
    new URL(config.endpoint);
  } catch {
    showFormStatus('error', 'API 端点地址格式不正确，请输入完整 URL（含 https://）');
    return;
  }

  // 开始测试
  btn.disabled = true;
  btn.textContent = '测试中...';
  showFormStatus('loading', '正在连接 API 服务器...');

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    const response = await fetch(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'user', content: 'hi' }
        ],
        max_tokens: 5
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (response.status === 404) {
      showFormStatus('error', '404 错误：API 端点地址不存在，请检查 URL 路径是否正确。\n\n常见端点格式：\n- OpenAI: https://api.openai.com/v1/chat/completions\n- DeepSeek: https://api.deepseek.com/chat/completions\n- 通义千问: https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
      return;
    }

    if (response.status === 401 || response.status === 403) {
      showFormStatus('error', `认证失败 (${response.status})：API Key 无效或已过期，请检查密钥是否正确`);
      return;
    }

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const errMsg = data?.error?.message || `HTTP ${response.status}`;
      showFormStatus('error', `API 返回错误：${errMsg}`);
      return;
    }

    if (data && data.choices && data.choices.length > 0) {
      showFormStatus('success', '连接测试成功！API 配置正确，可以正常使用');
    } else {
      showFormStatus('error', 'API 返回格式异常，请确认端点是否为 OpenAI 兼容格式 (/chat/completions)');
    }

  } catch (err) {
    if (err.name === 'AbortError') {
      showFormStatus('error', '连接超时（15秒），请检查：\n1. 网络是否能访问该 API 地址\n2. 端点 URL 是否拼写正确\n3. 是否需要配置代理');
    } else if (err.message.includes('Failed to fetch') || err.message.includes('NetworkError')) {
      showFormStatus('error', '网络请求失败，可能原因：\n1. API 服务器不可达\n2. 浏览器阻止了跨域请求（CORS）\n3. 需要 HTTPS 但使用了 HTTP');
    } else {
      showFormStatus('error', `连接失败：${err.message}`);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = '测试连接';
  }
}

/* ========== 保存设置 ========== */
function handleSave(e) {
  e.preventDefault();

  const config = getFormConfig();

  if (!config.endpoint) {
    showFormStatus('error', '请输入 API 端点地址');
    return;
  }

  if (!config.apiKey) {
    showFormStatus('error', '请输入 API Key');
    return;
  }

  if (!config.model) {
    showFormStatus('error', '请输入模型名称');
    return;
  }

  try {
    new URL(config.endpoint);
  } catch {
    showFormStatus('error', 'API 端点地址格式不正确');
    return;
  }

  chrome.storage.sync.set({ apiConfig: config }, () => {
    if (chrome.runtime.lastError) {
      showFormStatus('error', '保存失败：' + chrome.runtime.lastError.message);
      return;
    }
    showFormStatus('success', '设置已保存成功');
  });
}

/* ========== 恢复默认 ========== */
function handleReset() {
  const config = getDefaultConfig();
  document.getElementById('endpoint').value = config.endpoint;
  document.getElementById('apiKey').value = config.apiKey;
  document.getElementById('model').value = config.model;
  document.getElementById('systemPrompt').value = config.systemPrompt;
  showFormStatus('success', '已恢复默认设置（仍需保存）');
}

/* ========== 显示/隐藏 Key ========== */
function toggleKeyVisibility() {
  const input = document.getElementById('apiKey');
  const btn = document.getElementById('toggleKeyBtn');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '🙈';
  } else {
    input.type = 'password';
    btn.textContent = '👁';
  }
}

/* ========== 表单状态提示 ========== */
function showFormStatus(type, message) {
  const el = document.getElementById('formStatus');
  el.className = 'form-status ' + type;
  el.textContent = message;
  el.classList.remove('hidden');

  // loading 和 success 自动隐藏时间不同
  if (type === 'success') {
    setTimeout(() => {
      if (el.textContent === message) el.classList.add('hidden');
    }, 5000);
  }
}
