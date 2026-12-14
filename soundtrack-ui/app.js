'use strict';

// 项目开源署名与仓库地址（统一驱动顶栏、侧栏、首页与版本信息弹窗）
const SOUNDTRACK_PROJECT_META = Object.freeze({
  name: '声轨 · Soundtrack',
  author: 'biackgao',
  repoUrl: 'https://github.com/biackgao/Soundtrack',
  repoLabel: 'github.com/biackgao/Soundtrack',
  license: 'MIT 开源项目 · 非商业用途',
  badge: '开源项目',
  credit: '基于 musicdl 构建，感谢上游项目及贡献者',
  copy: '复制仓库地址',
  copied: '已复制',
  failed: '复制失败'
});

/* ------------------------------------------------------------------ */
/* state + refs                                                        */
/* ------------------------------------------------------------------ */
const $ = (s) => document.querySelector(s);
const windowHost = window.chrome?.webview;
if (windowHost) {
  const root = document.documentElement;
  const controls = $('#windowActions');
  const maximize = controls.querySelector('[data-window-action="maximize"]');
  root.classList.add('desktop-window');
  for (const button of controls.querySelectorAll('button[data-window-action]')) {
    button.addEventListener('click', () => windowHost.postMessage(button.dataset.windowAction));
  }
  windowHost.addEventListener('message', ({ data }) => {
    if (data === 'mini-mode-on' || data === 'mini-mode-off') {
      applyMiniModeUi(data === 'mini-mode-on');
      return;
    }
    if (data !== 'maximized' && data !== 'restored') return;
    const maximized = data === 'maximized';
    const label = maximized ? '还原' : '最大化';
    root.toggleAttribute('data-maximized', maximized);
    maximize.title = label;
    maximize.setAttribute('aria-label', label);
  });
}
function applyMiniModeUi(active) {
  document.body.classList.toggle('mini-mode', active);
  if (active) closeVinylStage();
  if (active) {
    setLyricsOpen(false);
    setQueueOpen(false);
    typeof closeComments === 'function' && closeComments();
    $('#dlDrawer')?.classList.remove('open');
  }
  const btn = $('#miniModeBtn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(active));
    btn.title = active ? '恢复完整窗口 (Ctrl+M)' : '迷你模式 (Ctrl+M)';
  }
  const exitBtn = $('#miniExitBtn');
  if (exitBtn) {
    exitBtn.hidden = !active;
    exitBtn.title = '恢复完整窗口 (Esc / Ctrl+M)';
  }
  const lyrBtn = $('#lyricsToggle');
  if (lyrBtn) {
    if (active) {
      lyrBtn.classList.toggle('on', Boolean(deskLyricsOpen));
      lyrBtn.title = windowHost ? '开关桌面悬浮歌词' : '迷你歌词预览';
    } else {
      lyrBtn.classList.toggle('on', $('#lyricsPanel')?.classList.contains('open'));
      lyrBtn.title = '歌词';
    }
  }
  if (active && typeof syncLyric === 'function') syncLyric(audio.currentTime, true);
}
function toggleMiniMode() {
  const next = !document.body.classList.contains('mini-mode');
  if (windowHost) {
    windowHost.postMessage(next ? 'mini-mode-enter' : 'mini-mode-exit');
  } else {
    applyMiniModeUi(next);
  }
}
$('#miniModeBtn')?.addEventListener('click', toggleMiniMode);
$('#miniExitBtn')?.addEventListener('click', () => {
  if (windowHost) windowHost.postMessage('mini-mode-exit');
  else applyMiniModeUi(false);
});
$('#npCover')?.addEventListener('dblclick', () => {
  if (document.body.classList.contains('mini-mode')) toggleMiniMode();
});
document.addEventListener('keydown', event => {
  const tag = event.target?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable;
  if (event.key === 'Escape' && document.body.classList.contains('mini-mode') && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    toggleMiniMode();
    return;
  }
  if (!typing && event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'm') {
    event.preventDefault();
    toggleMiniMode();
  }
});
const SOUNDTRACK_UI_VERSION = '1.8.0';

async function copyProjectRepo() {
  try {
    await navigator.clipboard.writeText(SOUNDTRACK_PROJECT_META.repoUrl);
    return true;
  } catch {
    const field = document.createElement('textarea');
    const previous = document.activeElement;
    field.value = SOUNDTRACK_PROJECT_META.repoUrl;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(field);
    try {
      field.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      field.remove();
      previous?.focus?.({ preventScroll: true });
    }
  }
}

function initProjectCards() {
  const meta = SOUNDTRACK_PROJECT_META;
  for (const [selector, value] of [
    ['#topbarProjectRepo', meta.repoLabel],
    ['#sidebarProjectAuthor', meta.author],
    ['#sidebarProjectRepo', meta.repoLabel],
    ['#homeProjectName', meta.name],
    ['#homeProjectLicense', meta.license],
    ['#homeProjectAuthor', meta.author],
    ['#homeProjectRepo', meta.repoUrl],
    ['#homeProjectCredit', meta.credit],
    ['#projectAuthor', meta.author],
    ['#projectRepo', meta.repoUrl]
  ]) {
    const node = $(selector);
    if (node) node.textContent = value;
  }

  function bindCopy(button, label, initial) {
    if (!button || !label) return;
    label.textContent = initial;
    button.title = meta.copy + ' · ' + meta.repoUrl;
    let timer;
    button.onclick = async () => {
      const copied = await copyProjectRepo();
      clearTimeout(timer);
      label.textContent = copied ? meta.copied : meta.failed;
      timer = setTimeout(() => { label.textContent = initial; }, 1800);
    };
  }
  bindCopy($('#topbarProjectBtn'), $('#topbarProjectBadge'), meta.badge);
  bindCopy($('#sidebarProjectCard'), $('#sidebarProjectBadge'), meta.badge);
  const copyButton = $('#copyProjectRepoBtn');
  bindCopy(copyButton, copyButton, meta.copy);
}
initProjectCards();

function validFfmpegVersion(value) {
  return typeof value === 'string' && value.length <= 48 && /^\d+(?:\.\d+){0,5}$/.test(value);
}

function renderFfmpeg(target, components, pending = false) {
  if (!target) return;
  const version = components?.ffmpeg_version;
  const ready = components?.ffmpeg_available === true && validFfmpegVersion(version);
  target.dataset.ffmpegReady = String(ready);
  target.textContent = ready ? '已就绪（' + version + '）' :
    components?.ffmpeg_available === false ? '未检测到（公开 HLS 音源暂不可用）' :
    pending ? '读取中…' : '未知';
}

function renderNode(target, components, pending = false) {
  if (!target) return;
  for (const key of ['m3u8dl','mp4decrypt','amdecrypt']) {
    const field = document.getElementById(target.id + '-' + key);
    const found = components?.[key + '_available'];
    if (field) field.textContent = pending ? '读取中…' : found === true ? '已检测到' : found === false ? '未检测到' : '未知';
  }
  const version = components?.node_version;
  const origin = components?.node_bundled ? '内置' : '系统';
  target.textContent = validFfmpegVersion(version)
    ? (components.node_available ? '已就绪' : '需要 20 或更高版本') + '（' + origin + ' ' + version + '）'
    : components?.node_available === false ? '未检测到可用的 Node.js' : pending ? '读取中…' : '未知';
}

function initVersionInfo() {
  const panel = $('#versionInfoPanel');
  const button = $('#versionInfoBtn');
  if (!panel || !button) return;
  let shellVersion = '';
  let core = null;
  let pending = false;

  function renderVersions() {
    const coreVersion = typeof core?.core_version === 'string' ? core.core_version : '';
    $('#shellVersion').textContent = windowHost ? shellVersion || '未知' : '浏览器模式';
    $('#coreVersion').textContent = coreVersion || '未知';
    $('#dataModeStatus').textContent = core?.data_mode === 'portable' ? '单盘便携（软件目录 data）'
      : core?.data_mode === 'standard' ? '系统标准目录' : '未知';
    $('#uiVersion').textContent = SOUNDTRACK_UI_VERSION;
    renderFfmpeg($('#ffmpegStatus'), core, pending);
    renderNode($('#nodeStatus'), core, pending);
    renderNode($('#diagnosticsNode'), core, pending);
    renderFfmpeg($('#diagnosticsFfmpeg'), core, pending);
    let status = pending ? '读取中…' : '未知';
    if (coreVersion && typeof core.expected_ui_version === 'string' && core.expected_ui_version) {
      if (core.expected_ui_version !== SOUNDTRACK_UI_VERSION || coreVersion !== SOUNDTRACK_UI_VERSION) {
        status = '混装提醒';
      } else if (!windowHost) {
        status = '已匹配';
      } else if (shellVersion && Array.isArray(core.expected_shell_versions)) {
        status = core.expected_shell_versions.includes(shellVersion) ? '已匹配' : '混装提醒';
      }
    }
    $('#versionStatus').textContent = status;
  }

  if (windowHost) {
    windowHost.addEventListener('message', ({ data }) => {
      if (data?.kind !== 'host-info') return;
      shellVersion = typeof data.shellVersion === 'string' ? data.shellVersion.trim() : '';
      if (panel.open || $('#diagnosticsPanel')?.open) renderVersions();
    });
  }
  async function refresh() {
    if (pending) return;
    pending = true;
    core = null;
    renderVersions();
    try { windowHost?.postMessage('app-version-query'); } catch { /* Host unavailable. */ }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch('/api/version', { cache: 'no-store', signal: controller.signal });
      if (response.ok) core = await response.json();
    } catch {
      core = null;
    } finally {
      clearTimeout(timeout);
      pending = false;
      renderVersions();
    }
  }
  button.addEventListener('click', () => {
    panel.showModal();
    refresh();
  });
  return {
    refresh,
    snapshot(components) {
      if (components && !core) core = components;
      renderVersions();
      return {
        shell_version: windowHost ? shellVersion : '',
        core_version: core?.core_version,
        ui_version: SOUNDTRACK_UI_VERSION,
        version_status: $('#versionStatus').textContent,
        python_version: core?.python_version ?? components?.python_version,
        musicdl_version: core?.musicdl_version ?? components?.musicdl_version,
        m3u8dl_available: (components ?? core)?.m3u8dl_available ?? null,
        mp4decrypt_available: (components ?? core)?.mp4decrypt_available ?? null,
        amdecrypt_available: (components ?? core)?.amdecrypt_available ?? null,
        node_available: (components ?? core)?.node_available ?? null,
        node_bundled: (components ?? core)?.node_bundled ?? null,
        node_version: (components ?? core)?.node_version ?? null,
        ffmpeg_available: components?.ffmpeg_available ?? core?.ffmpeg_available ?? null,
        ffmpeg_version: (components ?? core)?.ffmpeg_version ?? null
      };
    }
  };
}
const versionInfo = initVersionInfo();

let audio = $('#audio');
// One active track, one fading out and one warm successor.
const playbackElements = [audio, ...Array.from({ length: 2 }, () => {
  const media = audio.cloneNode();
  media.removeAttribute('id');
  media.preload = 'auto';
  audio.after(media);
  return media;
})];
const tracks = new Map();          // token -> payload
let searchQueue = [];              // playable results for the current search
let currentToken = null;
let currentTrack = null;
let historyToken = null;
let searchES = null;
let sources = [];
let enabledPlatforms = new Set();

/* ------------------------------------------------------------------ */
/* sources / chips                                                     */
/* ------------------------------------------------------------------ */
let sourceRequest = 0;
async function loadSources(refresh = false) {
  const sequence = ++sourceRequest;
  const response = await fetch(secretOpen ? '/api/sources?lx=1' : '/api/sources', { cache: 'no-store' });
  if (!response.ok) throw new Error('音源加载失败');
  const next = await response.json();
  if (sequence !== sourceRequest) return;
  renderSources(next, refresh);
}

function renderSources(next, refresh) {
  const current = activeSources();
  sources = next.filter(src => src.available !== false).sort((a,b) => Number(!!b.hidden_lx)-Number(!!a.hidden_lx));
  $('#chips').replaceChildren();
  $('#sourceGroups').replaceChildren();
  const groups = new Map();
  const selected = new Set(sources.filter(src => src.default).map(src => src.id));
  try {
    const saved = refresh && current.length ? current : JSON.parse(localStorage.getItem('soundtrack.sources'));
    const valid = Array.isArray(saved) && sources.filter(src => saved.includes(src.id));
    if (valid.length) {
      selected.clear();
      valid.forEach(src => selected.add(src.id));
    }
  } catch { /* Use defaults when storage is unavailable. */ }
  sources.forEach(src => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.id = src.id;
    chip.title = src.note || src.label;
    const dot = document.createElement('span');
    dot.className = 'dot';
    chip.append(dot, src.label);
    const setSelected = (enabled) => {
      chip.classList.toggle('on', enabled);
      chip.setAttribute('aria-pressed', String(enabled));
    };
    setSelected(selected.has(src.id));
    chip.onclick = () => {
      const enabled = !chip.classList.contains('on');
      if (!enabled && activeSources().length === 1) return;
      setSelected(enabled);
      try { localStorage.setItem('soundtrack.sources', JSON.stringify(activeSources())); } catch { /* Optional. */ }
      updateSourceCount();
      refreshSourceSettings();
    };
    if (src.featured) {
      $('#chips').appendChild(chip);
      return;
    }
    if (!groups.has(src.category)) {
      const group = document.createElement('section');
      group.className = 'source-group';
      const heading = document.createElement('h2');
      heading.textContent = src.category;
      const chips = document.createElement('div');
      chips.className = 'chips';
      group.append(heading, chips);
      $('#sourceGroups').appendChild(group);
      groups.set(src.category, chips);
    }
    groups.get(src.category).appendChild(chip);
  });
  updateSourceCount();
  refreshSourceSettings();
  $('#resetPriority').onclick = () => {
    sourcePriority = [];
    saveSourceList(priorityKey, sourcePriority);
    refreshSourceSettings();
  };
  $('#clearPreferences').onclick = () => {
    sourcePreferences = [];
    saveSourceList(preferenceKey, []);
    if (playbackAttempt) playbackAttempt.manual = null;
    refreshSourceSettings();
    toast('已清除全部单曲偏好');
  };
  if (refresh) localStorage.setItem('soundtrack.sources', JSON.stringify(activeSources()));
  $('#sourceFilter').oninput = () => {
    const query = $('#sourceFilter').value.trim().toLowerCase();
    let matches = 0;
    for (const [category, chips] of groups) {
      let visible = 0;
      for (const chip of chips.children) {
        const text = `${chip.textContent} ${chip.dataset.id} ${category}`.toLowerCase();
        const show = text.includes(query);
        chip.style.display = show ? '' : 'none';
        if (show) visible++;
      }
      chips.parentElement.hidden = !visible;
      matches += visible;
    }
    $('#sourceEmpty').hidden = matches > 0;
  };
  $('#sourceFilter').oninput();
}
function updateSourceCount() {
  const active = $('#sourceGroups').querySelectorAll('.chip.on').length;
  $('#sourceCount').textContent = active ? `· 已选 ${active}` : '';
}
function activeSources() {
  return [...document.querySelectorAll('.chip.on')].filter(c => !c.disabled).map(c => c.dataset.id);
}

function initDiagnostics() {
  const panel = $('#diagnosticsPanel');
  if (!panel || !$('#diagnosticsBtn')) return;
  const start = $('#startDiagnostics');
  const stop = $('#stopDiagnostics');
  const checkAll = $('#diagnosticsCheckAll');
  const batchSize = 8;
  let activeController = null;
  const notice = $('#diagnosticNotice');
  const preview = $('#diagnosticPreview');
  const output = $('#diagnosticText');
  const charts = [
    { id: 'western', label: 'QQ 音乐欧美榜' },
    { id: 'chinese', label: '腾讯音乐由你榜日榜' },
    { id: 'global', label: 'Billboard Global 200' }
  ];
  const statuses = new Map(Object.entries({
    available: '可用', timeout: '超时', upstream_error: '上游错误', offline: '离线', unchecked: '未检测'
  }));
  const errors = ['', 'timeout', 'network_offline', 'http_status', 'rate_limited', 'waf_blocked', 'parse_error', 'unknown'];
  const sensitive = /https?:|[a-z]:[\\/]|[\\/](?:users|home)[\\/]|cookie|authorization|bearer|traceback|password|token|api[_-]?key/i;
  const selected = () => {
    const ids = new Set(activeSources());
    return sources.filter(src => src.available && (checkAll.checked || ids.has(src.id)) &&
      /^[A-Za-z0-9_]{1,48}MusicClient$/.test(src.id));
  };
  let report = null;
  let exactPreview = '';

  function rows(items, results, kind) {
    return items.map(({ id }) => {
      const row = Array.isArray(results) && results.find(item => item?.id === id);
      const status = statuses.has(row?.status) ? row.status : 'unchecked';
      const date = row?.checked_at;
      const validDate = typeof date === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(date) && Number.isFinite(Date.parse(date));
      return {
        id, kind, status,
        checked_at: validDate ? new Date(date).toISOString() : null,
        duration_ms: Number.isSafeInteger(row?.duration_ms) && row.duration_ms >= 0 ? row.duration_ms : null,
        error_category: errors.includes(row?.error_category) ? row.error_category : ''
      };
    });
  }

  function renderList(target, items, checks) {
    target.replaceChildren(...checks.map((row, i) => {
      const li = document.createElement('li');
      const badge = document.createElement('span');
      const wafBlocked = row.status === 'upstream_error' && row.error_category === 'waf_blocked';
      badge.dataset.status = wafBlocked ? 'waf_blocked' : row.status;
      badge.textContent = wafBlocked ? '首页受限' : statuses.get(row.status);
      const detail = document.createElement('small');
      const time = row.checked_at ? new Date(row.checked_at).toLocaleString() : '—';
      detail.textContent = row.status === 'unchecked' ? '检测时间 — · 耗时 —' :
        (wafBlocked ? '首页受防护拦截，以实际搜索为准 · ' : '') +
        '检测时间 ' + time + ' · 耗时 ' + (row.duration_ms ?? '—') + ' ms';
      li.append(items[i].label, badge, detail);
      return li;
    }));
    if (!items.length) target.textContent = '暂无已选音源';
  }

  function render(items = selected()) {
    renderList($('#diagnosticSources'), items, rows(items, report?.sources, 'source'));
    renderList($('#diagnosticCharts'), charts, rows(charts, report?.charts, 'chart'));
  }

  function cancel() {
    exactPreview = output.textContent = '';
    preview.hidden = true;
  }
  function setRunning(controller) {
    activeController = controller;
    stop.hidden = !controller;
    start.disabled = checkAll.disabled = $('#previewDiagnostics').disabled =
      $('#exportDiagnostics').disabled = !!controller;
  }
  function stopRun() {
    if (!activeController) return;
    activeController.abort();
    setRunning(null);
    notice.textContent = `已停止自检，已完成 ${report.sources.length} / ${report.items.length} 个音源。`;
  }
  stop.onclick = stopRun;
  panel.addEventListener('close', () => {
    stopRun();
    cancel();
  });
  checkAll.onchange = () => {
    cancel();
    notice.textContent = report ? '已切换检测范围，预览和导出仍保留上次自检结果。' : '';
    render();
  };
  $('#cancelDiagnostics').onclick = () => {
    cancel();
    notice.textContent = '已取消导出。';
  };
  $('#diagnosticsBtn').onclick = () => {
    notice.textContent = start.disabled ? '自检中…' : '';
    render();
    panel.showModal();
    versionInfo?.refresh();
  };
  start.onclick = async () => {
    if (start.disabled) return;
    cancel();
    const items = selected();
    report = { items, sources: [], charts: [] };
    const controller = new AbortController();
    setRunning(controller);
    function progress() {
      render(items);
      notice.textContent = `正在自检：已完成 ${report.sources.length} / ${items.length} 个音源…`;
    }
    progress();
    try {
      // The first request also checks the charts when no sources are selected.
      for (let offset = 0; offset === 0 || offset < items.length; offset += batchSize) {
        const batch = items.slice(offset, offset + batchSize);
        const timer = setTimeout(() => controller.abort(), 45000);
        try {
          const response = await fetch('/api/diagnostics/check', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sources: batch.map(src => src.id),
              charts: offset === 0 ? charts.map(chart => chart.id) : []
            }),
            signal: controller.signal, cache: 'no-store'
          });
          if (!response.ok) throw new Error();
          const result = await response.json();
          if (controller.signal.aborted) throw new Error();
          report.sources.push(...result.sources);
          if (offset === 0) {
            report.charts = result.charts;
            report.components = result.components;
            renderFfmpeg($('#diagnosticsFfmpeg'), report.components);
            renderNode($('#diagnosticsNode'), report.components);
          }
          progress();
        } finally {
          clearTimeout(timer);
        }
      }
      notice.textContent = `自检完成（共检测 ${report.sources.length} 个音源、${charts.length} 个榜单）`;
    } catch {
      if (activeController === controller) {
        notice.textContent = `自检未完成，已保留 ${report.sources.length} / ${items.length} 个音源的结果。请稍后重试。`;
      }
    } finally {
      if (activeController === controller) setRunning(null);
    }
  };

  function blockExport() {
    cancel();
    notice.textContent = '检测到敏感内容或预览已改变，已阻止导出。';
  }
  function showPreview() {
    const components = versionInfo?.snapshot(report?.components) ?? { ui_version: SOUNDTRACK_UI_VERSION };
    for (const [key, value] of Object.entries(components)) {
      if (typeof value === 'string' && sensitive.test(value)) return blockExport();
      const valid = ['ffmpeg_available','node_available','node_bundled','m3u8dl_available','mp4decrypt_available','amdecrypt_available'].includes(key) ? typeof value === 'boolean' :
        key === 'ffmpeg_version' ? validFfmpegVersion(value) :
        key === 'version_status' ? ['已匹配', '混装提醒', '未知', '读取中…'].includes(value) :
        typeof value === 'string' && value.length <= 48 && /^\d+(?:\.\d+){0,5}(?:(?:a|b|rc|\.post|\.dev)\d+)?$/.test(value);
      if (!valid) components[key] = null;
    }
    for (const list of [report?.sources, report?.charts]) {
      if (Array.isArray(list) && list.some(item =>
        ['id', 'status', 'checked_at', 'duration_ms', 'error_category'].some(key =>
          typeof item?.[key] === 'string' && sensitive.test(item[key])))) return blockExport();
    }
    const checks = report ? [
      ...rows(charts, report.charts, 'chart'),
      ...rows(report.items, report.sources, 'source')
    ].slice(0, 80) : [];
    const json = JSON.stringify({ schema_version: 1, exported_at: new Date().toISOString(), components, checks }, null, 2);
    if (sensitive.test(json)) return blockExport();
    notice.textContent = '请核对下方完整内容，确认后才会生成本地 JSON 文件。';
    output.textContent = exactPreview = json;
    preview.hidden = false;
    output.scrollTop = 0;
    output.focus();
  }
  $('#previewDiagnostics').onclick = $('#exportDiagnostics').onclick = showPreview;
  $('#confirmDiagnostics').onclick = () => {
    if (!panel.open || preview.hidden || !exactPreview) return;
    if (output.textContent !== exactPreview || sensitive.test(exactPreview)) return blockExport();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([exactPreview], { type: 'application/json' }));
    link.download = 'soundtrack-diagnostics.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    cancel();
    notice.textContent = '已请求下载诊断文件。';
  };
}
initDiagnostics();

function initAccount(provider) {
  const hifini = provider === 'hifini';
  const field = suffix => $('#' + provider + suffix);
  const panel = $('#quarkAccountPanel');
  const badge = $(hifini ? '#hifiniBadge' : '#quarkBadge');
  const endpoint = hifini ? '/api/account/hifini' : '/api/account/quark';
  let waiting = false;
  if (!panel) return;
  const input = field('CookieInput');
  const message = field('Message');
  const login = field('WebLoginBtn');
  if (windowHost) {
    login.hidden = false;
    login.onclick = () => {
      if (hifini) {
        waiting = true;
        message.textContent = '请在内置窗口完成登录。';
        try { windowHost.postMessage('hifini-login-open'); }
        catch { waiting = false; message.textContent = '无法打开登录窗口，请手动绑定。'; }
        return;
      }
      windowHost.postMessage('quark-login-open');
      field('Manual').open = true;
      message.textContent = '网页登录后请在下方粘贴 Cookie 完成绑定。';
    };
  }
  if (windowHost && hifini) {
    windowHost.addEventListener('message', ({ data }) => {
      if (!waiting || !panel.open) return;
      if (data?.kind === 'hifini-login-cookie' && typeof data.cookie === 'string' && data.cookie.trim()) {
        waiting = false;
        account('save', data.cookie);
      } else if (data?.kind === 'hifini-login-cancelled') {
        waiting = false;
        message.textContent = '已取消登录。';
      } else if (data?.kind === 'hifini-login-error' || data?.kind === 'hifini-login-cookie') {
        waiting = false;
        message.textContent = '登录失败，请重试或手动绑定。';
      }
    });
  }
  const labels = {
    blocked: '站点暂时限制访问，请稍后重试。',
    valid: '账号连通正常', invalid: '凭据已失效，请重新绑定', unbound: '尚未绑定账号',
    timeout: '连接超时，请稍后重试', offline: '无法连接站点，请检查网络',
    upstream_error: '暂时无法确认账号状态，请稍后重试'
  };
  let busy = false;
  let bound = false;
  async function account(action, supplied) {
    if (busy) return;
    waiting = false;
    login.disabled = busy = true;
    message.textContent = action === 'test' ? '正在测试连通性…' : '';
    input.disabled = field('Save').disabled = field('Test').disabled = field('Unbind').disabled = true;
    const options = { cache: 'no-store', redirect: 'error' };
    if (action !== 'read') options.method = 'POST';
    if (action === 'save') {
      options.headers = { 'Content-Type': 'application/json' };
      const cookie = (supplied ?? input.value).replace(/; *[\r\n][ \r\n]*/g, '; ')
        .replace(/[\r\n]/g, '').replace(/^ *cookie: */i, '');
      options.body = JSON.stringify({ cookie });
    }
    input.value = '';
    try {
      const suffix = action === 'test' || action === 'unbind' ? '/' + action : '';
      const response = await fetch(endpoint + suffix, options);
      if (!response.ok) {
        message.textContent = response.status === 400 ? '请填写有效的 Cookie，最多 16384 个字符。' : '操作失败，请重试。';
        return;
      }
      const data = await response.json();
      if (action === 'test') {
        message.textContent = labels[data.status] || labels.upstream_error;
        return;
      }
      bound = data.bound;
      badge.hidden = !bound;
      field('Status').textContent = bound ? '已绑定 · 更新于 ' + new Date(data.updated_at).toLocaleString() : '未绑定';
      if (action !== 'read') {
        if (!bound) {
          const locked = new Set(hifini ? data.hifini_sources : data.quark_sources);
          renderSources(sources.filter(src => !locked.has(src.id)), true);
        }
        try {
          await loadSources(true);
        } catch {
          message.textContent = '账号状态已更新，音源刷新失败，请刷新页面。';
          return;
        }
        if (hifini) {
          message.textContent = bound ? '已保存绑定，可在音源列表中选择 HiFiNi。' : '已清除本机 HiFiNi 凭据。';
          return;
        }
        panel.close();
        const count = data.quark_sources.length;
        toast(bound ? '已保存夸克绑定，' + count + ' 个音源已解锁' : '已清除本机凭据，' + count + ' 个夸克音源已锁定');
      }
    } catch {
      message.textContent = '无法连接本机服务，请重试。';
      if (action === 'read') field('Status').textContent = '绑定状态未知';
    } finally {
      delete options.body;
      login.disabled = busy = input.disabled = field('Save').disabled = false;
      field('Test').disabled = field('Unbind').disabled = !bound;
    }
  }
  $('#quarkAccountBtn').addEventListener('click', () => account('read'));
  panel.addEventListener('close', () => {
    waiting = false;
    input.value = '';
    field('Manual').open = false;
  });
  field('Save').onclick = () => account('save');
  field('Test').onclick = () => account('test');
  field('Unbind').onclick = () => account('unbind');
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) account('save');
  };
  account('read');
}
$('#quarkAccountBtn').onclick = () => $('#quarkAccountPanel').showModal();
$('#quarkClose').onclick = () => $('#quarkAccountPanel').close();
initAccount('quark');
initAccount('hifini');

function refreshSourceSettings() {
  const list = $('#sourcePriority');
  const available = new Set(sources.filter(src => src.available !== false).map(src => src.id));
  enabledPlatforms = new Set(activeSources().filter(id => available.has(id) && !/^youtube$/i.test(id)));
  if(activePane==='daily' && displayedDaily) {
    for(const item of dailyRows.values()) item.checked=false;
    startDailyScout();
  }
  const ids = rankPlatforms(enabledPlatforms, sourcePriority, id => id);
  list.replaceChildren(...ids.map((id, index) => {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = recordingSourceName({ source_id: id });
    row.append(label);
    for (const delta of [-1, 1]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = delta < 0 ? '上移' : '下移';
      button.setAttribute('aria-label', button.textContent + label.textContent);
      const target = index + delta;
      button.disabled = !ids[target];
      button.onclick = () => {
        [ids[index], ids[target]] = [ids[target], ids[index]];
        sourcePriority = ids;
        saveSourceList(priorityKey, ids);
        refreshSourceSettings();
        const buttons = list.children[target].querySelectorAll('button');
        const same = buttons[delta < 0 ? 0 : 1];
        (same.disabled ? list.children[target].querySelector('button:enabled') : same)?.focus();
      };
      row.append(button);
    }
    return row;
  }));
  for (const groups of searchRecordings.values()) groups.forEach(updateRecordingRow);
  rebuildUpcoming(true);
}

/* ------------------------------------------------------------------ */
/* search (real-time SSE stream)                                       */
/* ------------------------------------------------------------------ */
$('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });

const searchCovers = new Set();
const searchCoverUrls = new Set();
let activeSearchCover = null;
const searchCoverObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) searchCovers.add(entry.target);
    else searchCovers.delete(entry.target);
  }
  loadSearchCover();
}, { root: $('#searchView'), rootMargin: '80px' });

function loadSearchCover() {
  if (activeSearchCover || !searchCovers.size) return;
  const cover = searchCovers.values().next().value;
  searchCovers.delete(cover);
  searchCoverObserver.unobserve(cover);
  const task = new AbortController();
  activeSearchCover = task;
  const timeout = setTimeout(() => task.abort(), 4500);
  fetch(cover.dataset.cover, { signal: task.signal, priority: 'low' })
    .then(response => response.ok ? response.blob() : null)
    .then(blob => {
      if (!blob || task.signal.aborted || !cover.isConnected) return;
      const url = URL.createObjectURL(blob);
      searchCoverUrls.add(url);
      const img = cover.querySelector('img');
      img.onload = () => {
        if (task.signal.aborted || !cover.isConnected) return;
        img.hidden = false;
        cover.querySelector('.ph').hidden = true;
      };
      img.src = url;
    })
    .catch(() => {})
    .finally(() => {
      clearTimeout(timeout);
      if (activeSearchCover !== task) return;
      activeSearchCover = null;
      loadSearchCover();
    });
}

let searchResultGroups = [];
let searchSelectMode = false;
const selectedSearchTokens = new Set();
const originalFirstKey = 'soundtrack.search.originalFirst';
let searchOriginalFirst = true;
try { searchOriginalFirst = localStorage.getItem(originalFirstKey) !== 'false'; } catch {}
const pinnedSearchKey = 'soundtrack.search.pinned.v1';
let pinnedSearchKeys = [];
try {
  const savedPins = JSON.parse(localStorage.getItem(pinnedSearchKey) || '[]');
  if (Array.isArray(savedPins)) pinnedSearchKeys = [...new Set(savedPins.filter(v => typeof v === 'string' && v))].slice(0, 200);
} catch {}
let lastSearchTerm = '';

function savePinnedSearchKeys() {
  try { localStorage.setItem(pinnedSearchKey, JSON.stringify(pinnedSearchKeys.slice(0, 200))); } catch {}
}

function searchPinKey(group) {
  const entry = group?.entry;
  if (!entry) return '';
  return (typeof matchKey === 'function' && matchKey(entry)) || libraryKey(entry) || '';
}

function searchPinRank(group) {
  const key = searchPinKey(group);
  if (!key) return Infinity;
  const idx = pinnedSearchKeys.indexOf(key);
  return idx < 0 ? Infinity : idx;
}

function syncPinRowState(group) {
  if (!group?.row) return;
  const pinned = Number.isFinite(searchPinRank(group));
  group.row.classList.toggle('pinned', pinned);
  const badge = group.row.querySelector('.pin-badge');
  if (badge) badge.hidden = !pinned;
  const btn = group.row.querySelector('.a-pin');
  if (btn) {
    btn.setAttribute('aria-pressed', String(pinned));
    btn.title = btn.ariaLabel = pinned ? '取消置顶' : '置顶到最前';
  }
}

function toggleSearchPin(group) {
  const key = searchPinKey(group);
  if (!key) return;
  const idx = pinnedSearchKeys.indexOf(key);
  const pinning = idx < 0;
  if (pinning) pinnedSearchKeys = [key, ...pinnedSearchKeys].slice(0, 200);
  else pinnedSearchKeys.splice(idx, 1);
  savePinnedSearchKeys();
  for (const item of searchResultGroups) syncPinRowState(item);
  sortSearchResults();
  toast(pinning ? `已将《${group.entry.song_name}》置顶到搜索最前` : `已取消《${group.entry.song_name}》置顶`);
}

function syncSearchOriginalToggle() {
  const btn = $('#searchOriginalToggle');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(searchOriginalFirst));
  btn.textContent = searchOriginalFirst ? '原唱置顶 · 已开' : '原唱置顶';
}

function sortSearchResults(changed = null) {
  if (!searchResultGroups.length) return;
  const results = $('#results');
  if (changed) {
    for (const group of changed) {
      group.baseSearchRank = searchRecordingRank(group, lastSearchTerm);
    }
  }
  if (searchOriginalFirst) {
    const artistRelease = new Map();
    for (const group of searchResultGroups) {
      if (!group.baseSearchRank) group.baseSearchRank = searchRecordingRank(group, lastSearchTerm);
      const [negativeRelevance, version, , year] = group.baseSearchRank;
      const artistKey = searchableRecordingText(group.entry.singers);
      if (artistKey && negativeRelevance <= -2 && version !== 2) {
        artistRelease.set(artistKey, Math.min(year, artistRelease.get(artistKey) ?? Infinity));
      }
    }
    for (const group of searchResultGroups) {
      group.searchRank = searchRecordingRank(group, lastSearchTerm, artistRelease);
    }
    searchResultGroups.sort((first, second) =>
      searchPinRank(first) - searchPinRank(second) || compareSearchRank(first.searchRank, second.searchRank));
  } else {
    searchResultGroups.sort((first, second) => {
      const pinDiff = searchPinRank(first) - searchPinRank(second);
      if (pinDiff) return pinDiff;
      const firstRank = Math.min(Infinity, ...first.sources.map(track => track.source_rank ?? Infinity));
      const secondRank = Math.min(Infinity, ...second.sources.map(track => track.source_rank ?? Infinity));
      return firstRank - secondRank || first.resultIndex - second.resultIndex;
    });
  }
  let cursor = results.firstElementChild;
  for (const group of searchResultGroups) {
    syncPinRowState(group);
    if (group.row === cursor) cursor = cursor.nextElementSibling;
    else results.insertBefore(group.row, cursor);
  }
  searchQueue.splice(0, searchQueue.length, ...searchResultGroups.filter(group => group.preferred).map(group => group.entry));
}

function updateSearchBatchBar() {
  const count = selectedSearchTokens.size;
  $('#searchSelectedCount').textContent = `已选 ${count} 首`;
  $('#searchSelectAll').disabled = !searchResultGroups.length;
  $('#searchSelectAll').textContent = count && count === searchResultGroups.length ? '取消全选' : '全选当前结果';
  for (const id of ['batchFavoriteBtn', 'batchCollectBtn', 'batchPlayNextBtn', 'batchQueueAddBtn']) {
    $('#' + id).disabled = !count;
  }
}

function selectSearchResults(all) {
  selectedSearchTokens.clear();
  for (const group of searchResultGroups) {
    if (all) selectedSearchTokens.add(group.entry.token);
    group.row.querySelector('.row-select-check').checked = all;
  }
  updateSearchBatchBar();
}

function setSearchSelectMode(enabled) {
  searchSelectMode = enabled;
  $('#searchView').classList.toggle('select-mode', enabled);
  $('#searchSelectToggle').setAttribute('aria-pressed', String(enabled));
  $('#searchBatchActions').hidden = !enabled;
  selectSearchResults(false);
}

function selectedSearchTracks() {
  return searchResultGroups.filter(group => selectedSearchTokens.has(group.entry.token)).map(rowSource);
}

function favoriteSelectedSearchTracks() {
  const selected = selectedSearchTracks();
  const keys = new Set(libraryData.likes.map(libraryKey));
  const added = [];
  for (const track of selected) {
    const key = libraryKey(track);
    if (keys.has(key)) continue;
    keys.add(key);
    added.push(describeTrack(track));
  }
  const saved = !added.length || saveTrackList('likes', [...added, ...libraryData.likes]);
  document.querySelectorAll('[data-favorite-key]').forEach(button => {
    setFavoriteState(button, keys.has(button.dataset.favoriteKey));
  });
  if (saved) toast(`我的喜欢新增 ${added.length} 首，跳过 ${selected.length - added.length} 首`);
}

function queueSelectedSearchTracks(playNext) {
  const selected = selectedSearchTracks();
  if (playNext) selected.reverse();
  let added = 0;
  let moved = 0;
  for (const track of selected) {
    if (track.playable === false || !sourceAvailable(track)) continue;
    const result = addToPlaybackQueue(track, playNext, true);
    if (result === 'moved') moved++;
    else if (result !== false) added++;
  }
  toast(`${playNext ? '下一首播放' : '队列末尾'}：新增 ${added} 首，移动 ${moved} 首，跳过 ${selected.length - added - moved} 首`);
}

$('#searchSelectToggle').onclick = () => setSearchSelectMode(!searchSelectMode);
syncSearchOriginalToggle();
if ($('#searchOriginalToggle')) {
  $('#searchOriginalToggle').onclick = () => {
    searchOriginalFirst = !searchOriginalFirst;
    try { localStorage.setItem(originalFirstKey, String(searchOriginalFirst)); } catch {}
    syncSearchOriginalToggle();
    sortSearchResults();
    toast(searchOriginalFirst ? '已开启原唱置顶（多原唱小体积优先）' : '已关闭原唱置顶（按默认搜索顺序）');
  };
}
$('#searchSelectExit').onclick = () => setSearchSelectMode(false);
$('#searchSelectAll').onclick = () => selectSearchResults(selectedSearchTokens.size !== searchResultGroups.length);
$('#batchFavoriteBtn').onclick = favoriteSelectedSearchTracks;
$('#batchCollectBtn').onclick = () => openPlaylistPicker(selectedSearchTracks());
$('#batchPlayNextBtn').onclick = () => queueSelectedSearchTracks(true);
$('#batchQueueAddBtn').onclick = () => queueSelectedSearchTracks(false);

function closeSearch(preserve = false) {
  if (preserve) return preserveSearchView();
  searchScrollTop = 0;
  searchResultGroups = [];
  setSearchSelectMode(false);
  if (searchES) searchES.close();
  searchES = null;
  searchCoverObserver.disconnect();
  searchCovers.clear();
  activeSearchCover?.abort();
  activeSearchCover = null;
  for (const url of searchCoverUrls) URL.revokeObjectURL(url);
  searchCoverUrls.clear();
  if (playbackAttempt?.waiting) retryPlayback(playbackAttempt);
  setStatus(false, '');
}

function runSearch() {
  const q = $('#searchInput').value.trim();
  if (!q) { showPane('home'); return; }
  closeSearch(false);
  $('#navSearchResults').hidden = false;
  $('#searchNavQuery').hidden = false;
  $('#searchNavQuery').textContent = $('#searchNavQuery').title = q;
  showPane('search');
  $('#searchView').scrollTop = 0;

  tracks.clear(); searchQueue = [];
  searchRecordings.clear();
  isrcGroups.clear();
  searchGeneration = Symbol();
  syncDesktopPlayback();
  $('#results').innerHTML = '';
  $('#placeholder').hidden = true;
  $('#resultsHead').hidden = false;

  const srcs = activeSources();
  $('#sourceMenu').open = false;
  const incomplete = new Set();
  const resultGroups = searchResultGroups;
  let sourceCount = 0;
  const searchTerm = searchableRecordingText(q).replace(/原唱$/u, '') || searchableRecordingText(q);
  lastSearchTerm = searchTerm;
  const results = $('#results');
  const pendingResults = [];
  let scheduled = false;
  let complete = false;
  let interrupted = false;
  setStatus(true, '搜索中…');

  const es = stagedSearch(q,srcs);
  searchES = es;

  const publishResults = () => {
    scheduled = false;
    if (searchES !== es) return;
    const changed = new Set();
    const newlyPlayable = [];
    const batch = pendingResults.splice(0, 24);
    for (const track of batch) {
      tracks.set(track.token, track);
      const group = addRecordingSource(track);
      sourceCount++;
      if (track.playable !== false && !group.preferred) {
        group.preferred = track;
        newlyPlayable.push(group.entry);
      }
      if (!group.row) {
        group.row = addRow(group);
        group.resultIndex = resultGroups.length;
        resultGroups.push(group);
      }
      changed.add(group);
    }
    if (changed.size) {
      for (const group of changed) {
        updateRecordingRow(group);
      }
      sortSearchResults(changed);
      if (newlyPlayable.length) {
        appendQueueTracks(searchQueue, newlyPlayable);
        syncDesktopPlayback();
      }
      reuseQueueResults(batch.filter(track => sourceAvailable(track)));
      if (playbackAttempt?.waiting && changed.has(playbackAttempt.group)) retryPlayback(playbackAttempt);
    }
    const count = resultGroups.length;
    updateSearchBatchBar();
    const folded = sourceCount > count ? `（已折叠 ${sourceCount - count} 条音源）` : '';
    if (pendingResults.length) scheduleResults();
    if (!complete || pendingResults.length) {
      if (count) setStatus(true, `已找到 ${count} 首${folded}…`);
      return;
    }
    searchES = null;
    if (playbackAttempt?.waiting) retryPlayback(playbackAttempt);
    if (!count) {
      $('#resultsHead').hidden = true;
      $('#placeholder').hidden = false;
      $('#placeholder').querySelector('h2').textContent = interrupted ? '搜索连接中断' : '没有找到结果';
      $('#placeholder').querySelector('p').textContent = interrupted ? '可以重新搜索。' : '换个关键词，或在上方启用更多音乐源。';
    }
    const notes = [`共 ${count} 首${folded}`, incomplete.size ? `${incomplete.size} 个音源未完成` : '',
      interrupted ? '连接中断' : ''].filter(Boolean);
    setStatus(false, notes.join(' · '));
    reportUpcomingTracks();
  };
  const scheduleResults = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(publishResults, 0);
  };
  es.addEventListener('result', (ev) => {
    if (searchES !== es) return;
    pendingResults.push(JSON.parse(ev.data));
    scheduleResults();
  });
  es.addEventListener('source_done', (ev) => {
    const d = JSON.parse(ev.data);
    if (d.timed_out) incomplete.add(d.source);
  });
  es.addEventListener('source_error', (ev) => {
    const d = JSON.parse(ev.data);
    incomplete.add(d.source);
  });
  const finish = (failed = false) => {
    if (complete || searchES !== es) return;
    complete = true;
    interrupted = failed;
    es.close();
    scheduleResults();
  };
  es.addEventListener('done', () => finish());
  es.onerror = () => finish(true);
}

function setStatus(busy, text) {
  const el = $('#searchStatus');
  el.innerHTML = (busy ? '<span class="spin"></span>' : '') + (text || '');
}

/* ------------------------------------------------------------------ */
/* result rows                                                         */
/* ------------------------------------------------------------------ */
function updateThreadButton(row, track) {
  const button = row.querySelector('.hifini-thread');
  const url = track.source_page_url;
  const valid = typeof url === 'string' && /^https:\/\/www\.hifini\.com\.cn\/thread-[1-9][0-9]{0,17}\.htm$/.test(url);
  button.hidden = !valid;
  button.onclick = valid ? event => {
    event.stopPropagation();
    if (windowHost) windowHost.postMessage({ kind: 'open-hifini-thread', url });
    else window.open(url, '_blank', 'noopener,noreferrer');
  } : null;
  row.querySelector('.a-dl').hidden = track.source_id === 'HiFiNiMusicClient';
}

function createTrackRow(t, { play, download, rank }) {
  const li = document.createElement('li');
  li.className = 'row';
  li.innerHTML = `
    <div class="r-cover">
      <span class="ph">♪</span>
      <span class="eq"><i></i><i></i><i></i></span>
    </div>
    <div class="r-title">
      <div class="name">${esc(t.song_name)}</div>
      <div class="artist">${esc(t.singers)}</div>
      <button type="button" class="hifini-thread" hidden>原帖</button>
      <button type="button" class="recording-source-button" hidden></button>
    </div>
    <div class="r-album">${esc(t.album) || '—'}</div>
    <div class="r-dur">${esc(t.duration) || '—'}</div>
    <div class="r-size ${t.lossless ? 'lossless' : ''}">${esc(t.file_size) || '—'}</div>
    <div class="r-src"><span class="tag">${esc(t.source_label || t.source)}</span></div>
    <div class="r-act">
      <button type="button" class="a-favorite favorite-button"></button>
      <button type="button" class="a-collect collect-button"></button>
      <button type="button" class="a-play-next" title="下一首播放" aria-label="下一首播放">${ICON_QUEUE_NEXT}</button>
      <button type="button" class="a-queue-add" title="添加到播放队列" aria-label="添加到播放队列">${ICON_QUEUE_ADD}</button>
      <button type="button" class="a-play" title="播放" aria-label="播放">${ICON_PLAY}</button>
      <button type="button" class="a-dl" title="下载" aria-label="下载">${ICON_DL}</button>
    </div>`;
  updateThreadButton(li, t);
  if (Number.isInteger(rank)) {
    const badge = document.createElement('span');
    badge.className = 'daily-rank';
    badge.textContent = rank;
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', `原榜第 ${rank} 名`);
    li.querySelector('.r-cover').append(badge);
  }
  bindFavorite(li.querySelector('.a-favorite'), t);
  bindCollect(li.querySelector('.a-collect'), t);
  li.querySelector('.a-play-next').onclick = () => addToPlaybackQueue(t, true);
  li.querySelector('.a-queue-add').onclick = () => addToPlaybackQueue(t, false);
  li.querySelector('.a-play').onclick = play;
  li.querySelector('.a-dl').onclick = event => download(event.currentTarget);
  li.ondblclick = event => {
    if (!event.target.closest('button, a, input, #searchView.select-mode')) play();
  };
  return li;
}

function addRow(group) {
  const t = group.entry;
  const li = createTrackRow(t, {
    play: () => startQueue(searchQueue, searchQueue.indexOf(t)),
    download: button => startDownload(rowSource(group).token, button)
  });
  li.dataset.token = t.token;
  const pinBadge = document.createElement('span');
  pinBadge.className = 'pin-badge';
  pinBadge.textContent = '置顶';
  pinBadge.hidden = true;
  li.querySelector('.r-title .name').prepend(pinBadge);
  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'a-pin';
  pinBtn.setAttribute('aria-pressed', 'false');
  pinBtn.title = pinBtn.ariaLabel = '置顶到最前';
  pinBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 4 6 6-2 2-2-1-4 4 1 3-2 2-4-4-5 5 5-5-4-4 2-2 3 1 4-4-1-2z"/></svg>';
  pinBtn.onclick = event => {
    event.stopPropagation();
    toggleSearchPin(group);
  };
  li.querySelector('.r-act').prepend(pinBtn);
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'row-select-check';
  check.setAttribute('aria-label', `选择「${t.song_name}」`);
  li.querySelector('.r-cover').append(check);
  check.onchange = () => {
    if (check.checked) selectedSearchTokens.add(t.token);
    else selectedSearchTokens.delete(t.token);
    updateSearchBatchBar();
  };
  li.onclick = event => {
    if (!searchSelectMode || event.target.closest('button, a, input')) return;
    check.click();
  };
  if (t.cover_url) {
    const cover = li.querySelector('.r-cover');
    cover.dataset.cover = `/api/cover/${encodeURIComponent(t.token)}`;
    const img = document.createElement('img');
    img.alt = '';
    img.hidden = true;
    cover.prepend(img);
    searchCoverObserver.observe(cover);
  }
  li.querySelector('.recording-source-button').onclick = () => showRecordingSources(group);
  return li;
}

const secretKey = 'soundtrack.extra.unlocked';
let secretOpen = localStorage.getItem(secretKey) === '1';
function initSecret() {
  const mark = $('#brandMark'), panel = $('#secretPanel'), entry = $('#secretEntry');
  let taps = 0, last = -Infinity;
  entry.hidden = !secretOpen;
  entry.onclick = () => panel.showModal();
  $('#onlyLX').onclick = async () => {
    if (!sources.some(src=>src.hidden_lx)) await loadSources(true);
    const ids = sources.filter(src=>src.hidden_lx).map(src=>src.id);
    if (!ids.length) return toast('请重启声轨加载隐藏音源');
    localStorage.setItem('soundtrack.sources', JSON.stringify(ids));
    renderSources(sources,false);
    panel.close();
    $('#sourceMenu').open = true;
    $('#sourceFilter').value = '';
    $('#sourceFilter').oninput();
    toast('已切换为仅使用隐藏音源');
  };
  mark.onclick = () => {
    if (secretOpen) return entry.click();
    const now = performance.now();
    taps = now-last > 1800 ? 1 : taps+1;
    last = now;
    if (taps < 10) {
      if (taps >= 7) toast('再点 ' + (10-taps) + ' 次…');
      return;
    }
    localStorage.setItem(secretKey,'1');
    secretOpen = true;
    entry.hidden = false;
    loadSources(true).catch(()=>toast('请重新加载音源'));
    entry.click();
  };
}
initSecret();


function rowSource(group) {
  return recordingByTrack.get(currentTrack) === group ? currentTrack : preferredTrack(group.entry);
}

function updateRecordingRow(group) {
  if (group.generation !== searchGeneration) return;
  const row = group.row;
  if (!row) return;
  const track = rowSource(group);
  updateThreadButton(row, track);
  const source = row.querySelector('.r-src .tag');
  source.textContent = source.title = recordingSourceName(track);
  row.querySelector('.r-album').textContent = track.album || '—';
  row.querySelector('.r-dur').textContent = track.duration || '—';
  const size = row.querySelector('.r-size');
  size.textContent = track.file_size || '—';
  size.classList.toggle('lossless', !!track.lossless);
  const button = row.querySelector('.recording-source-button');
  const count = new Set(group.sources.map(item => item.source_id || item.source)).size;
  button.hidden = !track.preview_only && group.sources.length < 2 && !preferenceFor(group.entry);
  button.textContent = count > 1 ? `${count} 个音源 ▾` : '音源选项 ▾';
  button.setAttribute('aria-label', `选择「${group.entry.song_name}」的音源`);
  row.querySelectorAll('.a-play-next,.a-queue-add,.a-play,.a-dl').forEach(control => {
    control.disabled = !sourceAvailable(track);
    control.title = control.disabled ? '该结果没有可直接播放的音频' : (control.getAttribute('aria-label') || (control.classList.contains('a-dl') ? '下载' : '播放'));
  });
  const favorite = row.querySelector('.a-favorite');
  if (favorite.dataset.favoriteKey !== libraryKey(track)) bindFavorite(favorite, track);
  bindCollect(row.querySelector('.a-collect'), track);
}

function reuseQueueResults(batch) {
  if (!batch.length) return;
  for (const track of batch) recordTrackKnownSources(track, [recordingSourceName(track)]);
  const state = playbackQueue;
  if (!state) return;
  let rebuild = false;
  for (const song of state.songs) {
    if (song.local_id || !batch.some(track => isSameTrack(song, track))) continue;
    refreshQueueSourceCount(song);
    if (song === state.current || cachedQueueTracks.has(song)) continue;
    const item = upcomingTracks.find(entry => entry.selected === song);
    if (item && upcomingReady(item)) continue;
    const track = findQueuedTrack(song) || findQueuedTrack(song, true);
    if (!track || track.preview_only || item?.seen.has(upcomingSourceKey(track)) && item.track !== track) continue;
    state.discovered.set(song, track);
    cacheSkipped.delete(song);
    cachePriority.add(song);
    if (capacityJob?.song === song && !capacityJob.track) stopCapacityJob();
    if (song === state.pending && state.acceptPending) {
      cancelSavedLookup();
      state.acceptPending(track);
    } else if (item) {
      item.cancelLookup?.();
      item.cancelLookup = null;
      if (item.track !== track) rebuild = true;
    }
  }
  if (cachePriority.size && capacityJob?.cancelLookup && !cachePriority.has(capacityJob.song)) stopCapacityJob();
  if (rebuild) rebuildUpcoming();
  scheduleCapacityCache();
}

function refreshQueueSourceCount(song) {
  if ($('#queuePanel').inert || !playbackQueue) return;
  const index = playbackQueue.songs.indexOf(song);
  const button = $('#queueTracks').children[index]?.querySelector('.queue-source-btn');
  if (!button) return;
  const count = collectQueueTrackSources(song).length;
  button.textContent = count > 1 ? `${count} 源 ▾` : '换源';
}

function showQueueTrackSources(song, index) {
  const state = playbackQueue;
  if (!state || state.songs[index] !== song || song.local_id) return;
  const dialog = $('#recordingSources');
  const options = $('#recordingSourceOptions');
  $('#recordingSourcesTrack').textContent = `${song.song_name} · ${song.singers}`;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'playlist-option queue-source-more';
  more.textContent = '查找更多音源';
  let cancel;
  const stop = () => {
    cancel?.();
    cancel = null;
  };
  dialog.addEventListener('close', stop, { once: true });
  const choose = track => {
    stop();
    dialog.close();
    if (playbackQueue !== state || !state.songs.includes(song)) return;
    setRecordingPreference(song, platformId(track));
    state.choices.set(song, track);
    state.discovered.set(song, track);
    recordTrackKnownSources(song, [recordingSourceName(track)]);
    if (cachedQueueTracks.get(song)?.token !== track.token) cachedQueueTracks.delete(song);
    cachePaused = false;
    cacheSkipped.delete(song);
    if (!cachedQueueTracks.has(song)) cachePriority.add(song);
    if (capacityJob?.song === song || capacityJob?.cancelLookup) stopCapacityJob();
    if (state.current === song) {
      if (track !== currentTrack || playbackAttempt?.failed || playbackAttempt?.waiting) {
        playTrack(track, !audio.paused || !!playbackAttempt?.failed || !!playbackAttempt?.waiting, {
          resumeAt: audio.currentTime, queueEntry: song, manual: track
        });
      }
    } else if (state.pending === song && state.acceptPending) {
      cancelSavedLookup();
      state.acceptPending(track);
    } else if (upcomingTracks.some(item => item.selected === song)) rebuildUpcoming();
    scheduleCapacityCache();
    renderPlaybackQueue();
  };
  const render = () => {
    const selected = state.current === song ? currentTrack : findQueuedTrack(song, true);
    const available = collectQueueTrackSources(song);
    const rows = available.map(track => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'playlist-option';
      const name = document.createElement('span');
      name.textContent = recordingSourceName(track);
      const detail = document.createElement('small');
      detail.textContent = [track.ext?.toUpperCase(), track.file_size,
        track.token === selected?.token ? '当前音源' : '', preferenceFor(song)?.id === platformId(track) ? '已记忆' : ''
      ].filter(Boolean).join(' · ');
      button.append(name, detail);
      button.onclick = () => choose(track);
      return button;
    });
    options.replaceChildren(...rows, more);
  };
  more.onclick = () => {
    const excluded = new Set(collectQueueTrackSources(song).map(upcomingSourceKey));
    more.disabled = true;
    more.textContent = '正在查找…';
    const done = () => {
      stop();
      more.disabled = false;
      more.textContent = '查找更多音源';
    };
    const append = track => {
      if (!dialog.open || playbackQueue !== state) return stop();
      tracks.set(track.token, track);
      recordTrackKnownSources(song, [recordingSourceName(track)]);
      refreshQueueSourceCount(song);
      render();
    };
    cancel = lookupQueuedTrack(song, append, done, append, excluded, true);
  };
  render();
  dialog.showModal();
}

function showRecordingSources(group) {
  const dialog = $('#recordingSources');
  $('#recordingSourcesTrack').textContent = `${group.entry.song_name} · ${group.entry.singers}`;
  const choose = track => {
      dialog.close();
      group.manual = track;
      if (recordingByTrack.get(currentTrack) === group) {
        if (track !== currentTrack || playbackAttempt?.failed || playbackAttempt?.waiting) {
          playTrack(track, !audio.paused || !!playbackAttempt?.failed || !!playbackAttempt?.waiting, {
            resumeAt: audio.currentTime, queueEntry: playbackAttempt?.queueEntry, manual: track
          });
        }
      } else {
        startQueue(searchQueue, searchQueue.indexOf(group.entry), track);
      }
      updateRecordingRow(group);
  };
  const options = orderedGroupSources(group).map(track => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'playlist-option';
    option.disabled = !sourceAvailable(track);
    const name = document.createElement('span');
    name.textContent = recordingSourceName(track);
    const detail = document.createElement('small');
    detail.textContent = [track.lossless ? '无损' : '', track.ext?.toUpperCase(), track.file_size,
      preferenceFor(group.entry)?.id === platformId(track) ? '已记忆' : '',
      option.disabled ? '暂不可播放' : track === rowSource(group) ? '当前音源' : ''].filter(Boolean).join(' · ');
    option.append(name, detail);
    option.onclick = () => choose(track);
    return option;
  });
  if (preferenceFor(group.entry)) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'playlist-option';
    clear.textContent = '清除首选记忆';
    clear.onclick = () => {
      dialog.close();
      setRecordingPreference(group.entry, null);
      if (playbackAttempt?.group === group) playbackAttempt.manual = null;
      refreshSourceSettings();
    };
    options.push(clear);
  }
  $('#recordingSourceOptions').replaceChildren(...options);
  dialog.showModal();
}

const ICON_PLAY = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>`;
const ICON_DL = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 3v10m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_QUEUE_NEXT = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 6h12M5 18h12M5 12h12m-4-4 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_QUEUE_ADD = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.5 12h7m-3.5-3.5v7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const esc = (s) => (s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ------------------------------------------------------------------ */
/* playback + Web Audio visualizer                                     */
/* ------------------------------------------------------------------ */
let audioCtx = null, analyser = null, vizData = null;
const trackGains = new Map();
let masterGain;
let transportGain;
let volume = 0.75;
const PLAYBACK_LOAD_TIMEOUT_MS = 12000;
const MAX_AUTO_FALLBACKS = 3;
let playbackAttempt = null;

function clearPlaybackLoadTimer(attempt) {
  if (attempt?.loadTimer == null) return;
  clearTimeout(attempt.loadTimer);
  attempt.loadTimer = null;
}
const upcomingTracks = [];
let queueGeneration = 0;
const cachedQueueTracks = new Map();
const cacheSkipped = new Set();
const cachePriority = new Set();
let capacityJob = null;
let capacityTimer = null;
let cachePaused = false;
let crossfade = null;
let pauseTimer = null;
let audioSuspendTimer = null;

function cancelAudioSuspend() {
  clearTimeout(audioSuspendTimer);
  audioSuspendTimer = null;
}

function resumeAudioContext() {
  cancelAudioSuspend();
  if (audioCtx?.state === 'suspended') audioCtx.resume().catch(() => {});
}

function audioIdle() {
  return !crossfade && pauseTimer === null && playbackElements.every(media => media.paused || media.ended);
}

function scheduleAudioSuspend() {
  if (audioSuspendTimer !== null || audioCtx?.state !== 'running' || !audioIdle()) return;
  audioSuspendTimer = setTimeout(() => {
    audioSuspendTimer = null;
    if (audioCtx.state !== 'running' || !audioIdle()) return;
    audioCtx.suspend().catch(() => {}).then(() => {
      // Playback can restart while the audio thread is processing suspend().
      if (!audioIdle()) resumeAudioContext();
    });
  }, 1500);
}

function syncActivityClasses() {
  const playing = playbackElements.some(media => !media.paused && !media.ended);
  document.body.classList.toggle('is-playing', playing);
  document.body.classList.toggle('window-hidden', document.hidden);
  syncStagePlayback(playing);
  if (playing) resumeAudioContext();
  else scheduleAudioSuspend();
}
const crossfadeSeconds = 4;
const transportFade = $('#transportFade');
try {
  const savedFade = localStorage.getItem('soundtrack.transportFade');
  if ([...transportFade.options].some(option => option.value === savedFade)) transportFade.value = savedFade;
} catch { /* Optional. */ }
transportFade.onchange = () => {
  try { localStorage.setItem('soundtrack.transportFade', transportFade.value); } catch { /* Optional. */ }
};

// 曲目级近似综合响度。峰值限制针对单轨采样峰值，独立于交叉衔接和用户音量。
const TARGET_LUFS = -14, PEAK_CEILING_DB = -1.0; // 线性上限约 0.891
const MAX_GAIN_DB = 6, MIN_GAIN_DB = -12;
const SILENCE_DBFS = -45, MIN_SAMPLE_SECONDS = 1.5;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const normGains = new Map();
const loudnessCache = new Map();
const normKey = 'soundtrack.audio.loudnessNorm';
const loudnessCacheKey = 'soundtrack.audio.loudnessCache';
let loudnessEnabled = false;
try {
  const settings = JSON.parse(localStorage.getItem(normKey));
  loudnessEnabled = settings?.version === 1 && settings.enabled === true;
} catch { /* 默认关闭 */ }

function loudnessIdentity(track) {
  if (track?.local_id) return JSON.stringify(['local', track.local_id]);
  if (track?.source_id && track.track_id != null && track.track_id !== '')
    return JSON.stringify(['online', track.source_id, track.track_id]);
  return null;
}

function reliableLevel(level) {
  return Number.isFinite(level?.lufs) && Number.isFinite(level.peak) && level.peak > 0 &&
    level.peak * 10 ** (MIN_GAIN_DB / 20) <= 10 ** (PEAK_CEILING_DB / 20);
}

function rememberLevel(key, { lufs, peak }) {
  loudnessCache.delete(key);
  loudnessCache.set(key, { lufs, peak });
  if (loudnessCache.size > 200) loudnessCache.delete(loudnessCache.keys().next().value);
}

try {
  const saved = JSON.parse(localStorage.getItem(loudnessCacheKey));
  if (saved?.version === 1 && Array.isArray(saved.entries)) {
    for (const [key, level] of saved.entries.slice(-200)) {
      const [type, id, track_id] = JSON.parse(key);
      const track = type === 'local' ? { local_id: id } : { source_id: id, track_id };
      if (key === loudnessIdentity(track) && reliableLevel(level)) rememberLevel(key, level);
    }
  }
} catch { /* 损坏或不可读的缓存不影响播放 */ }

let saveLevelTimer;
function saveLevelsSoon() {
  clearTimeout(saveLevelTimer);
  saveLevelTimer = setTimeout(() => {
    try {
      localStorage.setItem(loudnessCacheKey, JSON.stringify({ version: 1, entries: [...loudnessCache] }));
    } catch { /* 保留内存缓存 */ }
  }, 250);
}

function applyNormalization(media, track, smooth = false) {
  const gain = normGains.get(media);
  if (!gain) return;
  const key = loudnessEnabled && loudnessIdentity(track);
  const level = loudnessCache.get(key);
  let target = 1;
  if (level) {
    rememberLevel(key, level);
    saveLevelsSoon();
    const db = Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, TARGET_LUFS - level.lufs));
    target = Math.min(10 ** (db / 20), 10 ** (PEAK_CEILING_DB / 20) / level.peak);
  } else if (key) queueLoudness(track);
  const now = audioCtx.currentTime;
  const prior = gain.value;
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(smooth ? prior : target, now);
  if (smooth) gain.linearRampToValueAtTime(target, now + 0.08);
}

// 固定 48 kHz 解码，逐通道 K 加权（高架滤波 + 高通），每 100 ms 汇总能量。
// 按 400 ms 重叠窗做绝对和相对门限筛选。原始 RMS 用于排除极低电平。
async function estimateLoudness(buffer, signal) {
  if (buffer.duration < MIN_SAMPLE_SECONDS || buffer.sampleRate !== 48000 ||
      buffer.numberOfChannels > 2) return null;
  const start = buffer.duration > 90 ? 15 * buffer.sampleRate : 0;
  const length = start ? 60 * buffer.sampleRate : buffer.length;
  const energy = new Float64Array(Math.ceil(length / 4800));
  let peak = 0, raw = 0, sliceStart = performance.now();
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel).subarray(start, start + length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let block = 0; block < energy.length; block++) {
      if (performance.now() - sliceStart >= 4) {
        await new Promise(resolve => setTimeout(resolve, 4));
        sliceStart = performance.now();
      }
      if (signal.aborted) return null;
      const end = Math.min(samples.length, (block + 1) * 4800);
      let sum = 0;
      for (let i = block * 4800; i < end; i++) {
        const x = samples[i];
        peak = Math.max(peak, Math.abs(x));
        raw += x * x;
        const y = 1.53512486*x - 2.69169619*x1 + 1.19839281*x2 + 1.69065929*y1 - 0.73248077*y2;
        const z = y - 2*y1 + y2 + 1.99004745*z1 - 0.99007225*z2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z;
        sum += z * z;
      }
      energy[block] += sum;
    }
  }
  if (10 * Math.log10(raw / (length * buffer.numberOfChannels)) < SILENCE_DBFS) return null;
  function gatedMean(threshold) {
    let sum = 0, count = 0;
    for (let i = 3; i < Math.floor(length / 4800); i++) {
      const mean = (energy[i] + energy[i-1] + energy[i-2] + energy[i-3]) / 19200;
      if (mean >= threshold) { sum += mean; count++; }
    }
    return count ? sum / count : 0;
  }
  const absolute = 10 ** ((-70 + 0.691) / 10);
  const integrated = gatedMean(Math.max(absolute, gatedMean(absolute) / 10));
  return { peak, lufs: -0.691 + 10 * Math.log10(integrated) };
}

async function measureLoudness(track, signal) {
  const response = await fetch(streamUrl(track), {
    signal, mode: 'same-origin', priority: 'low', cache: 'no-store'
  });
  if (response.status !== 200 || !response.body ||
      Number(response.headers.get('Content-Length')) > MAX_AUDIO_BYTES) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_AUDIO_BYTES) return null;
    chunks.push(value);
  }
  if (!bytes || signal.aborted) return null;
  const data = await new Blob(chunks).arrayBuffer();
  chunks.length = 0;
  const decoder = new OfflineAudioContext(1, 1, 48000);
  const buffer = await decoder.decodeAudioData(data);
  return signal.aborted ? null : estimateLoudness(buffer, signal);
}

// 串行后台队列。测量结果仅写缓存，绝不回调正在播放的增益节点。
const pendingLevels = new Map();
let activeLevelJob = null;
let levelTimer = null;
function queueLoudness(track) {
  if (!loudnessEnabled || !(track?.local_id || track?.token)) return;
  const key = loudnessIdentity(track);
  if (!key || loudnessCache.has(key) ||
      (activeLevelJob?.key === key && !activeLevelJob.controller.signal.aborted)) return;
  pendingLevels.set(key, track);
  if (pendingLevels.size > playbackElements.length) pendingLevels.delete(pendingLevels.keys().next().value);
  if (!activeLevelJob && levelTimer === null) levelTimer = setTimeout(runLevelJob, 1800);
}

async function runLevelJob() {
  levelTimer = null;
  if (activeLevelJob || !loudnessEnabled || !pendingLevels.size) return;
  const [key, track] = pendingLevels.entries().next().value;
  pendingLevels.delete(key);
  const controller = new AbortController();
  activeLevelJob = { key, controller };
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const level = await measureLoudness(track, controller.signal);
    if (!controller.signal.aborted && reliableLevel(level)) {
      rememberLevel(key, level);
      saveLevelsSoon();
    }
  } catch { /* 网络、解码或浏览器能力不足时保持原增益 */ }
  finally {
    clearTimeout(timer);
    controller.abort();
    activeLevelJob = null;
    if (pendingLevels.size) levelTimer = setTimeout(runLevelJob, 1800);
  }
}

const normToggle = $('#loudnessNormToggle');
function renderNormalization() {
  normToggle.checked = loudnessEnabled;
  $('#loudnessNormStatus').textContent = loudnessEnabled
    ? '已开启 · 目标 -14 LUFS，限制峰值防削波。新测量下次播放生效。'
    : '已关闭 · 保持原始音量';
}
renderNormalization();
normToggle.onchange = () => {
  loudnessEnabled = normToggle.checked;
  try {
    localStorage.setItem(normKey, JSON.stringify({ version: 1, enabled: loudnessEnabled }));
  } catch { /* 本次会话仍可使用 */ }
  if (!loudnessEnabled) {
    clearTimeout(levelTimer);
    levelTimer = null;
    pendingLevels.clear();
    activeLevelJob?.controller.abort();
  }
  for (const media of playbackElements) {
    const track = media === audio ? currentTrack : media === crossfade?.outgoing
      ? crossfade.track : upcomingTracks.find(item => item.media === media)?.track;
    applyNormalization(media, track, !media.paused);
  }
  renderNormalization();
  toast(loudnessEnabled ? '已开启音量均衡' : '已关闭音量均衡');
};

let eqFilters = [];
let sleepGain = null;

function applyEqBands(enabled, gains) {
  if (!eqFilters.length || !audioCtx) return;
  const now = audioCtx.currentTime;
  eqFilters.forEach((filter, index) => {
    const target = enabled ? Number(gains?.[index] || 0) : 0;
    filter.gain.setTargetAtTime(Math.max(-12, Math.min(12, target)), now, 0.02);
  });
}

function setSleepFadeGain(value, duration = 0) {
  if (!sleepGain || !audioCtx) return;
  const now = audioCtx.currentTime;
  const target = Math.max(0, Math.min(1, Number(value)));
  sleepGain.cancelScheduledValues(now);
  sleepGain.setValueAtTime(duration ? sleepGain.value : target, now);
  if (duration > 0) sleepGain.linearRampToValueAtTime(target, now + duration);
}

function ensureAudioGraph() {
  if (audioCtx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AC();
  audioCtx.addEventListener('statechange', scheduleAudioSuspend);
  masterGain = audioCtx.createGain();
  const transport = audioCtx.createGain();
  transportGain = transport.gain;
  masterGain.gain.value = volume;
  const eqFreqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  eqFilters = eqFreqs.map((freq, index) => {
    const filter = audioCtx.createBiquadFilter();
    filter.type = index === 0 ? 'lowshelf' : index === eqFreqs.length - 1 ? 'highshelf' : 'peaking';
    filter.frequency.value = freq;
    if (filter.type === 'peaking') filter.Q.value = 1.4;
    filter.gain.value = 0;
    return filter;
  });
  const sleepNode = audioCtx.createGain();
  sleepNode.gain.value = 1;
  sleepGain = sleepNode.gain;
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.35;
  for (const media of playbackElements) {
    const normGain = audioCtx.createGain();
    normGain.gain.value = 1;
    normGains.set(media, normGain.gain);
    const gain = audioCtx.createGain();
    gain.gain.value = Number(media === audio);
    audioCtx.createMediaElementSource(media).connect(normGain).connect(gain).connect(masterGain);
    trackGains.set(media, gain.gain);
  }
  let head = masterGain;
  for (const filter of eqFilters) {
    head.connect(filter);
    head = filter;
  }
  head.connect(sleepNode).connect(transport).connect(analyser);
  analyser.connect(audioCtx.destination);
  if (typeof getEqConfig === 'function') {
    const cfg = getEqConfig();
    applyEqBands(cfg.enabled, cfg.gains);
  }
  vizData = new Uint8Array(analyser.frequencyBinCount);
  syncVisualizer();
}

function streamUrl(track) {
  if (track.local_id) return `/api/local/audio/${track.local_id}`;
  if (track.webdav_id) return `/api/webdav/audio/${track.webdav_id}`;
  return `/api/stream/${track.token}`;
}

function releaseMedia(media) {
  media.pause();
  media.loop = false;
  media.removeAttribute('src');
  media.load();
}

function setTrackGain(media, value) {
  const gain = trackGains.get(media);
  gain.cancelScheduledValues(0);
  gain.setValueAtTime(value, audioCtx.currentTime);
}

function fadeTransportTo(value, duration = 0) {
  if (!transportGain) return;
  const now = audioCtx.currentTime;
  const prior = transportGain.value;
  transportGain.cancelScheduledValues(now);
  transportGain.setValueAtTime(duration ? prior : value, now);
  if (duration) transportGain.linearRampToValueAtTime(value, now + duration);
}

function cancelPauseFade() {
  clearTimeout(pauseTimer);
  pauseTimer = null;
  scheduleAudioSuspend();
}

function cancelUpcomingTrack() {
  queueGeneration++;
  for (const upcoming of upcomingTracks.splice(0)) {
    upcoming.cancelLookup?.();
    if (upcoming.track) releaseMedia(upcoming.media);
  }
  reportCapacityCache();
}

function rebuildUpcoming(keepChoices = false) {
  stopUpcomingBlend();
  const old = upcomingTracks.splice(0);
  const reusable = new Set(old.filter(upcomingReady));
  queueGeneration++;
  const plan = [];
  if (playbackQueue?.current || playbackQueue?.pending) {
    const prior = keepChoices && old[0];
    const next = prior ? { selected: prior.selected, choice: prior.choice } : upcomingQueueStep(playbackQueue, plan);
    if (next) plan.push(next);
  }
  for (const item of old) {
    item.cancelLookup?.();
    const next = plan.find(entry => entry.selected === item.selected);
    const candidate = next && item.track && findQueuedTrack(item.selected);
    if (candidate === item.track && reusable.has(item)) {
      Object.assign(next, item, { choice: next.choice, cancelLookup: null, generation: queueGeneration });
    } else if (item.track) releaseMedia(item.media);
  }
  for (const entry of plan) {
    if (!entry.media) {
      const media = playbackElements.find(el => el !== audio && el !== crossfade?.outgoing && !plan.some(p => p.media === el));
      if (!media) break;
      prepareUpcoming(entry, media);
    }
    upcomingTracks.push(entry);
  }
  if (plan.length) fillUpcomingTracks();
  else reportUpcomingTracks();
}

function stopUpcomingBlend() {
  const upcoming = firstUpcomingTrack();
  if (!upcoming?.starting) return;
  upcoming.starting = null;
  upcoming.media.pause();
  upcoming.media.currentTime = 0;
}

function firstUpcomingTrack() {
  return upcomingTracks.find(item => !item.unavailable);
}

function upcomingReady(item) {
  return item.generation === queueGeneration && item.loadIssued && !!item.track &&
    !item.media.error && !item.media.seeking && item.media.readyState >= 3;
}

function reportUpcomingTracks() {
  const pending = upcomingTracks.filter(item => !item.unavailable);
  for (const item of pending) {
    if (item.loading && item.media.readyState > 0 && item.media.networkState === HTMLMediaElement.NETWORK_IDLE) {
      item.loading = false;
    }
  }
  const ready = pending.filter(upcomingReady);
  for (const item of ready) {
    if (!item.track.local_id && item.status !== 'ready') {
      recordTrackKnownSources(item.selected, [recordingSourceName(item.track)]);
    }
    if (!item.cancelLookup) continue;
    item.cancelLookup();
    item.cancelLookup = null;
    item.searched = false;
  }
  pumpUpcomingTracks();
  for (const item of upcomingTracks) {
    item.platform = item.track && (item.track.local_id ? '本地' : recordingSourceName(item.track));
    item.status = item.unavailable ? (item.transient ? 'retry' : 'unavailable') : upcomingReady(item) ? 'ready' :
      item.retry && !item.loadIssued ? 'retry' : item.loadIssued ? 'buffering' :
      item.cancelLookup ? 'searching' : 'queued';
  }
  reportCapacityCache();
}

function takeUpcomingTrack(upcoming, keepLookup = false) {
  const replaced = upcomingTracks.splice(0, upcomingTracks.indexOf(upcoming) + 1);
  const skipped = new Set(replaced.filter(item => item.unavailable).map(item => item.selected));
  const state = upcoming.choice.state;
  state.playNext = state.playNext.filter(item => !skipped.has(item));
  if (skipped.size === 1) toast(`《${[...skipped][0].song_name}》暂无可用音源，已跳过`);
  else if (skipped.size) toast(`已跳过 ${skipped.size} 首暂无可用音源的歌曲`);
  for (const item of replaced) {
    if (item !== upcoming || !keepLookup) item.cancelLookup?.();
    if (item !== upcoming && item.track) releaseMedia(item.media);
  }
}

function upcomingSourceKey(track) {
  return track.track_id ? `${platformId(track)}/${track.track_id}` : track.token;
}

function loadUpcomingSource(upcoming) {
  const song = upcoming.selected;
  if (capacityJob?.song === song && capacityJob.track !== upcoming.track) stopCapacityJob();
  if (upcoming.retry) {
    cacheSkipped.delete(song);
    if (cachedQueueTracks.get(song) !== upcoming.track) cachedQueueTracks.delete(song);
    playbackQueue.discovered.set(song, upcoming.track);
  }
  upcoming.loadIssued = true;
  upcoming.loading = true;
  upcoming.media.playbackRate = audio.playbackRate;
  upcoming.media.src = streamUrl(upcoming.track);
  scheduleCapacityCache();
  queueLoudness(upcoming.track);
}

function searchUpcomingSources(upcoming) {
  upcoming.searched = true;
  const valid = () => upcoming.generation === queueGeneration && upcomingTracks.includes(upcoming);
  const finish = (transient = false) => {
    if (!valid() && !upcoming.onMissing) return;
    upcoming.transient = transient;
    upcoming.cancelLookup = null;
    if (upcoming.onMissing) upcoming.onMissing();
    else if (!upcoming.track) markUpcomingUnavailable(upcoming);
    else reportUpcomingTracks();
  };
  upcoming.cancelLookup = lookupQueuedTrack(upcoming.selected, null, finish, (track) => {
    if (!valid() && !upcoming.onFound) return;
    if (upcoming.onFound) {
      const onFound = upcoming.onFound;
      upcoming.cancelLookup?.();
      upcoming.cancelLookup = null;
      onFound(track);
      return;
    }
    const key = upcomingSourceKey(track);
    if (!upcomingTracks.includes(upcoming) || upcoming.seen.has(key)) return;
    if (upcoming.alternates.some(other => upcomingSourceKey(other) === key)) return;
    if (upcoming.track && (upcoming.loadIssued ||
        rankTracksForPlayback([upcoming.track, track], upcoming.selected)[0] === upcoming.track)) {
      upcoming.alternates.push(track);
    }
    else {
      if (upcoming.track) {
        upcoming.seen.delete(upcomingSourceKey(upcoming.track));
        upcoming.alternates.push(upcoming.track);
      }
      upcoming.seen.add(key);
      upcoming.track = track;
      reportUpcomingTracks();
    }
  }, upcoming.retry ? upcoming.seen : null);
}

function pumpUpcomingTracks() {
  // Keep a loopback connection free for the user's search.
  const limit = searchES || savedLookup ? 2 : 3;
  const lookupLimit = searchES || savedLookup || Number.isInteger(firstUpcomingTrack()?.selected.rank) ? 1 : 2;
  let lookups = upcomingTracks.filter(item => item.cancelLookup).length;
  let loads = upcomingTracks.filter(item => item.loading).length;
  for (const item of upcomingTracks) {
    if (loads >= 2) break;
    if (!item.track || item.loadIssued) continue;
    if (loads + lookups >= limit && item.cancelLookup) {
      item.cancelLookup();
      item.cancelLookup = null;
      item.searched = false;
      lookups--;
    }
    if (loads + lookups >= limit) break;
    loadUpcomingSource(item);
    loads++;
  }
  for (const item of upcomingTracks) {
    if (lookups >= lookupLimit || loads + lookups >= limit) break;
    if (item.unavailable || item.searched || item.track) continue;
    searchUpcomingSources(item);
    lookups++;
  }
}

function markUpcomingUnavailable(upcoming) {
  upcoming.unavailable = true;
  upcoming.media = null;
  scheduleCapacityCache();
  fillUpcomingTracks();
}

function retryUpcomingSource(media, expired = false) {
  const upcoming = upcomingTracks.find(item => item.media === media && item.track);
  if (!upcoming || (!expired && !media.error)) return;
  const wasLocal = upcoming.track.local_id;
  upcoming.retry = true;
  releaseMedia(media);
  upcoming.track = upcoming.starting = null;
  upcoming.loadIssued = upcoming.loading = false;
  upcoming.skipBlend = false;
  const alternate = rankTracksForPlayback(upcoming.alternates, upcoming.selected)
    .find(track => !track.preview_only && sourceAvailable(track) && !upcoming.seen.has(upcomingSourceKey(track)));
  if (alternate) {
    upcoming.seen.add(upcomingSourceKey(alternate));
    upcoming.alternates = upcoming.alternates.filter(track => track !== alternate);
    upcoming.track = alternate;
    reportUpcomingTracks();
  }
  else if ((!upcoming.searched && !wasLocal) || upcoming.cancelLookup) reportUpcomingTracks();
  else markUpcomingUnavailable(upcoming);
}

function prepareUpcoming(item, media) {
  if (capacityJob?.song === item.selected && !capacityJob.track) stopCapacityJob();
  Object.assign(item, { media, generation: queueGeneration, status: 'queued', track: null,
    starting: null, seen: new Set(), alternates: [] });
  if (/^youtube$/i.test(platformId(item.selected)) && !recordingByTrack.has(item.selected)) {
    item.unavailable = true;
    item.media = null;
    return;
  }
  const track = findQueuedTrack(item.selected);
  if (track) {
    item.track = track;
    queueLoudness(track);
    item.seen.add(upcomingSourceKey(track));
    item.alternates = playbackCandidates(track).filter(other => other !== track);
  } else if (item.selected.playable === false && !recordingByTrack.has(item.selected)) {
    item.unavailable = true;
    item.media = null;
  }
}

function fillUpcomingTracks() {
  while (playbackQueue && !firstUpcomingTrack()) {
    const media = playbackElements.find(element => element !== audio && element !== crossfade?.outgoing &&
      !upcomingTracks.some(item => item.media === element));
    const next = media && upcomingQueueStep(playbackQueue, upcomingTracks);
    if (!next) break;
    prepareUpcoming(next, media);
    upcomingTracks.push(next);
  }
  reportUpcomingTracks();
}

function startManualFade(incoming) {
  const duration = Number(transportFade.value);
  if (!duration || audio.paused || audio.readyState < 2 || audio.ended || !incoming) return false;
  const outgoing = audio;
  const now = audioCtx.currentTime;
  const gain = trackGains.get(outgoing);
  setTrackGain(outgoing, gain.value);
  gain.linearRampToValueAtTime(0, now + duration);
  setTrackGain(incoming, 0);
  outgoing.removeAttribute('id');
  audio = incoming;
  audio.id = 'audio';
  syncAudioRepeat();
  crossfade = { outgoing, track: currentTrack, manual: true, duration,
    timer: setTimeout(finishCrossfade, duration * 1000 + 30) };
  return true;
}

function finishCrossfade() {
  if (!crossfade) return;
  const { outgoing, timer, manual } = crossfade;
  crossfade = null;
  clearTimeout(timer);
  setTrackGain(outgoing, 0);
  releaseMedia(outgoing);
  if (!manual) setTrackGain(audio, 1);
  syncActivityClasses();
}

function activateUpcomingTrack(upcoming) {
  const outgoing = audio;
  outgoing.removeAttribute('id');
  audio = upcoming.media;
  audio.id = 'audio';
  takeUpcomingTrack(upcoming);
  return outgoing;
}

function playPreloadedNext(upcoming, onUnavailable) {
  const { media, track, choice } = upcoming;
  if (!track || media.error) return false;
  if (!upcoming.loadIssued) loadUpcomingSource(upcoming);
  applyNormalization(media, track);
  if (startManualFade(media)) takeUpcomingTrack(upcoming);
  else {
    const outgoing = activateUpcomingTrack(upcoming);
    setTrackGain(outgoing, 0);
    releaseMedia(outgoing);
    setTrackGain(media, 1);
  }
  playQueueStep(choice, onUnavailable, track);
  return true;
}

function updateCrossfade() {
  if (audio.paused || audio.ended || audio.loop || audio.seeking ||
      !playbackAttempt?.autoplay || playbackAttempt.waiting || playbackAttempt.failed ||
      !playbackQueue?.current || playbackQueue.pending || audio.readyState < 3) {
    reportUpcomingTracks();
    return;
  }

  fillUpcomingTracks();
  const upcoming = firstUpcomingTrack();
  if (crossfade || !upcoming?.track || upcoming.starting || upcoming.skipBlend || pauseTimer ||
      (typeof isSleepTrackEndPending === 'function' && isSleepTrackEndPending())) return;
  if ((upcoming.track.local_id || upcoming.track.token) === currentToken) return;
  const remaining = (audio.duration - audio.currentTime) / audio.playbackRate;
  if (!Number.isFinite(remaining) || remaining < 0.5 || remaining > crossfadeSeconds) return;
  const { media } = upcoming;
  if (media.readyState < 3 || media.seeking) return;
  const fade = Math.min(crossfadeSeconds, audio.duration / audio.playbackRate / 2,
    media.duration / media.playbackRate / 2);
  if (remaining > fade || !(fade >= 0.5)) return;
  const buffered = media.buffered;
  if (!buffered.length || buffered.start(0) > 0.05 || buffered.end(0) < fade * media.playbackRate) return;

  applyNormalization(media, upcoming.track);
  resumeAudioContext();
  const starting = media.play();
  upcoming.starting = starting;
  starting.then(() => {
    if (firstUpcomingTrack() !== upcoming || upcoming.starting !== starting) return;
    const duration = Math.min(fade, (audio.duration - audio.currentTime) / audio.playbackRate);
    if (audio.paused || audio.ended || audio.seeking || duration < 0.25) {
      stopUpcomingBlend();
      return;
    }

    const outgoing = activateUpcomingTrack(upcoming);
    const start = audioCtx.currentTime;
    const steps = 64;
    const fadeOut = Float32Array.from({ length: steps }, (_, i) => Math.cos(i * Math.PI / (2 * (steps - 1))));
    const fadeIn = fadeOut.slice().reverse();
    trackGains.get(outgoing).setValueCurveAtTime(fadeOut, start, duration);
    trackGains.get(media).setValueCurveAtTime(fadeIn, start, duration);
    crossfade = { outgoing, track: currentTrack, timer: setTimeout(finishCrossfade, duration * 1000 + 100) };
    playQueueStep(upcoming.choice, () => step(1, true, 1), upcoming.track);
  }, () => {
    if (firstUpcomingTrack() === upcoming && upcoming.starting === starting) {
      upcoming.starting = null;
      upcoming.skipBlend = true;
      if (media.error) retryUpcomingSource(media);
    }
  });
}

function playTrack(track, autoplay = true, { resumeAt = 0, onUnavailable = null, prepared = false, keepUpcoming = false, queueEntry = null, manual = null } = {}) {
  clearPlaybackLoadTimer(playbackAttempt);
  const attempt = {
    fallbacks: 0, loadTimer: null,
    group: recordingByTrack.get(track), attempted: new Set(), autoplay, resumeAt, onUnavailable, queueEntry, manual,
    waiting: false, failed: false, fadeIn: !prepared && autoplay && Number(transportFade.value) > 0
  };
  playbackAttempt?.cancelRetry?.();
  playbackAttempt = attempt;
  loadPlaybackSource(track, attempt, prepared, keepUpcoming);
}

function resetCoverAmbient() {
  try {
    const style = document.documentElement.style;
    style.removeProperty('--ambient-a');
    style.removeProperty('--ambient-b');
    style.removeProperty('--ambient-c');
    style.removeProperty('--ambient-d');
  } catch {}
  typeof syncStageFluidColors === 'function' && syncStageFluidColors();
}

function applyCoverAmbient(img) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 16, 16);
    const pixels = ctx.getImageData(0, 0, 16, 16).data;
    // Group nearby hues so a single vivid pixel cannot dominate the cover.
    const bins = new Map();
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 160) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const delta = max - min, light = (max + min) / 2;
      if (light < 42 || light > 215 || delta < 32 || delta / max < .23) continue;
      const hue = max === r ? (g - b) / delta
        : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
      const key = Math.round((hue + 6) * 2) % 12;
      const bin = bins.get(key) || { key, score: 0, rgb: [0, 0, 0] };
      const weight = delta * (1 - Math.abs(light - 128) / 160);
      bin.score += weight;
      bin.rgb[0] += r * weight;
      bin.rgb[1] += g * weight;
      bin.rgb[2] += b * weight;
      bins.set(key, bin);
    }
    const ranked = [...bins.values()].sort((a, b) => b.score - a.score);
    const selected = [];
    for (const bin of ranked) {
      if (selected.every(other => {
        const distance = Math.abs(bin.key - other.key);
        return distance >= 2 && distance <= 10;
      })) selected.push(bin);
      if (selected.length === 4) break;
    }
    function color(bin) {
      const rgb = bin.rgb.map(channel => channel / bin.score);
      const light = (Math.max(...rgb) + Math.min(...rgb)) / 2;
      const shift = Math.max(102, Math.min(156, light)) - light;
      return rgb.map(channel => Math.round(channel + shift));
    }
    // Tint missing hues with the dominant color, keeping neutral covers cool.
    const palette = selected.map(color);
    const shadows = [[87,104,133], [72,56,100], [36,78,91], [49,43,77]];
    while (palette.length < 4) {
      const base = shadows[palette.length];
      palette.push(palette[0]
        ? base.map((v, i) => Math.round(.65 * v + .35 * palette[0][i]))
        : base);
    }
    const style = document.documentElement.style;
    style.setProperty('--ambient-a', palette[0].join(','));
    style.setProperty('--ambient-b', palette[1].join(','));
    style.setProperty('--ambient-c', palette[2].join(','));
    style.setProperty('--ambient-d', palette[3].join(','));
  } catch {
    return resetCoverAmbient();
  }
  typeof syncStageFluidColors === 'function' && syncStageFluidColors();
}

function setNowPlayingCover(url, token, track) {
  const cv = $('#npCover');
  if (!url) {
    if (token === currentToken && track === currentTrack) resetCoverAmbient();
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (token !== currentToken || track !== currentTrack) return;
    cv.replaceChildren(img);
    syncStageTrack();
    applyCoverAmbient(img);
  };
  img.onerror = () => {
    if (token === currentToken && track === currentTrack) resetCoverAmbient();
  };
  img.src = url;
}

function updateMediaSessionMetadata(t, coverPath = '') {
  if (!navigator.mediaSession || typeof MediaMetadata !== 'function' || !t) return;
  const artwork = [];
  if (coverPath) {
    try {
      artwork.push({ src: new URL(coverPath, location.origin).href, sizes: '512x512', type: 'image/jpeg' });
    } catch { /* Ignore invalid cover URL. */ }
  }
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.song_name || '未知曲目',
    artist: t.singers || '未知艺人',
    album: t.album || '',
    artwork
  });
}

function updateMediaSessionPosition() {
  if (!navigator.mediaSession || typeof navigator.mediaSession.setPositionState !== 'function') return;
  if (!currentTrack || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate || 1,
      position: Math.max(0, Math.min(audio.duration, audio.currentTime || 0))
    });
  } catch { /* Ignore transient MediaSession state errors. */ }
}

function loadPlaybackSource(t, attempt, prepared = false, keepUpcoming = false) {
  clearPlaybackLoadTimer(attempt);
  cancelPauseFade();
  if (!prepared) {
    finishCrossfade();
    if (!keepUpcoming) cancelUpcomingTrack();
    const idle = playbackElements.find(media => media !== audio && !upcomingTracks.some(item => item.media === media));
    if (!attempt.autoplay || attempt.fallbacks || !startManualFade(idle)) {
      if (audioCtx) setTrackGain(audio, 1);
    }
  }
  attempt.trackFade = crossfade?.manual ? crossfade.duration : 0;
  if (attempt.trackFade) attempt.fadeIn = false;
  const previousGroup = recordingByTrack.get(currentTrack);
  const token = t.local_id || t.webdav_id || t.token;
  const isDirectStream = Boolean(t.local_id || t.webdav_id);
  attempt.attempted.add(token);
  if (!isDirectStream) {
    attempt.failedSources ??= new Set();
    attempt.failedSources.add(upcomingSourceKey(t));
  }
  attempt.waiting = attempt.failed = false;
  currentToken = token;
  currentTrack = t;
  historyToken = null;
  ensureAudioGraph();
  fadeTransportTo(attempt.fadeIn ? 0 : 1);

  if (!prepared) {
    audio.src = streamUrl(t);
    if (crossfade?.manual) audio.playbackRate = crossfade.outgoing.playbackRate;
    if (attempt.autoplay && !t.local_id) {
      attempt.loadTimer = setTimeout(() => {
        if (playbackAttempt === attempt && currentToken === token && attempt.autoplay &&
            !attempt.failed && audio.readyState < 2) retryPlayback(attempt, 'timeout');
      }, PLAYBACK_LOAD_TIMEOUT_MS);
    }
    attempt.awaitingFirstPlay = !attempt.autoplay;
    applyNormalization(audio, t);
    if (attempt.autoplay) requestAudioPlay();
    else {
      audio.pause();
      syncPlayIcon(false);
    }
  }

  // now-playing meta
  $('#player').dataset.empty = 'false';
  $('#npTitle').textContent = t.song_name;
  $('#npArtist').textContent = t.singers;
  const favorite = $('#nowFavorite');
  bindFavorite(favorite, t);
  favorite.hidden = false;
  const collect = $('#nowCollect');
  bindCollect(collect, t);
  collect.hidden = false;
  const cv = $('#npCover');
  cv.innerHTML = '<span class="np-cover-fallback">♪</span>';
  syncStageTrack();
  const initialCover = !isDirectStream && t.cover_url ? `/api/cover/${token}` : '';
  if (initialCover) {
    setNowPlayingCover(initialCover, token, t);
  } else {
    resetCoverAmbient();
  }

  document.querySelectorAll('.row.playing').forEach(r => r.classList.remove('playing'));
  const group = attempt.group;
  const row = document.querySelector(`.row[data-token="${group?.entry.token || token}"]`);
  if (row) row.classList.add('playing');
  if (previousGroup && previousGroup !== group) updateRecordingRow(previousGroup);
  if (group) updateRecordingRow(group);

  updateMediaSessionMetadata(t, initialCover);
  if (t.local_id) {
    resetLyrics();
    if (typeof loadLocalTrackMetadata === 'function') loadLocalTrackMetadata(t, token);
  } else if (t.webdav_id) {
    resetLyrics();
  } else {
    loadLyrics(token);
  }
  if (prepared) {
    updateDuration();
    updatePlaybackTime();
    if (!audio.paused && audio.readyState >= 3) {
      syncPlayIcon(true);
      markPlaying();
      syncPlayingLyrics();
    } else {
      syncPlayIcon(false);
      requestAudioPlay();
    }
  }
  syncDesktopPlayback();
  typeof loadTrackWaveform === 'function' && loadTrackWaveform(t, token);
  typeof syncCommentEntry === 'function' && syncCommentEntry(t, attempt.queueEntry || null);
}

function requestAudioPlay() {
  const attempt = playbackAttempt;
  const token = currentToken;
  // 仅装载但尚未启播的曲目可使用新缓存。普通暂停恢复和拖动不重新定标。
  if (attempt?.awaitingFirstPlay) {
    attempt.awaitingFirstPlay = false;
    applyNormalization(audio, currentTrack);
  }
  resumeAudioContext();
  audio.play().catch(error => {
    syncActivityClasses();
    if (playbackAttempt !== attempt || currentToken !== token || !attempt?.autoplay || error.name === 'AbortError') return;
    if (error.name === 'NotAllowedError') {
      clearPlaybackLoadTimer(attempt);
      toast('请点击播放器的播放按钮');
    }
    else retryPlayback(attempt);
  });
}

function retryPlayback(attempt, reason = 'error') {
  clearPlaybackLoadTimer(attempt);
  if (attempt !== playbackAttempt || attempt.failed || attempt.cancelRetry) return;
  attempt.resumeAt = Math.max(attempt.resumeAt, audio.currentTime || 0);
  attempt.manual = null;
  const canRetry = !currentTrack.local_id && attempt.fallbacks < MAX_AUTO_FALLBACKS;
  const untried = track => !attempt.attempted.has(track.token) && !attempt.failedSources.has(upcomingSourceKey(track));
  const failure = attempt.waitReason || reason;
  const switchSource = track => {
    attempt.fallbacks++;
    attempt.waitReason = null;
    attempt.group = recordingByTrack.get(track);
    loadPlaybackSource(track, attempt);
    const message = failure === 'preview' ? '检测到试听片段' : failure === 'timeout' ? '当前音源加载超时' : '当前音源不可用';
    toast(`${message}，已自动切换至 ${recordingSourceName(track)}`);
  };
  const alternate = canRetry && playbackCandidates(currentTrack).find(t=>!t.preview_only && untried(t));
  if (alternate) {
    switchSource(alternate);
    return;
  }
  if (reason!=='preview' && canRetry && attempt.autoplay && searchES && attempt.group?.generation === searchGeneration) {
    attempt.waiting = true;
    attempt.waitReason = failure;
    syncDesktopPlayback();
    return;
  }
  const target = attempt.queueEntry || currentTrack;
  if (canRetry && attempt.autoplay && (!searchES || reason==='preview') && !target.local_id && !attempt.researched) {
    attempt.researched = attempt.waiting = true;
    const finish = track => {
      if (attempt !== playbackAttempt || !attempt.waiting || attempt.failed) return;
      attempt.cancelRetry = null;
      attempt.waiting = false;
      if (track && sourceAvailable(track) && untried(track)) switchSource(track);
      else retryPlayback(attempt, failure);
    };
    const cancel = lookupQueuedTrack(target, finish, () => finish(null), null, attempt.failedSources);
    if (attempt.waiting) attempt.cancelRetry = cancel;
    return;
  }
  attempt.waiting = false;
  attempt.failed = true;
  syncDesktopPlayback();
  toast(currentTrack?.local_id ? '无法播放这个本地文件，请检查文件是否仍在或格式是否支持' : '这首歌的可用音源都未能播放');
  if (attempt.autoplay) attempt.onUnavailable?.();
}

function resetCurrentTrack() {
  clearPlaybackLoadTimer(playbackAttempt);
  cancelPauseFade();
  finishCrossfade();
  cancelUpcomingTrack();
  const group = recordingByTrack.get(currentTrack);
  playbackAttempt?.cancelRetry?.();
  playbackAttempt = null;
  currentToken = currentTrack = historyToken = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  syncPlayIcon(false);
  $('#player').dataset.empty = 'true';
  $('#npTitle').textContent = '未在播放';
  $('#npArtist').textContent = '选择一首歌开始';
  $('#npCover').innerHTML = '<span class="np-cover-fallback">♪</span>';
  syncStageTrack();
  resetCoverAmbient();
  $('#nowFavorite').hidden = $('#nowCollect').hidden = true;
  typeof syncCommentEntry === 'function' && syncCommentEntry(null, null);
  $('#curTime').textContent = $('#durTime').textContent = '0:00';
  $('#seekFill').style.width = $('#seekKnob').style.left = '0%';
  resetLyrics();
  document.querySelectorAll('.row.playing').forEach(row => row.classList.remove('playing'));
  if (group) updateRecordingRow(group);
  if (navigator.mediaSession) navigator.mediaSession.metadata = null;
}

function resumePlayback() {
  if (!currentToken) {
    if (playbackQueue?.songs.length) selectQueueTrack(Math.max(0, playbackQueue.index));
    else if (!playbackQueue && searchQueue.length) startQueue(searchQueue, 0);
    return;
  }
  if (playbackAttempt?.waiting) return;
  if (playbackAttempt?.failed) {
    playTrack(currentTrack, true, { resumeAt: playbackAttempt.resumeAt, queueEntry: playbackAttempt.queueEntry });
    return;
  }
  if (!audio.paused) {
    resumeAudioContext();
    if (pauseTimer) {
      cancelPauseFade();
      playbackAttempt.autoplay = true;
      fadeTransportTo(1, Number(transportFade.value));
    }
    return;
  }
  playbackAttempt.autoplay = true;
  playbackAttempt.fadeIn = Number(transportFade.value) > 0;
  fadeTransportTo(playbackAttempt.fadeIn ? 0 : 1);
  requestAudioPlay();
}

function pausePlayback() {
  clearPlaybackLoadTimer(playbackAttempt);
  stopUpcomingBlend();
  if (playbackAttempt) {
    playbackAttempt.autoplay = false;
    if (playbackAttempt.waiting) {
      playbackAttempt.cancelRetry?.();
      playbackAttempt.cancelRetry = null;
      playbackAttempt.waiting = false;
      playbackAttempt.failed = true;
    }
  }
  if (pauseTimer) return;
  const duration = Number(transportFade.value);
  if (!duration || audio.paused || audio.ended || audio.readyState < 3 || audioCtx?.state !== 'running') {
    finishCrossfade();
    audio.pause();
    syncDesktopPlayback();
    return;
  }
  fadeTransportTo(0, duration);
  pauseTimer = setTimeout(() => {
    pauseTimer = null;
    audio.pause();
    scheduleAudioSuspend();
  }, duration * 1000);
}

$('#playBtn').onclick = () => {
  if (pauseTimer || (audio.paused && !playbackAttempt?.waiting)) resumePlayback();
  else pausePlayback();
};
$('#prevBtn').onclick = () => step(-1);
$('#nextBtn').onclick = () => step(1);

let desktopPlaybackState;
function syncDesktopPlayback() {
  const state = currentTrack ? (!audio.paused || playbackAttempt?.waiting ? 'transport-playing' : 'transport-paused') :
    playbackQueue?.songs.length || (!playbackQueue && searchQueue.length) ? 'transport-ready' : 'transport-idle';
  if (state === desktopPlaybackState) return;
  desktopPlaybackState = state;
  windowHost?.postMessage(state);
}

windowHost?.addEventListener('message', ({ data }) => {
  if (data === 'transport-toggle') $('#playBtn').click();
  if (data === 'transport-previous') step(-1);
  if (data === 'transport-next') step(1);
});

if (navigator.mediaSession) {
  for (const [action, handler] of Object.entries({
    play: resumePlayback,
    pause: pausePlayback,
    previoustrack: () => step(-1),
    nexttrack: () => step(1),
    seekto: details => {
      if (details && Number.isFinite(details.seekTime)) seekPlayback(details.seekTime);
    },
    seekbackward: details => {
      seekPlayback(Math.max(0, (audio.currentTime || 0) - (details?.seekOffset || 10)));
    },
    seekforward: details => {
      if (Number.isFinite(audio.duration)) {
        seekPlayback(Math.min(audio.duration, (audio.currentTime || 0) + (details?.seekOffset || 10)));
      }
    }
  })) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* The host may omit some media actions. */ }
  }
}
const playMode = $('#playMode');
const modeNames = { order: '顺序播放', repeat: '循环播放', single: '单曲循环', shuffle: '随机播放' };
const modeOrder = Object.keys(modeNames);
function syncAudioRepeat() {
  const sleepStop = typeof isSleepTrackEndPending === 'function' && isSleepTrackEndPending();
  audio.loop = !sleepStop && playMode.value === 'single' && !playbackQueue?.playNext.length;
}
function setPlayMode(mode) {
  playMode.value = mode;
  playMode.setAttribute('aria-label', `播放模式：${modeNames[mode]}`);
  playMode.title = `${modeNames[mode]} · 点击切换`;
  for (const icon of playMode.querySelectorAll('svg')) icon.toggleAttribute('hidden', icon.dataset.mode !== mode);
  syncAudioRepeat();
  resetShuffle();
  rebuildUpcoming();
}
let savedPlayMode;
try {
  savedPlayMode = localStorage.getItem('soundtrack.playMode');
} catch { /* Use sequence mode when storage is unavailable. */ }
setPlayMode(modeOrder.includes(savedPlayMode) ? savedPlayMode : 'order');
playMode.onclick = () => {
  const next = modeOrder[(modeOrder.indexOf(playMode.value) + 1) % modeOrder.length];
  setPlayMode(next);
  try { localStorage.setItem('soundtrack.playMode', next); } catch { /* Optional. */ }
  toast(modeNames[next]);
};
function markPlaying() {
  clearPlaybackLoadTimer(playbackAttempt);
  startRecommendationListening(audio, currentTrack, playbackAttempt);
  if (playbackAttempt?.trackFade && playbackAttempt.autoplay) {
    setTrackGain(audio, 0);
    trackGains.get(audio).linearRampToValueAtTime(1, audioCtx.currentTime + playbackAttempt.trackFade);
    playbackAttempt.trackFade = 0;
  }
  if (playbackAttempt?.fadeIn && playbackAttempt.autoplay) {
    playbackAttempt.fadeIn = false;
    fadeTransportTo(1, Number(transportFade.value));
  }
  if (currentTrack && playbackAttempt?.manual === currentTrack && !audio.paused && !audio.error && audio.readyState >= 3) {
    playbackAttempt.manual = null;
    setRecordingPreference(playbackAttempt.queueEntry || playbackAttempt.group?.entry || currentTrack, platformId(currentTrack));
    rebuildUpcoming(true);
  }
  if (currentTrack && historyToken !== currentToken) {
    historyToken = currentToken;
    if (currentTrack.token && !currentTrack.local_id) {
      rememberPlayedTrack(playbackAttempt?.queueEntry, currentTrack);
      const song = playbackAttempt?.queueEntry;
      if (song && playbackQueue?.current === song) {
        if (capacityJob?.song === song && capacityJob.track !== currentTrack) stopCapacityJob();
        if (playbackQueue.choices.has(song)) playbackQueue.choices.set(song, currentTrack);
        playbackQueue.discovered.set(song, currentTrack);
        if (cachedQueueTracks.get(song)?.token !== currentToken) cachedQueueTracks.delete(song);
        cacheSkipped.delete(song);
      }
      cachePaused = false;
      scheduleCapacityCache();
    }
    recordRecent(currentTrack);
  }
  fillUpcomingTracks();
  syncVisualizer();
}

function onActiveAudio(event, handler) {
  for (const media of playbackElements) {
    media.addEventListener(event, () => { if (media === audio) handler(); });
  }
}

for (const media of playbackElements) {
  for (const event of ['play', 'playing', 'pause', 'ended', 'emptied', 'error']) {
    media.addEventListener(event, syncActivityClasses);
  }
  media.addEventListener('loadedmetadata', () => {
    const item=media===audio ? null : upcomingTracks.find(u=>u.media===media);
    const t=item?.track || (media===audio ? currentTrack : null);
    if (!t || t.local_id || !Number.isFinite(media.duration)) return;
    const song=item?.selected || playbackAttempt?.queueEntry || t;
    if (detectedPreview(song,t,media.duration) && !t.preview_only) {
      t.preview_only=true;
      const group=recordingByTrack.get(t);
      if(group) updateRecordingRow(group);
      if(item) retryUpcomingSource(media,true);
      else if(!playbackAttempt?.manual && playbackAttempt?.autoplay) {
        media.pause();
        retryPlayback(playbackAttempt,'preview');
      }
    } else if(!t.preview_only && durationSeconds(song.duration)>0 &&
        Math.abs(media.duration-durationSeconds(song.duration))<=6) t.full_checked=true;
  });
  media.addEventListener('ended', () => {
    updateRecommendationListening(media, true);
    if (media === crossfade?.outgoing) finishCrossfade();
  });
  for (const event of ['pause', 'seeking', 'waiting', 'emptied']) {
    media.addEventListener(event, () => interruptRecommendationListening(media));
  }
  media.addEventListener('emptied', () => listeningSessions.delete(media));
  media.addEventListener('timeupdate', () => updateRecommendationListening(media));
  media.addEventListener('canplay', updateCrossfade);
  media.addEventListener('progress', updateCrossfade);
  media.addEventListener('suspend', updateCrossfade);
  for (const event of ['waiting', 'stalled', 'emptied', 'canplaythrough']) {
    media.addEventListener(event, () => {
      const item = media !== audio && upcomingTracks.find(entry => entry.media === media);
      if (!item) return;
      if (event === 'emptied' && item.status === 'ready' && media.readyState === 0) retryUpcomingSource(media, true);
      else reportUpcomingTracks();
    });
  }
  media.addEventListener('error', () => { if (media !== audio) retryUpcomingSource(media); });
}
onActiveAudio('ended', () => {
  if (pauseTimer) {
    cancelPauseFade();
    syncPlayIcon(false);
  } else if (typeof consumeSleepOnTrackEnd === 'function' && consumeSleepOnTrackEnd()) {
    syncPlayIcon(false);
  } else if (!audio.loop) step(1, true);
});
onActiveAudio('play', () => { syncPlayIcon(true); updateMediaSessionPosition(); });
onActiveAudio('pause', () => {
  finishCrossfade();
  if (!audio.ended) stopUpcomingBlend();
  syncPlayIcon(false);
  updateMediaSessionPosition();
});
onActiveAudio('seeked', updateMediaSessionPosition);
onActiveAudio('ratechange', updateMediaSessionPosition);
onActiveAudio('seeking', () => { if (!crossfade?.manual) finishCrossfade(); stopUpcomingBlend(); });
onActiveAudio('ratechange', () => { if (!crossfade?.manual) finishCrossfade(); cancelUpcomingTrack(); });
onActiveAudio('error', () => { if (audio.error && playbackAttempt) retryPlayback(playbackAttempt); });
onActiveAudio('playing', markPlaying);
onActiveAudio('ended', syncVisualizer);
onActiveAudio('waiting', syncVisualizer);
onActiveAudio('emptied', syncVisualizer);
onActiveAudio('canplay', () => clearPlaybackLoadTimer(playbackAttempt));
onActiveAudio('loadeddata', () => clearPlaybackLoadTimer(playbackAttempt));

function syncPlayIcon(playing) {
  syncActivityClasses();
  $('.ic-play').toggleAttribute('hidden', playing);
  $('.ic-pause').toggleAttribute('hidden', !playing);
  if (navigator.mediaSession) navigator.mediaSession.playbackState = currentTrack ? (playing ? 'playing' : 'paused') : 'none';
  syncDesktopPlayback();
  syncVisualizer();
}

/* time + seek */
function updateDuration() {
  $('#durTime').textContent = fmt(audio.duration);
  if (playbackAttempt?.resumeAt > 0) {
    const resumeAt = playbackAttempt.resumeAt;
    playbackAttempt.resumeAt = 0;
    if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(resumeAt, Math.max(0, audio.duration - .25));
  }
  updateMediaSessionPosition();
}
onActiveAudio('loadedmetadata', updateDuration);
let urgentToken=null;
function updatePlaybackTime() {
  if (!audio.paused && audio.duration-audio.currentTime<=45 && currentToken && currentToken!==urgentToken) {
    urgentToken=currentToken;
    fillUpcomingTracks();
    const next=firstUpcomingTrack();
    if(next && !next.unavailable && !cachedQueueTracks.has(next.selected)){
      if(capacityJob?.cancelLookup && capacityJob.song!==next.selected)stopCapacityJob();
      scheduleCapacityCache();
    }
  }
  const d = audio.duration || 0, c = audio.currentTime || 0;
  $('#curTime').textContent = fmt(c);
  const p = d ? (c / d) * 100 : 0;
  $('#seekFill').style.width = p + '%';
  $('#seekKnob').style.left = p + '%';
  typeof drawSeekWaveform === 'function' && drawSeekWaveform(d ? c / d : 0);
  syncLyric(c);
}
onActiveAudio('timeupdate', () => { updatePlaybackTime(); updateCrossfade(); });
function fmt(s) { if (!isFinite(s)) return '0:00'; s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

function seekPlayback(time) {
  if (!Number.isFinite(audio.duration)) return;
  finishCrossfade();
  stopUpcomingBlend();
  audio.currentTime = time;
  syncLyric(audio.currentTime, true);
}

dragControl($('#seekTrack'), (ratio) => seekPlayback(ratio * audio.duration));
const volFill = $('#volFill');
dragControl($('#volTrack'), (ratio) => {
  volume = ratio;
  if (masterGain) masterGain.gain.setTargetAtTime(ratio, audioCtx.currentTime, 0.015);
  volFill.style.width = (ratio * 100) + '%';
});

function dragControl(track, onSet) {
  const handle = (e) => {
    const rect = track.getBoundingClientRect();
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    onSet(Math.min(1, Math.max(0, x / rect.width)));
  };
  let dragging = false;
  const down = (e) => { dragging = true; handle(e); e.preventDefault(); };
  track.addEventListener('mousedown', down);
  track.addEventListener('touchstart', down, { passive: false });
  window.addEventListener('mousemove', (e) => dragging && handle(e));
  window.addEventListener('touchmove', (e) => dragging && handle(e), { passive: false });
  window.addEventListener('mouseup', () => dragging = false);
  window.addEventListener('touchend', () => dragging = false);
}

/* visualizer */
const vizCanvas = $('#viz');
const vizCtx = vizCanvas.getContext('2d');
const vizKey = 'soundtrack.viz.enabled';
const vizStyleKey = 'soundtrack.viz.style';
const vizNames = {
  symmetric: '对称双翼', aurora: '极光双曲线', led: '复古 LED 格栅',
  lines: '极简星轨细线', off: '关闭节能'
};
const vizStyles = Object.keys(vizNames);
let vizStyle = 'symmetric';
try {
  const saved = localStorage.getItem(vizStyleKey);
  if (vizStyles.includes(saved)) vizStyle = saved;
  else if (localStorage.getItem(vizKey) === 'false') vizStyle = 'off';
} catch { /* Session only. */ }
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let vizVisible = false;
let vizTimer = null;
let vizPainted = false;
let vizScale = 0;
let vizGradient, auroraGradient;
const levels = new Float32Array(88);
const peaks = new Float32Array(levels.length);
const holds = new Uint8Array(levels.length);
const edges = new Float32Array(levels.length + 1);
let mappedBins = 0;

function nextVizStyle() {
  return vizStyles[(vizStyles.indexOf(vizStyle) + 1) % vizStyles.length];
}

function updateVizTitle() {
  vizCanvas.title = `频谱 · ${vizNames[vizStyle]}，点击切换至${vizNames[nextVizStyle()]}`;
  vizCanvas.setAttribute('aria-label', vizCanvas.title);
  vizCanvas.setAttribute('aria-pressed', String(vizStyle !== 'off'));
}
vizCanvas.setAttribute('role', 'button');
vizCanvas.tabIndex = 0;
updateVizTitle();
vizCanvas.addEventListener('click', () => {
  vizStyle = nextVizStyle();
  try {
    localStorage.setItem(vizStyleKey, vizStyle);
    localStorage.setItem(vizKey, String(vizStyle !== 'off'));
  } catch { /* Session only. */ }
  updateVizTitle();
  syncVisualizer();
  toast('频谱 · ' + vizNames[vizStyle]);
});
vizCanvas.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) vizCanvas.click();
});

let resizeTimer = null;
window.addEventListener('resize', () => {
  if (resizeTimer === null) {
    document.body.classList.add('is-resizing');
    syncVisualizer();
  }
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    resizeTimer = null;
    document.body.classList.remove('is-resizing');
    syncStageFluid();
    syncVisualizer();
    if (typeof drawSeekWaveform === 'function') {
      drawSeekWaveform(audio.duration ? audio.currentTime / audio.duration : 0, true);
    }
  }, 180);
});

function syncVisualizer() {
  // Keep the last frame while the window is changing size.
  if (document.body.classList.contains('is-resizing')) {
    clearTimeout(vizTimer);
    vizTimer = null;
    return;
  }
  const active = vizStyle !== 'off' && vizCtx && analyser && vizVisible && !document.hidden && !reducedMotion.matches &&
    !audio.paused && !audio.ended && audio.readyState >= 3;
  if (!active) {
    if (vizTimer !== null) {
      clearTimeout(vizTimer);
      vizTimer = null;
    }
    if (vizPainted) {
      vizCtx.clearRect(0, 0, 220, 44);
      levels.fill(0);
      peaks.fill(0);
      holds.fill(0);
      vizPainted = false;
    }
    return;
  }
  if (vizTimer !== null) return;
  renderVisualizer();
  vizTimer = setTimeout(() => {
    vizTimer = null;
    syncVisualizer();
  }, searchES ? 100 : 66);
}

function sampleVizBands() {
  analyser.getByteFrequencyData(vizData);
  if (mappedBins !== vizData.length) {
    mappedBins = vizData.length;
    // Log spacing with a low-end offset to spread out the first few FFT bins.
    const limit = (mappedBins - 1) * 0.72;
    for (let i = 0; i < edges.length; i++) {
      edges[i] = 8 * Math.expm1(Math.log1p(limit / 8) * i / levels.length);
    }
  }
  for (let i = 0; i < levels.length; i++) {
    const start = Math.floor(edges[i]);
    const end = Math.max(start + 1, Math.floor(edges[i + 1]));
    let power = 0;
    for (let j = start; j < end; j++) power += vizData[j] ** 2;
    let amplitude = Math.sqrt(power / (end - start));
    if (edges[i + 1] - edges[i] < 1 && start + 1 < mappedBins) {
      amplitude += (vizData[start + 1] - amplitude) * (edges[i] - start);
    }
    const gain = 0.86 + 0.68 * i / levels.length;
    const target = Math.min(1, (amplitude / 255) ** 0.78 * gain);
    levels[i] += (target - levels[i]) * (target > levels[i] ? 0.62 : 0.26);
    if (levels[i] >= peaks[i]) {
      peaks[i] = levels[i];
      holds[i] = 4;
    } else if (holds[i]) holds[i]--;
    else peaks[i] = Math.max(levels[i], peaks[i] - 0.035);
  }
}

function drawSymmetric(ctx) {
  ctx.beginPath();
  for (let i = -21; i <= 21; i++) {
    const half = 1.6 + levels[Math.abs(i) * 4] * 16;
    ctx.roundRect(108.4 + i * 5, 22 - half, 3.2, half * 2, 1.6);
  }
  ctx.fill();
  ctx.beginPath();
  for (let i = -21; i <= 21; i++) {
    const y = 4 + peaks[Math.abs(i) * 4] * 16;
    const x = 108.5 + i * 5;
    ctx.roundRect(x, 21.4 - y, 3, 1.2, 0.6);
    ctx.roundRect(x, 21.4 + y, 3, 1.2, 0.6);
  }
  ctx.fill();
  ctx.fillStyle = 'rgba(255,244,217,.52)';
  ctx.fill();
}

function drawAurora(ctx) {
  ctx.strokeStyle = ctx.fillStyle = auroraGradient;
  ctx.lineWidth = 1.2;
  for (let layer = 0; layer < 3; layer++) {
    ctx.beginPath();
    for (let sign = -1; sign <= 1; sign += 2) {
      ctx.moveTo(0, 22);
      let y = 22;
      for (let i = 1; i <= 22; i++) {
        const k = (i - 1) * 4 + layer;
        const energy = (levels[k] + levels[k + 1]) / 2;
        const next = 22 + sign * (2 + energy * (18 - layer * 4));
        const mid = i * 10 - 5;
        ctx.bezierCurveTo(mid, y, mid, next, i * 10, next);
        y = next;
      }
      ctx.lineTo(220, 22);
    }
    ctx.globalAlpha = 0.12;
    ctx.fill();
    ctx.globalAlpha = 0.8 - layer * 0.18;
    ctx.stroke();
  }
}

function drawLed(ctx) {
  for (let pass = 0; pass < 3; pass++) {
    ctx.beginPath();
    for (let i = 0; i < 32; i++) {
      const k = Math.floor(i * levels.length / 32);
      const peak = Math.round(peaks[k] * 9);
      const first = pass === 2 ? peak : 0;
      const last = pass === 0 ? 9 : pass === 1 ? Math.round(levels[k] * 9) : peak;
      for (let row = first; row <= last; row++) {
        ctx.roundRect(2 + i * 6.8, 39 - row * 4, 5.2, 2.6, 0.9);
      }
    }
    ctx.globalAlpha = pass === 0 ? 0.1 : pass === 1 ? 0.78 : 1;
    ctx.fill();
  }
}

function drawLines(ctx) {
  ctx.strokeStyle = vizGradient;
  ctx.lineWidth = 0.8;
  ctx.globalAlpha = 0.48;
  ctx.beginPath();
  for (let i = 0; i < levels.length; i++) {
    const x = 1.25 + i * 2.5;
    ctx.moveTo(x, 42);
    ctx.lineTo(x, 39 - levels[i] * 36);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.beginPath();
  for (let i = 0; i < levels.length; i++) {
    const x = 1.25 + i * 2.5, y = 39 - levels[i] * 36;
    ctx.moveTo(x + 1, y);
    ctx.arc(x, y, 1, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.fillStyle = 'rgba(255,250,234,.45)';
  ctx.fill();
}

const vizDraw = { symmetric: drawSymmetric, aurora: drawAurora, led: drawLed, lines: drawLines };

function renderVisualizer() {
  const ctx = vizCtx;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  if (vizScale !== scale) {
    vizScale = scale;
    vizCanvas.width = 220 * scale;
    vizCanvas.height = 44 * scale;
    ctx.setTransform(vizCanvas.width / 220, 0, 0, vizCanvas.height / 44, 0, 0);
    vizGradient = ctx.createLinearGradient(0, 0, 220, 0);
    vizGradient.addColorStop(0, '#FFB46B');
    vizGradient.addColorStop(0.5, '#FF6B9D');
    vizGradient.addColorStop(1, '#B69AFF');
    auroraGradient = ctx.createLinearGradient(0, 0, 220, 0);
    auroraGradient.addColorStop(0, '#FFB46B00');
    auroraGradient.addColorStop(0.15, '#FFB46B');
    auroraGradient.addColorStop(0.5, '#FF6B9D');
    auroraGradient.addColorStop(0.85, '#B69AFF');
    auroraGradient.addColorStop(1, '#B69AFF00');
  }
  ctx.clearRect(0, 0, 220, 44);
  vizPainted = true;
  sampleVizBands();
  ctx.fillStyle = vizGradient;
  vizDraw[vizStyle](ctx);
  ctx.globalAlpha = 1;
}

new IntersectionObserver(([entry]) => {
  vizVisible = entry.isIntersecting;
  syncVisualizer();
}).observe(vizCanvas);
document.addEventListener('visibilitychange', syncVisualizer);
document.addEventListener('visibilitychange', syncActivityClasses);
syncActivityClasses();
reducedMotion.addEventListener('change', syncVisualizer);

/* ------------------------------------------------------------------ */
/* downloads                                                           */
/* ------------------------------------------------------------------ */
let dlCount = 0;
const fab = document.createElement('button');
fab.className = 'dl-fab'; fab.title = '下载列表';
fab.innerHTML = `${ICON_DL}<span class="badge">0</span>`;
fab.onclick = () => {
  typeof closeComments === 'function' && closeComments();
  $('#dlDrawer').classList.toggle('open');
  setLyricsOpen(false);
  setQueueOpen(false);
};
document.body.appendChild(fab);
$('#dlClose').onclick = () => $('#dlDrawer').classList.remove('open');

async function startDownload(token, btn) {
  const t = tracks.get(token);
  if (!t) return;
  if (btn) btn.classList.add('busy');
  try {
    const res = await fetch('/api/download', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    }).then(r => r.json());
    if (res.error) { toast(res.error); if (btn) btn.classList.remove('busy'); return; }
    const item = addDlItem(t);
    trackDownload(res.download_id, item, btn);
  } catch {
    toast('下载启动失败'); if (btn) btn.classList.remove('busy');
  }
}

function addDlItem(t) {
  const list = $('#dlList');
  const empty = list.querySelector('.dl-empty'); if (empty) empty.remove();
  const li = document.createElement('li');
  li.className = 'dl-item';
  li.innerHTML = `
    <div class="dl-name">${esc(t.song_name)} · ${esc(t.singers)}</div>
    <div class="dl-bar"><i></i></div>
    <div class="dl-stat"><span class="prog">准备中…</span><span class="s"></span></div>`;
  list.prepend(li);
  dlCount++; fab.classList.add('has'); fab.querySelector('.badge').textContent = dlCount;
  return li;
}

function trackDownload(id, item, btn) {
  const es = new EventSource(`/api/download/${id}/progress`);
  es.addEventListener('progress', (ev) => {
    const d = JSON.parse(ev.data);
    const bar = item.querySelector('.dl-bar i');
    const prog = item.querySelector('.prog');
    const s = item.querySelector('.s');
    if (d.status === 'error') {
      item.classList.add('error'); prog.textContent = '失败';
      s.textContent = (d.message || '').slice(0, 24);
      es.close(); if (btn) btn.classList.remove('busy'); return;
    }
    const total = d.total || 0, done = d.downloaded || 0;
    const pct = total ? Math.min(100, done / total * 100) : 0;
    bar.style.width = (total ? pct : 8) + '%';
    prog.textContent = mb(done) + (total ? ' / ' + mb(total) : '');
    if (d.status === 'downloading' && d.speed) s.textContent = mb(d.speed) + '/s';
    if (d.status === 'done') {
      item.classList.add('done');
      bar.style.width = '100%';
      prog.textContent = mb(d.total || done);
      s.textContent = '完成';
      const a = document.createElement('a');
      a.className = 'dl-save'; a.href = `/api/file/${id}`; a.textContent = '↓ 保存到本地';
      a.setAttribute('download', '');
      item.appendChild(a);
      const collect = document.createElement('button');
      collect.className = 'dl-collect'; collect.type = 'button'; collect.textContent = '收藏到歌单';
      collect.onclick = () => collectCompletedDownload(id, collect);
      item.appendChild(collect);
      es.close(); if (btn) btn.classList.remove('busy');
      toast('下载完成：' + (d.name || ''));
    }
  });
  es.onerror = () => { es.close(); if (btn) btn.classList.remove('busy'); };
}
function mb(b) { return (b / 1048576).toFixed(1) + 'MB'; }

/* ------------------------------------------------------------------ */
/* misc                                                                */
/* ------------------------------------------------------------------ */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, button, summary, select')) return;
  if (e.code === 'Space') { e.preventDefault(); $('#playBtn').click(); }
  if (e.code === 'ArrowRight' && e.altKey) step(1);
  if (e.code === 'ArrowLeft' && e.altKey) step(-1);
});

function reportCapacityCache() {
  const songs = playbackQueue?.songs || [];
  const count = songs.filter(song => song.local_id || cachedQueueTracks.has(song)).length;
  const status = $('#queuePreloadStatus');
  const label = songs.length ? `已就绪 ${count} / ${songs.length} 首` : '';
  if (status.textContent !== label) status.textContent = label;
  updateQueueBadges();
  if (typeof notifyDailyQueueChange === 'function') notifyDailyQueueChange();
}

function stopCapacityJob() {
  clearTimeout(capacityTimer);
  capacityTimer = null;
  capacityJob?.cancelLookup?.();
  capacityJob?.controller.abort();
  capacityJob = null;
}

function resetCapacityCache() {
  stopCapacityJob();
  cachedQueueTracks.clear();
  cacheSkipped.clear();
  cachePriority.clear();
  cachePaused = false;
}

function scheduleCapacityCache(delay = 0) {
  if (cachePaused || capacityTimer !== null || !playbackQueue?.songs.length) return;
  capacityTimer = setTimeout(() => {
    capacityTimer = null;
    pumpCapacityCache();
  }, delay);
}

async function checkQueueCache(tokens, signal) {
  const response = await fetch('/api/cache/check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ tokens })
  });
  if (!response.ok) throw new Error('cache check');
  return response.json();
}

async function verifyQueueCache(job) {
  const entries = [...cachedQueueTracks];
  for (let i = 0; i < entries.length; i += 100) {
    const batch = entries.slice(i, i + 100);
    const state = await checkQueueCache(batch.map(([, track]) => track.token), job.controller.signal);
    if (job !== capacityJob) return;
    const confirmed = new Set(state.cached);
    for (const [song, track] of batch) {
      if (!confirmed.has(track.token) && cachedQueueTracks.get(song) === track) {
        cachedQueueTracks.delete(song);
        // Avoid immediately re-downloading an LRU victim at the capacity boundary.
        cacheSkipped.add(song);
      }
    }
  }
}

function resolveCacheTrack(job) {
  return new Promise(resolve => {
    const finish = track => {
      job.cancelLookup?.();
      job.cancelLookup = null;
      resolve(track);
    };
    job.controller.signal.addEventListener('abort', () => finish(null), { once: true });
    job.cancelLookup = lookupQueuedTrack(job.song, finish, () => finish(null), finish);
  });
}

async function pumpCapacityCache() {
  const state = playbackQueue;
  if (capacityJob || cachePaused || !state?.songs.length) return;
  const cursor = Math.max(0, state.index);
  const priority = [...cachePriority].filter(song => state.songs.includes(song));
  const imminent=firstUpcomingTrack();
  const urgent=imminent && !imminent.unavailable && audio.duration-audio.currentTime<=45 ? [imminent.selected] : [];
  const order = [...urgent,...priority.filter(song => state.choices.has(song)), ...priority,
    ...state.songs.slice(cursor), ...state.songs.slice(0, cursor)];
  const song = order.find(entry => !entry.local_id && !cachedQueueTracks.has(entry) &&
    !cacheSkipped.has(entry) && entry !== state.pending &&
    !upcomingTracks.some(item => item.selected === entry && item.unavailable));
  if (!song) return;
  const warm = upcomingTracks.find(item => item.selected === song);
  // loadUpcomingSource or markUpcomingUnavailable resumes the pump after this lookup.
  if (warm && !warm.track) return;
  const job = capacityJob = { song, controller: new AbortController() };
  if (typeof notifyDailyQueueChange === 'function') notifyDailyQueueChange();
  const { signal } = job.controller;
  const active = () => capacityJob === job && playbackQueue === state && state.songs.includes(song);
  let next = true;
  try {
    job.track = (song === state.current && currentTrack) || warm?.track || findQueuedTrack(song);
    const before = await checkQueueCache(job.track ? [job.track.token] : [], signal);
    if (!active()) return;
    const full = before.used_bytes >= before.max_mb * 1048576 * 0.95;
    if (full && !(cachePriority.has(song) && state.choices.has(song)) && !before.cached.length && !before.pending.length) {
      next = false;
      return;
    }
    if (!job.track) {
      reportCapacityCache();
      job.track = await resolveCacheTrack(job);
      if (!active()) return;
    }
    const track = job.track;
    if (!track?.token) {
      cacheSkipped.add(song);
      return;
    }
    state.discovered.set(song, track);
    recordTrackKnownSources(song, [recordingSourceName(track)]);
    refreshQueueSourceCount(song);
    reportCapacityCache();
    let result = before;
    if (!before.cached.includes(track.token) && !before.pending.includes(track.token)) {
      const response = await fetch(`/api/stream/${encodeURIComponent(track.token)}/cache`, { method: 'POST', signal });
      if (!active()) return;
      if (!response.ok || response.status === 204) {
        cacheSkipped.add(song);
        return;
      }
      result = await checkQueueCache([track.token], signal);
    }
    while (active() && result.pending.includes(track.token)) {
      await new Promise(resolve => setTimeout(resolve, 650));
      if (!active()) return;
      result = await checkQueueCache([track.token], signal);
    }
    if (!active()) return;
    if (result.cached.includes(track.token)) {
      cachedQueueTracks.set(song, track);
      if (result.item_count <= before.item_count && !before.cached.length) await verifyQueueCache(job);
    } else cacheSkipped.add(song);
  } catch {
    if (active()) cacheSkipped.add(song);
  } finally {
    if (capacityJob === job) {
      capacityJob = null;
      cachePriority.delete(song);
      reportCapacityCache();
      if (next) scheduleCapacityCache(40);
    }
  }
}

function initAudioCache() {
  const panel = $('#queuePanel');
  const toggle = $('#persistentCacheToggle');
  const limit = $('#persistentCacheLimit');
  const status = $('#persistentCacheStatus');
  const clear = $('#clearAudioCacheBtn');
  if (!panel || !toggle || !limit || !status || !clear) return;
  let busy = false;
  let refreshing = false;
  let revision = 0;
  let last;

  function render(state) {
    toggle.checked = state.enabled;
    limit.value = String(state.max_mb);
    const mb = state.used_bytes / 1048576;
    const used = mb > 0 && mb < 0.1 ? '<0.1' : mb.toFixed(1);
    const usage = `${used} MB / ${limit.selectedOptions[0].textContent} · ${state.item_count} 首`;
    const pending = state.pending_delete_count ? ` · ${state.pending_delete_count} 个文件待释放` : '';
    status.textContent = (state.enabled ? '' : '退出时自动清理 · ') + usage + pending;
  }

  async function sync(action = 'settings', changes = null) {
    if (busy || (refreshing && !changes)) return;
    refreshing = !changes;
    const id = ++revision;
    const controls = [toggle, limit, clear];
    if (changes) {
      busy = true;
      controls.forEach(control => { control.disabled = true; });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const options = { cache: 'no-store', signal: controller.signal };
      if (changes) {
        options.method = 'POST';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(changes);
      }
      const response = await fetch('/api/cache/' + action, options);
      if (!response.ok) throw new Error();
      const state = await response.json();
      if (id !== revision) return;
      render(state);
      last = state;
      if (changes) {
        if (action === 'clear') {
          resetCapacityCache();
          cachePaused = true;
        } else {
          stopCapacityJob();
          const job = capacityJob = { controller: new AbortController() };
          try { await verifyQueueCache(job); }
          finally {
            if (job === capacityJob) {
              capacityJob = null;
              cachePaused = false;
              cacheSkipped.clear();
              scheduleCapacityCache();
            }
          }
        }
        reportCapacityCache();
        const message = action === 'clear' ? '已清理缓存' :
          state.enabled ? '已更新缓存设置' : '已保存设置，退出时自动清理';
        toast(message + (state.pending_delete_count ? '，占用中的文件将在释放后删除' : ''));
      }
    } catch {
      if (id !== revision) return;
      if (action === 'clear') {
        cachePaused = false;
        scheduleCapacityCache();
      }
      if (last) render(last);
      status.textContent = '暂时无法同步缓存设置，播放不受影响';
      if (changes) toast('缓存操作未确认，请稍后重试');
    } finally {
      clearTimeout(timer);
      if (id === revision) {
        busy = false;
        refreshing = false;
        controls.forEach(control => { control.disabled = control !== limit && !last; });
      }
    }
  }

  toggle.addEventListener('change', () => {
    sync('settings', { enabled: toggle.checked });
  });
  limit.addEventListener('change', () => sync('settings', { max_mb: Number(limit.value) }));
  clear.addEventListener('click', () => {
    stopCapacityJob();
    cachePaused = true;
    sync('clear', {});
  });
  let refreshTimer = null;
  const refreshOpen = () => {
    if (!document.hidden && panel.classList.contains('open')) {
      if (refreshTimer !== null) return;
      sync();
      refreshTimer = setInterval(() => sync(), 5000);
    } else if (refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  };
  new MutationObserver(refreshOpen).observe(panel, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', refreshOpen);
  sync();
  refreshOpen();
}

initLibrary();
initLocalLibrary();
initLibraryBackup();
initQueuePanel();
initAudioCache();
initLyrics();
initVinylStage();
initRecommendations();
loadSources().catch(() => setStatus(false, '无法加载音源，请刷新页面重试'));
