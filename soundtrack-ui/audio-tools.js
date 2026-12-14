'use strict';

/* 10-band Graphic EQ + Sleep Timer (with smooth fade-out) */

const EQ_STORAGE_KEY = 'soundtrack.eq.v1';
const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_LABELS = ['31', '62', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];
const EQ_PRESETS = {
  flat:      { name: '原声平坦', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  pop:       { name: '流行',     gains: [-1, 1, 3, 3, 1, -1, 0, 2, 3, 2] },
  rock:      { name: '摇滚',     gains: [4, 3, 1, -1, -2, 0, 2, 4, 5, 4] },
  vocal:     { name: '人声增强', gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
  bass:      { name: '低音增强', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  classical: { name: '古典现场', gains: [3, 2, 0, 0, 0, 0, -1, 1, 2, 3] },
  night:     { name: '深夜护耳', gains: [-3, -2, 0, 1, 2, 1, 0, -2, -3, -4] }
};

let eqState = {
  enabled: false,
  preset: 'flat',
  gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  deviceId: 'default',
  byDevice: {}
};

function clampEqGain(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(-12, Math.min(12, Math.round(num * 2) / 2));
}

function normalizeEqGains(gains) {
  return EQ_FREQS.map((_, i) => clampEqGain(Array.isArray(gains) ? gains[i] : 0));
}

function loadEqState() {
  try {
    const saved = JSON.parse(localStorage.getItem(EQ_STORAGE_KEY));
    if (saved && typeof saved === 'object') {
      eqState.enabled = Boolean(saved.enabled);
      eqState.preset = typeof saved.preset === 'string' ? saved.preset : 'custom';
      eqState.gains = normalizeEqGains(saved.gains);
      eqState.deviceId = typeof saved.deviceId === 'string' && saved.deviceId ? saved.deviceId : 'default';
      eqState.byDevice = saved.byDevice && typeof saved.byDevice === 'object' ? saved.byDevice : {};
    }
  } catch { /* Optional storage fallback. */ }
}

function saveEqState() {
  try {
    if (eqState.deviceId) {
      eqState.byDevice[eqState.deviceId] = {
        enabled: eqState.enabled,
        preset: eqState.preset,
        gains: [...eqState.gains]
      };
    }
    localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(eqState));
  } catch { /* Optional storage fallback. */ }
}

function getEqConfig() {
  return { enabled: eqState.enabled, gains: [...eqState.gains] };
}

function switchEqDeviceProfile(deviceId) {
  const key = deviceId || 'default';
  eqState.deviceId = key;
  const saved = eqState.byDevice?.[key];
  if (saved && typeof saved === 'object') {
    eqState.enabled = Boolean(saved.enabled);
    eqState.preset = typeof saved.preset === 'string' ? saved.preset : 'custom';
    eqState.gains = normalizeEqGains(saved.gains);
  }
  syncEqAudioAndUi(false);
}

function syncEqAudioAndUi(persist = true) {
  if (persist) saveEqState();
  if (typeof applyEqBands === 'function') applyEqBands(eqState.enabled, eqState.gains);
  const btn = $('#eqToggleBtn');
  if (btn) {
    btn.classList.toggle('on', eqState.enabled);
    btn.setAttribute('aria-pressed', String(eqState.enabled));
    const label = eqState.enabled ? (EQ_PRESETS[eqState.preset]?.name || '自定义') : '关闭';
    btn.title = `10 段均衡器 · ${label}`;
  }
  const toggle = $('#eqEnableToggle');
  if (toggle) toggle.checked = eqState.enabled;
  const status = $('#eqStatusText');
  if (status) {
    status.textContent = eqState.enabled
      ? `已开启 · ${EQ_PRESETS[eqState.preset]?.name || '自定义曲线'}`
      : '已关闭 · 原声直通 (0 dB)';
  }
  const sliders = document.querySelectorAll('#eqBands input[type="range"]');
  sliders.forEach((input, index) => {
    input.value = String(eqState.gains[index]);
    input.disabled = !eqState.enabled;
    const val = input.closest('.eq-band')?.querySelector('.eq-db');
    if (val) {
      const g = eqState.gains[index];
      val.textContent = g > 0 ? `+${g}` : String(g);
    }
  });
  document.querySelectorAll('#eqPresets button[data-eq-preset]').forEach(button => {
    const active = eqState.enabled && button.dataset.eqPreset === eqState.preset;
    button.setAttribute('aria-pressed', String(active));
  });
}

function initEqualizer() {
  loadEqState();
  const dialog = $('#eqDialog');
  const btn = $('#eqToggleBtn');
  const bandsBox = $('#eqBands');
  const presetsBox = $('#eqPresets');
  if (!dialog || !btn || !bandsBox || !presetsBox) return;

  presetsBox.replaceChildren(...Object.entries(EQ_PRESETS).map(([id, preset]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'playlist-action eq-preset-btn';
    b.dataset.eqPreset = id;
    b.textContent = preset.name;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => {
      eqState.enabled = id !== 'flat' || eqState.enabled;
      eqState.preset = id;
      eqState.gains = [...preset.gains];
      syncEqAudioAndUi(true);
    };
    return b;
  }));

  bandsBox.replaceChildren(...EQ_FREQS.map((freq, index) => {
    const col = document.createElement('div');
    col.className = 'eq-band';
    col.innerHTML = `<span class="eq-db">0</span><div class="eq-slider-wrap"><input type="range" min="-12" max="12" step="0.5" value="0" aria-label="${EQ_LABELS[index]} Hz"></div><span class="eq-freq">${EQ_LABELS[index]}</span>`;
    const input = col.querySelector('input');
    input.addEventListener('input', () => {
      eqState.enabled = true;
      eqState.preset = 'custom';
      eqState.gains[index] = clampEqGain(input.value);
      syncEqAudioAndUi(true);
    });
    return col;
  }));

  $('#eqEnableToggle').onchange = event => {
    eqState.enabled = Boolean(event.target.checked);
    syncEqAudioAndUi(true);
  };
  $('#eqResetBtn').onclick = () => {
    eqState.preset = 'flat';
    eqState.gains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    syncEqAudioAndUi(true);
  };
  btn.onclick = () => {
    syncEqAudioAndUi(false);
    dialog.showModal();
  };
  syncEqAudioAndUi(false);
}

/* ---------- Sleep Timer ---------- */
const SLEEP_FADE_SECONDS = 8;
let sleepMode = 'off'; // 'off' | 'countdown' | 'track'
let sleepEndAt = 0;
let sleepInterval = 0;
let sleepFading = false;

function isSleepTrackEndPending() {
  return sleepMode === 'track';
}

function formatSleepRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updateSleepUi() {
  const btn = $('#sleepTimerBtn');
  const label = $('#sleepTimerLabel');
  const status = $('#sleepStatusText');
  const cancelBtn = $('#sleepCancelBtn');
  if (sleepMode === 'off') {
    if (btn) {
      btn.classList.remove('on');
      btn.title = '睡眠定时器';
    }
    if (label) { label.textContent = ''; label.hidden = true; }
    if (status) status.textContent = '未开启定时停止';
    if (cancelBtn) cancelBtn.disabled = true;
  } else if (sleepMode === 'track') {
    if (btn) {
      btn.classList.add('on');
      btn.title = '睡眠定时：播完当前曲目后停止';
    }
    if (label) { label.textContent = '本曲'; label.hidden = false; }
    if (status) status.textContent = '已开启 · 将在当前曲目播完后停止播放';
    if (cancelBtn) cancelBtn.disabled = false;
  } else {
    const left = Math.max(0, sleepEndAt - Date.now());
    const text = formatSleepRemaining(left);
    if (btn) {
      btn.classList.add('on');
      btn.title = `睡眠定时剩余 ${text}（结束前 ${SLEEP_FADE_SECONDS} 秒渐弱淡出）`;
    }
    if (label) { label.textContent = text; label.hidden = false; }
    if (status) status.textContent = `倒计时剩余 ${text}${sleepFading ? ' · 正在渐弱淡出…' : ''}`;
    if (cancelBtn) cancelBtn.disabled = false;
  }
  document.querySelectorAll('#sleepPresets button[data-sleep-min]').forEach(button => {
    const m = button.dataset.sleepMin;
    const active = (m === 'track' && sleepMode === 'track') || (m === 'off' && sleepMode === 'off');
    button.setAttribute('aria-pressed', String(active));
  });
}

function cancelSleepTimer(silent = false) {
  if (sleepInterval) {
    clearInterval(sleepInterval);
    sleepInterval = 0;
  }
  sleepMode = 'off';
  sleepEndAt = 0;
  sleepFading = false;
  if (typeof setSleepFadeGain === 'function') setSleepFadeGain(1, 0);
  updateSleepUi();
  if (!silent) toast('已关闭睡眠定时器');
}

function finishSleepTimer() {
  if (sleepInterval) {
    clearInterval(sleepInterval);
    sleepInterval = 0;
  }
  sleepMode = 'off';
  sleepEndAt = 0;
  sleepFading = false;
  if (typeof pausePlayback === 'function' && currentTrack && !audio.paused) {
    pausePlayback();
  }
  setTimeout(() => {
    if (typeof setSleepFadeGain === 'function') setSleepFadeGain(1, 0);
  }, 300);
  updateSleepUi();
  toast('睡眠定时已到，已暂停播放');
}

function startSleepCountdown(minutes) {
  const mins = Math.max(1, Math.min(180, Math.round(Number(minutes) || 0)));
  if (!mins) return;
  cancelSleepTimer(true);
  sleepMode = 'countdown';
  sleepEndAt = Date.now() + mins * 60 * 1000;
  sleepFading = false;
  if (typeof setSleepFadeGain === 'function') setSleepFadeGain(1, 0);
  sleepInterval = setInterval(() => {
    const leftMs = sleepEndAt - Date.now();
    if (leftMs <= 0) {
      finishSleepTimer();
      return;
    }
    if (!sleepFading && leftMs <= SLEEP_FADE_SECONDS * 1000 && !audio.paused) {
      sleepFading = true;
      if (typeof setSleepFadeGain === 'function') setSleepFadeGain(0, leftMs / 1000);
    }
    updateSleepUi();
  }, 1000);
  updateSleepUi();
  toast(`已设定 ${mins} 分钟后渐弱停止播放`);
}

function startSleepAfterCurrentTrack() {
  cancelSleepTimer(true);
  sleepMode = 'track';
  if (typeof syncAudioRepeat === 'function') syncAudioRepeat();
  updateSleepUi();
  toast('将在播完当前这首歌后停止播放');
}

function consumeSleepOnTrackEnd() {
  if (sleepMode !== 'track') return false;
  sleepMode = 'off';
  updateSleepUi();
  toast('当前曲目已播完，睡眠定时已停止播放');
  return true;
}

function initSleepTimer() {
  const dialog = $('#sleepDialog');
  const btn = $('#sleepTimerBtn');
  if (!dialog || !btn) return;
  btn.onclick = () => {
    updateSleepUi();
    dialog.showModal();
  };
  document.querySelectorAll('#sleepPresets button[data-sleep-min]').forEach(button => {
    button.onclick = () => {
      const val = button.dataset.sleepMin;
      if (val === 'off') cancelSleepTimer();
      else if (val === 'track') startSleepAfterCurrentTrack();
      else startSleepCountdown(Number(val));
      dialog.close();
    };
  });
  const customInput = $('#sleepCustomMinutes');
  const applyCustom = () => {
    const val = Number(customInput.value);
    if (!Number.isFinite(val) || val < 1 || val > 180) {
      toast('请输入 1 到 180 之间的分钟数');
      return;
    }
    startSleepCountdown(val);
    customInput.value = '';
    dialog.close();
  };
  $('#sleepCustomApply').onclick = applyCustom;
  customInput.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) applyCustom();
  };
  $('#sleepCancelBtn').onclick = () => {
    cancelSleepTimer();
    dialog.close();
  };
  updateSleepUi();
}

/* ---------- Audio Output Device Selection + Waveform Seekbar ---------- */
const AUDIO_OUTPUT_KEY = 'soundtrack.audioOutput.v1';
const WAVEFORM_ENABLED_KEY = 'soundtrack.waveform.enabled';
let selectedOutputDevice = 'default';
let waveformEnabled = true;
let waveformPeaks = null;
let waveformTrackKey = '';
let waveformLastRatio = -1;

function loadAudioExtrasPrefs() {
  try {
    const dev = localStorage.getItem(AUDIO_OUTPUT_KEY);
    if (typeof dev === 'string' && dev) selectedOutputDevice = dev;
    const wf = localStorage.getItem(WAVEFORM_ENABLED_KEY);
    if (wf === 'false') waveformEnabled = false;
  } catch { /* Optional storage fallback. */ }
}

async function applyAudioOutputDevice(deviceId, notify = false) {
  const target = deviceId || 'default';
  selectedOutputDevice = target;
  try { localStorage.setItem(AUDIO_OUTPUT_KEY, target); } catch {}
  let applied = false;
  if (typeof playbackElements !== 'undefined') {
    for (const media of playbackElements) {
      if (typeof media.setSinkId === 'function') {
        try {
          await media.setSinkId(target === 'default' ? '' : target);
          applied = true;
        } catch { /* Device may no longer exist. */ }
      }
    }
  }
  if (typeof audioCtx !== 'undefined' && audioCtx && typeof audioCtx.setSinkId === 'function') {
    try {
      await audioCtx.setSinkId(target === 'default' ? '' : target);
      applied = true;
    } catch { /* Ignore unsupported context sink switch. */ }
  }
  switchEqDeviceProfile(target);
  if (notify) toast(applied ? '已切换音频输出设备并同步设备 EQ 曲线' : '当前环境暂不支持切换输出设备');
}

async function refreshAudioOutputDevices() {
  const select = $('#audioOutputSelect');
  const note = $('#audioOutputNote');
  if (!select) return;
  if (!navigator.mediaDevices?.enumerateDevices) {
    select.disabled = true;
    if (note) note.textContent = '当前浏览器环境不支持枚举输出设备';
    return;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter(d => d.kind === 'audiooutput');
    select.replaceChildren();
    const defOpt = document.createElement('option');
    defOpt.value = 'default';
    defOpt.textContent = '系统默认输出设备';
    select.appendChild(defOpt);
    let idx = 1;
    for (const dev of outputs) {
      if (!dev.deviceId || dev.deviceId === 'default' || dev.deviceId === 'communications') continue;
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `音频输出设备 ${idx++}`;
      select.appendChild(opt);
    }
    const hasSaved = [...select.options].some(o => o.value === selectedOutputDevice);
    select.value = hasSaved ? selectedOutputDevice : 'default';
    select.disabled = false;
    if (note) note.textContent = `已识别 ${Math.max(1, select.options.length - 1)} 个输出设备 · 自动按设备记忆 EQ 曲线`;
  } catch {
    if (note) note.textContent = '无法读取音频设备列表';
  }
}

function generateDeterministicWave(seedStr, bins = 64) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = [];
  for (let i = 0; i < bins; i++) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    const raw = ((h >>> 0) % 1000) / 1000;
    const arch = 0.55 + 0.45 * Math.sin((i / (bins - 1)) * Math.PI);
    const prev = i ? out[i - 1] : 0.45;
    out.push(Math.max(0.18, Math.min(0.96, prev * 0.35 + (0.22 + raw * 0.72) * arch * 0.65)));
  }
  return out;
}

function syncWaveformToggleUi() {
  const track = $('#seekTrack');
  const toggle = $('#waveformToggle');
  if (track) track.classList.toggle('has-waveform', waveformEnabled);
  if (toggle) toggle.checked = waveformEnabled;
  if (waveformEnabled) drawSeekWaveform(waveformLastRatio >= 0 ? waveformLastRatio : 0, true);
}

let waveformGrad = null;

function drawSeekWaveform(ratio, force = false) {
  waveformLastRatio = ratio;
  if (!waveformEnabled || document.hidden || document.body.classList.contains('is-resizing')) return;
  const canvas = $('#seekWave');
  if (!canvas || !waveformPeaks?.length) return;
  if (!force && Math.abs(ratio - (canvas._lastDrawn ?? -1)) < 0.002) return;
  canvas._lastDrawn = ratio;
  const w = canvas.width || 320;
  const h = canvas.height || 24;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  if (!waveformGrad) {
    waveformGrad = ctx.createLinearGradient(0, 0, w, 0);
    waveformGrad.addColorStop(0, '#FFB46B');
    waveformGrad.addColorStop(1, '#FF6B9D');
  }
  ctx.clearRect(0, 0, w, h);
  const count = waveformPeaks.length;
  const gap = 2;
  const barW = Math.max(2, (w - gap * (count - 1)) / count);
  const playedX = Math.max(0, Math.min(1, ratio)) * w;
  for (let i = 0; i < count; i++) {
    const x = i * (barW + gap);
    const barH = Math.max(3, Math.round(waveformPeaks[i] * (h - 4)));
    const y = Math.round((h - barH) / 2);
    ctx.fillStyle = x + barW * 0.5 <= playedX ? waveformGrad : 'rgba(190, 180, 212, 0.24)';
    ctx.fillRect(x, y, Math.max(1.5, barW), barH);
  }
}

async function loadTrackWaveform(track, token) {
  const key = track ? `${track.local_id || token}|${track.song_name || ''}|${track.singers || ''}` : '';
  if (!key) {
    waveformPeaks = null;
    waveformTrackKey = '';
    return;
  }
  waveformTrackKey = key;
  waveformPeaks = generateDeterministicWave(key, 64);
  drawSeekWaveform(0, true);
  if (track.local_id) {
    try {
      const r = await fetch('/api/local/waveform/' + encodeURIComponent(track.local_id));
      if (!r.ok) return;
      const data = await r.json();
      if (waveformTrackKey === key && Array.isArray(data.peaks) && data.peaks.length >= 16) {
        waveformPeaks = data.peaks;
        drawSeekWaveform(waveformLastRatio >= 0 ? waveformLastRatio : 0, true);
      }
    } catch { /* Keep smooth fallback wave. */ }
  }
}

function initAudioExtras() {
  loadAudioExtrasPrefs();
  const select = $('#audioOutputSelect');
  if (select) {
    select.onchange = () => applyAudioOutputDevice(select.value, true);
  }
  const refreshBtn = $('#audioOutputRefresh');
  if (refreshBtn) refreshBtn.onclick = () => refreshAudioOutputDevices();
  const eqBtn = $('#eqToggleBtn');
  if (eqBtn) {
    eqBtn.addEventListener('click', () => refreshAudioOutputDevices());
  }
  const wfToggle = $('#waveformToggle');
  if (wfToggle) {
    wfToggle.checked = waveformEnabled;
    wfToggle.onchange = () => {
      waveformEnabled = Boolean(wfToggle.checked);
      try { localStorage.setItem(WAVEFORM_ENABLED_KEY, String(waveformEnabled)); } catch {}
      syncWaveformToggleUi();
    };
  }
  syncWaveformToggleUi();
  if (selectedOutputDevice && selectedOutputDevice !== 'default') {
    applyAudioOutputDevice(selectedOutputDevice, false);
  }
}

initEqualizer();
initSleepTimer();
initAudioExtras();
