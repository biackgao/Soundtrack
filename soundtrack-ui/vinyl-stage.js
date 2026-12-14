'use strict';

const stageModeKey = 'soundtrack.stage.mode';
const stageThemeKey = 'soundtrack.stage.lyricTheme';
const stageFluidKey = 'soundtrack.stage.fluid';
let stageFluid = null;

function syncStageFluidColors() {
  typeof syncPvGpuColors === 'function' && syncPvGpuColors();
  if (!stageFluid) return;
  stageFluid.dirty = true;
  syncStageFluid();
}

function initStageFluid() {
  const stage = $('#vinylStage');
  const toggle = $('#stageFluidToggle');
  const canvas = $('#stageFluid');
  stageFluid = {
    canvas, ctx: null, dirty: true, timer: null, time: 0,
    colors: null, target: null, from: null, blend: 1
  };
  function setFluid(enabled) {
    stage.dataset.fluid = enabled ? 'on' : 'off';
    toggle.setAttribute('aria-pressed', String(enabled));
    syncStageFluidColors();
  }
  let enabled = true;
  try { enabled = localStorage.getItem(stageFluidKey) !== 'off'; } catch {}
  setFluid(enabled);
  toggle.onclick = () => {
    setFluid(stage.dataset.fluid !== 'on');
    try { localStorage.setItem(stageFluidKey, stage.dataset.fluid); } catch {}
  };
  document.addEventListener('visibilitychange', syncStageFluid);
  window.addEventListener('resize', syncStageFluid);
}

function drawStageFluid({ctx, canvas, colors, time}) {
  const {width, height} = canvas;
  ctx.fillStyle = '#0d0c19';
  ctx.fillRect(0, 0, width, height);
  colors.forEach((rgb, i) => {
    const phase = i * Math.PI / 2;
    const x = width * (.5 + .44 * Math.sin(time * (.17 + i * .021) + phase));
    const y = height * (.5 + .49 * Math.cos(time * (.23 + i * .017) + phase));
    const glow = ctx.createRadialGradient(x, y, 0, x, y, width * .66);
    const color = rgb.map(Math.round).join(',');
    glow.addColorStop(0, 'rgba(' + color + ',.48)');
    glow.addColorStop(.45, 'rgba(' + color + ',.25)');
    glow.addColorStop(1, 'rgba(' + color + ',0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  });
}

function syncStageFluid(tick = false) {
  const fluid = stageFluid;
  if (!fluid) return;
  const classes = document.body.classList;
  const gpu = $('#vinylStage').dataset.mode === 'pv' && $('#pvGpuHost')?.classList.contains('ready');
  const visible = !gpu && isVinylStageOpen() && $('#vinylStage').dataset.fluid === 'on'
    && !document.hidden && !classes.contains('window-hidden') && !classes.contains('is-resizing');
  const animate = visible && classes.contains('is-playing');
  if (!animate && fluid.timer !== null) {
    clearTimeout(fluid.timer);
    fluid.timer = null;
  }
  if (!visible) return;
  if (!fluid.ctx) {
    fluid.ctx = fluid.canvas.getContext('2d', {alpha: false});
    if (!fluid.ctx) return;
  }
  if (fluid.dirty) {
    const style = getComputedStyle(document.documentElement);
    fluid.target = ['a', 'b', 'c', 'd'].map(key =>
      style.getPropertyValue('--ambient-' + key).split(',').map(Number));
    fluid.from = fluid.colors;
    fluid.blend = animate && fluid.colors ? 0 : 1;
    fluid.dirty = false;
    if (fluid.blend === 1) {
      fluid.colors = fluid.target;
      drawStageFluid(fluid);
    }
  }
  if (!animate || fluid.timer !== null) return;
  // Advance only on active ticks so a long freeze never jumps the drift phase.
  if (tick === true) {
    fluid.time += 1 / 15;
    if (fluid.blend < 1) {
      fluid.blend = Math.min(1, fluid.blend + 1 / 18);
      fluid.colors = fluid.from.map((rgb, i) => rgb.map((v, j) =>
        v + (fluid.target[i][j] - v) * fluid.blend));
    }
    drawStageFluid(fluid);
  }
  fluid.timer = setTimeout(() => {
    fluid.timer = null;
    syncStageFluid(true);
  }, 1000 / 15);
}

function setStageLyricTheme(theme, persist = true) {
  if (!['classic', 'luminous', 'fume', 'partita'].includes(theme)) theme = 'luminous';
  const stage = $('#vinylStage');
  stage.dataset.lyricTheme = theme;
  stage.style.removeProperty('--lyric-beat');
  for (const button of document.querySelectorAll('#stageLyricTheme button')) {
    button.setAttribute('aria-pressed', String(button.dataset.theme === theme));
  }
  if (persist) {
    try { localStorage.setItem(stageThemeKey, theme); } catch {}
    centerStageLyrics();
  }
}
const stageModes = ['standard', 'vinyl', 'lyrics', 'pv'];
const STAGE_IDLE_MS = 4000;
let stageIdleTimer = 0;
let stagePointerInChrome = false;
let stageLastWakeAt = 0;

function isVinylStageOpen() {
  return $('#vinylStage').classList.contains('open');
}

function setStageIdle(idle) {
  document.body.classList.toggle('stage-idle', Boolean(idle));
}

function cancelStageIdle() {
  clearTimeout(stageIdleTimer);
  stageIdleTimer = 0;
  setStageIdle(false);
}

function scheduleStageIdle() {
  clearTimeout(stageIdleTimer);
  stageIdleTimer = 0;
  if (
    !isVinylStageOpen()
    || !document.body.classList.contains('is-playing')
    || document.body.classList.contains('window-hidden')
    || stagePointerInChrome
    || document.querySelector('dialog[open]')
  ) {
    setStageIdle(false);
    return;
  }
  stageIdleTimer = setTimeout(() => {
    if (
      isVinylStageOpen()
      && document.body.classList.contains('is-playing')
      && !stagePointerInChrome
      && !document.querySelector('dialog[open]')
    ) {
      setStageIdle(true);
    }
  }, STAGE_IDLE_MS);
}

function wakeStageControls(force = false) {
  if (!isVinylStageOpen()) return;
  const wasIdle = document.body.classList.contains('stage-idle');
  const now = performance.now();
  if (!force && !wasIdle && now - stageLastWakeAt < 350) return;
  stageLastWakeAt = now;
  if (wasIdle) setStageIdle(false);
  scheduleStageIdle();
}

function syncStagePlayback(playing) {
  $('#vinylStage').classList.toggle('is-playing', playing);
  if (typeof syncPvPlayback === 'function') syncPvPlayback(playing);
  syncStageFluid();
  $('#stageArm').classList.toggle('down', playing);
  if (!isVinylStageOpen()) return;
  if (playing) scheduleStageIdle();
  else cancelStageIdle();
}

function syncStageTrack() {
  if (!isVinylStageOpen()) return;
  const artist = $('#stageArtist');
  const album = $('#stageAlbum');
  $('#stageTitle').textContent = currentTrack?.song_name || $('#npTitle').textContent;
  artist.textContent = currentTrack?.singers || $('#npArtist').textContent || '未知艺人';
  artist.disabled = !currentTrack?.singers;
  album.textContent = currentTrack?.album || '';
  album.hidden = !album.textContent;
  const cover = $('#stageCover');
  const img = $('#npCover').querySelector('img');
  if (!img) cover.textContent = '♪';
  else if (cover.firstElementChild?.src !== img.src) cover.replaceChildren(img.cloneNode(false));
}

function centerStageLyrics() {
  if (!isVinylStageOpen() || !lyricsVisible()) return;
  if ($('#vinylStage').dataset.mode === 'vinyl') $('#lyricsScroll').scrollTop = 0;
  syncLyric(audio.currentTime, true);
  updateLyricAnimation();
}

function setStageMode(mode, persist = true) {
  if (!stageModes.includes(mode)) mode = 'vinyl';
  $('#vinylStage').dataset.mode = mode;
  if (typeof syncPvPlayback === 'function') syncPvPlayback(document.body.classList.contains('is-playing'));
  if (mode !== 'lyrics') $('#stageInterlude').hidden = true;
  for (const button of document.querySelectorAll('#vinylStage button[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
  if (persist) {
    try { localStorage.setItem(stageModeKey, mode); } catch {}
  }
  centerStageLyrics();
}

function openVinylStage() {
  if (isVinylStageOpen() || document.body.matches('.mini-mode:not(.wallpaper-mode)')) return;
  $('#stageCatalog').hidden = true;
  setLyricsOpen(false);
  setQueueOpen(false);
  if (typeof closeComments === 'function') closeComments();
  $('#dlDrawer').classList.remove('open');
  const stage = $('#vinylStage');
  stage.hidden = false;
  stage.classList.add('open');
  document.body.classList.add('stage-open');
  $('#npCover').setAttribute('aria-expanded', 'true');
  $('#stageLyrics').appendChild($('#lyricsScroll'));
  syncStageTrack();
  syncStagePlayback(document.body.classList.contains('is-playing'));
  centerStageLyrics();
  wakeStageControls(true);
  $('#stageClose').focus();
}

function closeVinylStage() {
  $('#stageCatalog').hidden = true;
  cancelStageIdle();
  if (!isVinylStageOpen()) return;
  stopLyricAnimation();
  const stage = $('#vinylStage');
  stage.classList.remove('open');
  if (typeof syncPvPlayback === 'function') syncPvPlayback(false);
  stagePointerInChrome = false;
  syncStageFluid();
  if (stageFluid) {
    stageFluid.colors = null;
    stageFluid.dirty = true;
  }
  stage.hidden = true;
  $('#stageInterlude').hidden = true;
  stage.style.removeProperty('--lyric-beat');
  document.body.classList.remove('stage-open');
  $('#lyricsPanel').appendChild($('#lyricsScroll'));
  $('#npCover').setAttribute('aria-expanded', 'false');
  if (stage.contains(document.activeElement)) $('#npCover').focus();
}

function showStageCatalog(kind) {
  const track = currentTrack;
  const artist = kind === 'artist';
  const field = artist ? 'singers' : 'album';
  const name = track?.[field];
  if (!name) return;
  closeVinylStage();
  if (artist && typeof openArtistDetail === 'function') return openArtistDetail(name);
  if (!artist && typeof openAlbumDetail === 'function') return openAlbumDetail(name, track.singers);
  if (artist && typeof openArtistPage === 'function') return openArtistPage(name);
  if (!artist && typeof openAlbumPage === 'function') return openAlbumPage(name, track.singers);
  if (typeof openCatalog === 'function') return openCatalog(kind, name, track.singers);

  // Standalone hosts can show the matching tracks already in memory.
  const page = $('#stageCatalog');
  page.querySelector('p').textContent = artist ? '歌手 · 已加载歌曲' : '专辑 · 已加载歌曲';
  page.querySelector('h2').textContent = name;
  const list = page.querySelector('ol');
  list.replaceChildren();
  for (const song of new Set([track, ...tracks.values()])) {
    if (song[field] !== name) continue;
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.textContent = [song.song_name, artist ? song.album : song.singers].filter(Boolean).join(' · ');
    button.onclick = () => playTrack(song);
    row.appendChild(button);
    list.appendChild(row);
  }
  page.hidden = false;
  $('#stageBack').focus();
}

function initVinylStage() {
  initStageFluid();
  if (typeof initPvStage === 'function') initPvStage();
  else document.addEventListener('DOMContentLoaded', () => initPvStage(), { once: true });
  let theme;
  try { theme = localStorage.getItem(stageThemeKey); } catch {}
  setStageLyricTheme(theme, false);
  for (const button of document.querySelectorAll('#stageLyricTheme button')) {
    button.onclick = () => setStageLyricTheme(button.dataset.theme);
  }
  let mode;
  try { mode = localStorage.getItem(stageModeKey); } catch {}
  setStageMode(mode, false);
  for (const button of document.querySelectorAll('#vinylStage button[data-mode]')) {
    button.onclick = () => setStageMode(button.dataset.mode);
  }
  $('#npCover').onclick = () => {
    if (document.body.classList.contains('mini-mode')) return;
    if (isVinylStageOpen()) closeVinylStage();
    else openVinylStage();
  };
  const fullscreenBtn = $('#stageFullscreenBtn');
  const wallpaperBtn = $('#stageWallpaperBtn');
  const webview = window.chrome?.webview;
  function syncFullscreen(on) {
    document.body.classList.toggle('stage-fullscreen', on);
    fullscreenBtn.setAttribute('aria-pressed', String(on));
  }
  async function toggleFullscreen() {
    if (webview) return webview.postMessage('toggle-fullscreen');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (error) {
      console.warn('Fullscreen unavailable', error);
    }
  }
  fullscreenBtn.onclick = toggleFullscreen;
  wallpaperBtn.onclick = () => webview?.postMessage('toggle-wallpaper');
  if (!webview) {
    document.addEventListener('fullscreenchange', () => syncFullscreen(!!document.fullscreenElement));
    syncFullscreen(!!document.fullscreenElement);
  }
  webview?.addEventListener('message', ({ data }) => {
    if (data === 'fullscreen-on' || data === 'fullscreen-off') {
      syncFullscreen(data === 'fullscreen-on');
    } else if (data === 'wallpaper-on' || data === 'wallpaper-off') {
      const on = data === 'wallpaper-on';
      document.body.classList.toggle('wallpaper-mode', on);
      wallpaperBtn.setAttribute('aria-pressed', String(on));
      if (on) {
        openVinylStage();
        setStageMode('pv', false);
      } else {
        wakeStageControls(true);
      }
    }
  });
  $('#stageClose').onclick = closeVinylStage;
  $('#stageArtist').onclick = () => showStageCatalog('artist');
  $('#stageAlbum').onclick = () => showStageCatalog('album');
  $('#stageBack').onclick = closeVinylStage;
  for (const id of ['queueToggle', 'nowComments']) {
    $('#' + id).addEventListener('click', closeVinylStage, true);
  }
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    const exitFullscreen = event.key === 'Escape' &&
      (document.body.classList.contains('stage-fullscreen') || document.fullscreenElement);
    if (event.key === 'F11' || exitFullscreen) {
      event.preventDefault();
      if (!event.repeat) toggleFullscreen();
      return;
    }
    if (event.key !== 'Escape' || document.body.classList.contains('wallpaper-mode') ||
        document.querySelector('dialog[open]')) return;
    if (isVinylStageOpen() || !$('#stageCatalog').hidden) {
      event.preventDefault();
      closeVinylStage();
    }
  });
  let stageResizeTimer = 0;
  window.addEventListener('resize', () => {
    if (!isVinylStageOpen()) return;
    clearTimeout(stageResizeTimer);
    stageResizeTimer = setTimeout(centerStageLyrics, 140);
  });
  for (const el of [$('.player'), $('.stage-bar'), $('.window-actions'), $('#pvStyleBar')]) {
    if (!el) continue;
    el.addEventListener('pointerenter', () => {
      stagePointerInChrome = true;
      cancelStageIdle();
    });
    el.addEventListener('pointerleave', () => {
      stagePointerInChrome = false;
      scheduleStageIdle();
    });
  }
  document.addEventListener('pointermove', () => wakeStageControls(false), { passive: true });
  document.addEventListener('pointerdown', () => wakeStageControls(true), { passive: true });
  document.addEventListener('keydown', () => wakeStageControls(true));
}
