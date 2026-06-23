/** xsbridge Web Admin UI */

const token = localStorage.getItem('xsbridge_token') ?? '';

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...options, headers });
  let body;
  try {
    body = await res.json();
  } catch {
    body = { ok: false, error: `${res.status} ${res.statusText}` };
  }
  if (!res.ok || !body.ok) {
    const err = new Error(body.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return body.data;
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast ${type} show`;
  setTimeout(() => toast.classList.remove('show'), 3000);
}

function formatAgo(iso) {
  if (!iso) return '—';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60000) return `${Math.floor(ms / 1000)} 秒前`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)} 分钟前`;
  if (ms < 86400000) return `${Math.floor(ms / 3600000)} 小时前`;
  return `${Math.floor(ms / 86400000)} 天前`;
}

// Tabs
for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
  });
}

// Overview
let lastStatus = null;
let lastStats = null;

function renderOverview() {
  const cards = document.getElementById('overviewCards');
  const bridge = lastStatus?.bridge;
  const stats = lastStats;
  const service = lastStatus?.service;

  const items = [
    { label: 'Bridge 状态', value: bridge?.connected ? '运行中' : '未启动' },
    { label: 'Bot 名称', value: bridge?.botName || '—' },
    { label: '总消息数', value: stats?.totalMessages ?? 0 },
    { label: '活跃会话', value: bridge?.activeSessions ?? 0 },
    { label: '活跃任务', value: bridge?.activeRuns ?? 0 },
    { label: '待处理', value: bridge?.pendingScopes ?? 0 },
    { label: '系统服务', value: service ? (service.running ? '运行中' : '已停止') : '不支持' },
    { label: '前台进程', value: (lastStatus?.registry || []).length },
  ];

  cards.innerHTML = items.map((it) => `
    <div class="card">
      <div class="label">${it.label}</div>
      <div class="value">${it.value}</div>
    </div>
  `).join('');

  const intentNames = { text: '文字', image: '图片', video: '视频', feishu: '飞书', command: '命令' };
  const grid = document.getElementById('intentGrid');
  const counts = stats?.intentCounts || {};
  grid.innerHTML = Object.entries(intentNames).map(([key, name]) => `
    <div class="intent-item">
      <div class="name">${name}</div>
      <div class="count">${counts[key] ?? 0}</div>
    </div>
  `).join('');

  const pill = document.getElementById('connectionStatus');
  pill.textContent = '已连接';
  pill.className = 'status-pill ok';
}

async function refreshOverview() {
  try {
    const [status, stats] = await Promise.all([api('/api/status'), api('/api/stats')]);
    lastStatus = status;
    lastStats = stats;
    renderOverview();
  } catch (err) {
    document.getElementById('connectionStatus').textContent = '连接失败';
    document.getElementById('connectionStatus').className = 'status-pill error';
    console.error(err);
  }
}

refreshOverview();
setInterval(refreshOverview, 5000);

// Config
let currentConfig = null;

function makeField(key, value, parentKey = '') {
  const fullKey = parentKey ? `${parentKey}.${key}` : key;
  const label = key;

  if (key === 'meta') return ''; // read-only metadata

  if (Array.isArray(value)) {
    return `
      <div class="field">
        <label>${label}</label>
        <textarea data-key="${fullKey}">${value.join('\n')}</textarea>
      </div>
    `;
  }

  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).map(([k, v]) => makeField(k, v, fullKey)).join('');
    return `
      <div class="field-group">
        <div class="field-group-title">${label}</div>
        ${fields}
      </div>
    `;
  }

  const inputType = typeof value === 'number' ? 'number' : (key.toLowerCase().includes('secret') || key.toLowerCase().includes('key') ? 'password' : 'text');
  return `
    <div class="field">
      <label>${label}</label>
      <input type="${inputType}" data-key="${fullKey}" value="${value === undefined || value === null ? '' : String(value).replace(/"/g, '&quot;')}">
    </div>
  `;
}

async function loadConfig() {
  currentConfig = await api('/api/config');
  const form = document.getElementById('configForm');
  form.innerHTML = Object.entries(currentConfig).map(([k, v]) => makeField(k, v)).join('');
}

function setNested(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    cur = cur[keys[i]];
  }
  const last = keys[keys.length - 1];
  if (Array.isArray(cur[last])) {
    cur[last] = value.split('\n').map((s) => s.trim()).filter(Boolean);
  } else if (typeof cur[last] === 'number') {
    const n = Number(value);
    cur[last] = Number.isFinite(n) ? n : value;
  } else if (typeof cur[last] === 'boolean') {
    cur[last] = value === 'true' || value === true;
  } else {
    cur[last] = value;
  }
}

document.getElementById('saveConfigBtn').addEventListener('click', async () => {
  const payload = JSON.parse(JSON.stringify(currentConfig));
  for (const el of document.querySelectorAll('#configForm [data-key]')) {
    setNested(payload, el.dataset.key, el.value);
  }
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify(payload) });
    showToast('配置已保存');
    await loadConfig();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('reloadConfigBtn').addEventListener('click', () => {
  loadConfig().then(() => showToast('配置已重新加载'));
});

loadConfig();

// Service
async function refreshService() {
  const data = await api('/api/service/status');
  const cards = document.getElementById('serviceCards');
  cards.innerHTML = `
    <div class="card"><div class="label">平台</div><div class="value">${data.platform || '—'}</div></div>
    <div class="card"><div class="label">已安装</div><div class="value">${data.installed ? '是' : '否'}</div></div>
    <div class="card"><div class="label">运行中</div><div class="value">${data.running ? '是' : '否'}</div></div>
    <div class="card"><div class="label">PID</div><div class="value">${data.pid || '—'}</div></div>
  `;
}

async function doService(action) {
  const out = document.getElementById('serviceOutput');
  out.textContent = `正在执行 ${action} ...`;
  try {
    await api(`/api/service/${action}`, { method: 'POST' });
    out.textContent = `✓ ${action} 执行成功`;
    showToast(`服务 ${action} 成功`);
    await refreshService();
    await refreshOverview();
  } catch (err) {
    out.textContent = `✗ ${action} 失败: ${err.message}`;
    showToast(err.message, 'error');
  }
}

document.getElementById('serviceStart').addEventListener('click', () => doService('start'));
document.getElementById('serviceStop').addEventListener('click', () => doService('stop'));
document.getElementById('serviceRestart').addEventListener('click', () => doService('restart'));
document.getElementById('serviceRefresh').addEventListener('click', () => {
  refreshService().then(() => showToast('状态已刷新'));
});

refreshService();

// Logs
let logEventSource = null;

function appendLog(text) {
  const view = document.getElementById('logView');
  view.textContent += text;
  view.scrollTop = view.scrollHeight;
}

document.getElementById('logLoad').addEventListener('click', async () => {
  if (logEventSource) {
    logEventSource.close();
    logEventSource = null;
    document.getElementById('logFollow').textContent = '实时推送';
    document.getElementById('logFollow').classList.add('primary');
  }
  const type = document.getElementById('logType').value;
  const lines = document.getElementById('logLines').value;
  const data = await api(`/api/logs?type=${type}&lines=${lines}`);
  document.getElementById('logView').textContent = data.text || '(无日志)';
});

document.getElementById('logFollow').addEventListener('click', () => {
  if (logEventSource) {
    logEventSource.close();
    logEventSource = null;
    document.getElementById('logFollow').textContent = '实时推送';
    document.getElementById('logFollow').classList.add('primary');
    return;
  }

  const type = document.getElementById('logType').value;
  const followBtn = document.getElementById('logFollow');
  followBtn.textContent = '停止推送';
  followBtn.classList.remove('primary');
  document.getElementById('logView').textContent = '';

  const qs = new URLSearchParams({ type, lines: '100', follow: 'true' });
  const url = `/api/logs?${qs.toString()}`;
  logEventSource = new EventSource(url);
  logEventSource.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.initial) {
      document.getElementById('logView').textContent = data.text || '';
    } else {
      appendLog(data.text);
    }
  };
  logEventSource.onerror = () => {
    showToast('日志推送连接中断', 'error');
    logEventSource.close();
    logEventSource = null;
    followBtn.textContent = '实时推送';
    followBtn.classList.add('primary');
  };
});

document.getElementById('logClear').addEventListener('click', () => {
  document.getElementById('logView').textContent = '';
});

// Registry
async function refreshRegistry() {
  const entries = await api('/api/registry');
  const tbody = document.getElementById('registryBody');
  if (entries.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">当前没有运行中的前台进程</td></tr>';
    return;
  }
  tbody.innerHTML = entries.map((e, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${e.id}</td>
      <td>${e.pid}</td>
      <td>${e.botName ? `${e.botName} (${e.appId})` : e.appId}</td>
      <td>${formatAgo(e.startedAt)}</td>
    </tr>
  `).join('');
}

refreshRegistry();
setInterval(refreshRegistry, 10000);
