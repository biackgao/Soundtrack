'use strict';

let lyricLines = [];
let lyricActive = -1;
let lyricClockIndex = -1;
let lyricFrame = 0;
let lastLyricPaint = -Infinity;
let deskLyricsOpen = false;
let deskLyricsBuffering = false;
let lyricRevision = 0;
let sentLyricRevision = -1;

const lyricTimestamp = '(\\d{1,3}):([0-5]?\\d)(?:[.:](\\d{1,6}))?';
const lyricLineTime = new RegExp(`^\\[${lyricTimestamp}\\]`);
const lyricInlineTime = new RegExp(`<${lyricTimestamp}>|\\[${lyricTimestamp}\\]`, 'g');
const lyricSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

function lyricSeconds(minutes, seconds, fraction) {
  return Number(minutes) * 60 + Number(seconds) + (fraction ? Number(`0.${fraction}`) : 0);
}

function parseLyricFile(input) {
  if (typeof input !== 'string') return [];
  const offset = Number(input.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0) / 1000;
  const lines = [];
  for (const raw of input.split(/\r?\n/)) {
    let body = raw.trim();
    const numeric = body.match(/^\[(\d+),(\d+)\]/);
    if (numeric) {
      const t = Number(numeric[1]) / 1000 + offset;
      const end = t + Number(numeric[2]) / 1000;
      body = body.slice(numeric[0].length);
      const yrc = [...body.matchAll(/\((\d+),(\d+),\d+\)([^]*?)(?=\(\d+,\d+,\d+\)|$)/g)];
      const qrc = yrc.length ? [] : [...body.matchAll(/([^]*?)\((\d+),(\d+)\)/g)];
      const words = (yrc.length ? yrc.map(([, start, duration, text]) => ({ start, duration, text }))
        : qrc.map(([, text, start, duration]) => ({ start, duration, text })))
        .map(({ start, duration, text }) => ({ t: Number(start) / 1000 + offset, end: (Number(start) + Number(duration)) / 1000 + offset, text }));
      const text = words.map(word => word.text).join('').trim();
      if (text) lines.push({ t, end, text, words });
      continue;
    }

    const starts = [];
    for (let match = body.match(lyricLineTime); match; match = body.match(lyricLineTime)) {
      starts.push(lyricSeconds(...match.slice(1)) + offset);
      body = body.slice(match[0].length);
    }
    if (!starts.length) continue;
    const markers = [...body.matchAll(lyricInlineTime)];
    const text = body.replace(lyricInlineTime, '').trim();
    if (!text) continue;
    if (!markers.length) {
      starts.forEach(t => lines.push({ t, text }));
      continue;
    }

    const timeOf = mark => lyricSeconds(...(mark[1] === undefined ? mark.slice(4, 7) : mark.slice(1, 4))) + offset;
    const lead = body.slice(0, markers[0].index);
    const words = lead.trim() ? [{ t: starts[0], end: timeOf(markers[0]), text: lead }] : [];
    markers.forEach((marker, index) => {
      const next = markers[index + 1];
      const chunk = body.slice(marker.index + marker[0].length, next?.index);
      if (chunk.trim()) words.push({ t: timeOf(marker), end: next ? timeOf(next) : null, text: chunk });
    });
    starts.forEach(t => {
      const shift = t - starts[0];
      lines.push({ t, text, words: words.map(word => ({ ...word, t: word.t + shift, end: word.end === null ? null : word.end + shift })) });
    });
  }
  return lines.sort((first, second) => first.t - second.t);
}

function lyricScript(text) {
  const han = (text?.match(/\p{Script=Han}/gu) || []).length;
  const latin = (text?.match(/\p{Script=Latin}/gu) || []).length;
  if (latin >= 2 && latin >= han * 2) return 'latin';
  if (han && han * 2 > latin) return 'han';
  return '';
}

function nearestLyricGroup(groups, time, limit) {
  let nearest = null;
  for (const group of groups) {
    const distance = Math.abs(group.t - time);
    if (distance <= limit) { nearest = group; limit = distance; }
  }
  return nearest;
}

function assignPrimaryLyrics(groups, track) {
  const titleScript = lyricScript(track?.song_name);
  const artistScript = lyricScript(track?.singers);
  if (!titleScript || (artistScript && artistScript !== titleScript)) return groups;
  const mainGroups = groups.filter(group => group.lines.some(line => lyricScript(line.text) === titleScript));
  const secondaryLines = groups.flatMap(group => group.lines
    .filter(line => lyricScript(line.text) && lyricScript(line.text) !== titleScript));
  const paired = secondaryLines.filter(line => nearestLyricGroup(mainGroups, line.t, .85)).length;
  if (!mainGroups.length || !paired || paired * 2 < secondaryLines.length) return groups;

  for (const group of mainGroups) group.primaryScript = titleScript;
  return groups.filter(group => {
    if (group.primaryScript || !group.lines.every(line => lyricScript(line.text) && lyricScript(line.text) !== titleScript)) return true;
    const main = nearestLyricGroup(mainGroups, group.t, .85);
    if (main) {
      main.lines.push(...group.lines);
      return false;
    }
    group.translationOnly = true;
    return true;
  });
}

function groupLyrics(lyric, preciseLyric, translationLyric, track) {
  const groups = [];
  for (const line of parseLyricFile(lyric)) {
    const group = groups.at(-1);
    if (group && Math.abs(group.t - line.t) < .008) group.lines.push(line);
    else groups.push({ t: line.t, lines: [line] });
  }
  for (const wordLine of parseLyricFile(preciseLyric).filter(line => line.words?.length)) {
    const compare = text => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    const match = groups.find(group => Math.abs(group.t - wordLine.t) < 1 &&
      group.lines.some(line => compare(line.text) === compare(wordLine.text)));
    if (match) {
      match.lines = [wordLine, ...match.lines.filter(line => compare(line.text) !== compare(wordLine.text))];
      match.t = wordLine.t;
    } else {
      const simultaneous = groups.find(group => Math.abs(group.t - wordLine.t) < .008);
      if (simultaneous) simultaneous.lines.unshift(wordLine);
      else groups.push({ t: wordLine.t, lines: [wordLine] });
    }
  }
  const primary = assignPrimaryLyrics(groups, track);
  for (const translation of parseLyricFile(translationLyric)) {
    const group = nearestLyricGroup(primary.filter(item => !item.translationOnly), translation.t, .85);
    if (group && !group.lines.some(line => line.text === translation.text)) {
      group.lines.push({ ...translation, translation: true });
    }
  }
  return primary.sort((first, second) => first.t - second.t);
}

function estimateLyricWords(text, start, nextTime) {
  const parts = [...lyricSegmenter.segment(text)].flatMap(({ segment, isWordLike }) => {
    if (!isWordLike) return [{ text: segment, weight: 0 }];
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(segment)) {
      return Array.from(segment, character => ({ text: character, weight: 1 }));
    }
    return [{ text: segment, weight: Math.max(1, Array.from(segment).length / 2) }];
  });
  const weight = parts.reduce((sum, part) => sum + part.weight, 0) || 1;
  const duration = Math.min(nextTime - start, Math.max(2.3, weight * .35 + .8));
  let t = start;
  return parts.map(part => {
    const end = t + part.weight * duration / weight;
    const word = { text: part.text, t, end, untimed: part.weight === 0 };
    t = end;
    return word;
  });
}

function renderLyricLine(group, nextTime) {
  const row = document.createElement('div');
  row.className = 'lr';
  if (group.translationOnly) {
    row.onclick = () => seekPlayback(Math.max(0, group.t));
    row.classList.add('lyric-translation');
    row.textContent = group.lines.map(line => line.text).join(' · ');
    return { t: group.t, row, units: [], translationOnly: true };
  }
  const candidates = group.lines.filter(line => !line.translation &&
    (!group.primaryScript || lyricScript(line.text) === group.primaryScript));
  const main = candidates.find(line => line.words?.length) || candidates[0] || group.lines[0];
  const text = document.createElement('div');
  text.className = 'lyric-main';
  const units = [];
  const desktopWords = [];
  const words = main.words?.length ? main.words : estimateLyricWords(main.text, group.t, nextTime);
  for (const word of words) {
    const pieces = word.text.match(/^(\s*)(.*?)(\s*)$/su);
    if (word.untimed || !pieces?.[2]) {
      text.append(word.text);
      desktopWords.push({ text: word.text });
      continue;
    }
    const span = document.createElement('span');
    span.className = 'lyric-unit';
    span.textContent = pieces[2];
    text.append(pieces[1], span, pieces[3]);
    const end = Math.max(word.t + .04, word.end ?? Math.min(main.end ?? nextTime, word.t + 1.25));
    units.push({ element: span, t: word.t, end, progress: 0 });
    desktopWords.push({ text: word.text, t: word.t, end });
  }
  row.appendChild(text);
  for (const line of group.lines) {
    if (line === main || line.text === main.text) continue;
    const translation = document.createElement('div');
    translation.className = 'lyric-translation';
    translation.textContent = line.text;
    row.appendChild(translation);
  }
  row.onclick = () => seekPlayback(Math.max(0, group.t));
  const end = main.end ?? units.reduce((last, unit) => Math.max(last, unit.end), group.t);
  return { t: group.t, end: end > group.t ? end : group.t + 4, row, units, desktopWords };
}

function resetLyrics(message = '暂无歌词') {
  stopLyricAnimation();
  $('#stageInterlude').hidden = true;
  lyricLines = [];
  typeof syncPvLyric === 'function' && syncPvLyric(lyricLines, -1, audio.currentTime, currentTrack);
  lyricActive = -1;
  const mini = $('#miniLyricLine');
  if (mini) { mini.textContent = ''; mini.hidden = true; }
  const label = document.createElement('div');
  label.className = 'empty';
  label.textContent = message;
  $('#lyricsScroll').replaceChildren(label);
  lyricRevision++;
  sendDesktopLyrics();
}

function applyLoadedLyrics(data, token) {
  if (token !== currentToken) return;
  stopLyricAnimation();
  $('#stageInterlude').hidden = true;
  lyricActive = -1;
  syncStageTrack();
  const lyric = data?.lyric || '';
  const word_lyric = data?.word_lyric || '';
  const translation_lyric = data?.translation_lyric || '';
  const groups = groupLyrics(lyric, word_lyric, translation_lyric, currentTrack);
  if (!groups.length) {
    const plain = String(lyric || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!plain.length) { resetLyrics(); return; }
    lyricLines = [];
    typeof syncPvLyric === 'function' && syncPvLyric(lyricLines, -1, audio.currentTime, currentTrack);
    lyricActive = -1;
    const rows = plain.map(text => {
      const row = document.createElement('div');
      row.className = 'lr lyric-plain';
      row.textContent = text;
      return row;
    });
    $('#lyricsScroll').replaceChildren(...rows);
    lyricRevision++;
    sendDesktopLyrics();
    return;
  }
  const rendered = groups.map((group, index) => {
    const next = groups.slice(index + 1).find(candidate => !candidate.translationOnly);
    return renderLyricLine(group, next?.t ?? group.t + 4);
  });
  lyricLines = rendered.filter(line => !line.translationOnly);
  if (!lyricLines.length && typeof syncPvLyric === 'function') syncPvLyric(lyricLines, -1, audio.currentTime, currentTrack);
  $('#lyricsScroll').replaceChildren(...rendered.map(line => line.row));
  lyricRevision++;
  sendDesktopLyrics();
  syncLyric(audio.currentTime);
  updateLyricAnimation();
}

async function loadLyrics(token) {
  resetLyrics('加载歌词…');
  try {
    const data = await fetch(`/api/lyric/${token}`).then(reply => reply.json());
    applyLoadedLyrics(data, token);
  } catch { if (token === currentToken) resetLyrics(); }
}

function lyricsVisible() {
  return !document.hidden && !document.body.classList.contains('window-hidden') &&
    ($('#lyricsPanel').classList.contains('open') || isVinylStageOpen());
}

const lyricBass = new Uint8Array(8);

function syncStageEffects(time, index) {
  if (!isVinylStageOpen()) return;
  const stage = $('#vinylStage');
  if (stage.dataset.mode !== 'lyrics') return;
  const dots = $('#stageInterlude');
  const start = lyricLines[index]?.end ?? 0;
  const stop = lyricLines[index + 1]?.t;
  const visible = stop - start >= 4 && time >= start && time < stop;
  if (dots.hidden === visible) dots.hidden = !visible;
  if (visible) dots.style.setProperty('--interlude-progress', ((time - start) / (stop - start)).toFixed(3));

  if (stage.dataset.lyricTheme !== 'partita' || document.body.classList.contains('is-resizing')
      || typeof analyser === 'undefined' || !analyser?.getByteFrequencyData) return;
  analyser.getByteFrequencyData(lyricBass);
  let sum = 0;
  for (const value of lyricBass) sum += value;
  stage.style.setProperty('--lyric-beat', (sum / (255 * lyricBass.length)).toFixed(3));
}

function syncLyric(time, recenter = false) {
  const miniMode = document.body.classList.contains('mini-mode');
  const panelOpen = lyricsVisible();
  if (document.hidden || (!panelOpen && !miniMode)) return;
  let low = 0, high = lyricLines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lyricLines[middle].t <= time) low = middle + 1;
    else high = middle;
  }
  const index = low - 1;
  lyricClockIndex = index;
  typeof syncPvLyric === 'function' && syncPvLyric(lyricLines, index, time, currentTrack);
  if (!lyricLines.length || (panelOpen && $('#pvStage')?.hidden === false)) return;
  const line = lyricLines[index];
  if (miniMode) {
    const mini = $('#miniLyricLine');
    if (mini) {
      const text = line?.row?.querySelector('.lyric-main')?.textContent?.trim() || '';
      if (mini.textContent !== text) mini.textContent = text;
      mini.hidden = !text;
    }
  }
  if (!panelOpen) return;
  syncStageEffects(time, index);
  if (index !== lyricActive || !lyricLines[0].row.hasAttribute('data-dist')) {
    for (const unit of lyricLines[lyricActive]?.units || []) {
      unit.progress = 0;
      unit.element.classList.remove('is-singing', 'is-sung');
      unit.element.style.removeProperty('--lyric-fill');
    }
    // Only the crossed rows and the two depth bands can change after initialization.
    const initial = !lyricLines[0].row.hasAttribute('data-dist');
    const first = initial ? 0 : Math.max(0, Math.min(index, lyricActive) - 3);
    const last = initial ? lyricLines.length : Math.min(lyricLines.length, Math.max(index, lyricActive) + 4);
    for (let i = first; i < last; i++) {
      const { row } = lyricLines[i];
      row.dataset.dist = Math.min(3, Math.abs(i - index));
      row.dataset.pos = i < index ? 'past' : i === index ? 'active' : 'future';
    }
  }
  if (index !== lyricActive || recenter) {
    lyricLines[lyricActive]?.row.classList.remove('active');
    lyricActive = index;
    line?.row.classList.add('active');
    if (!isVinylStageOpen() || $('#vinylStage').dataset.mode !== 'vinyl') {
      const scroll = $('#lyricsScroll');
      const box = line?.row.getBoundingClientRect();
      const top = box ? box.top - scroll.getBoundingClientRect().top + scroll.scrollTop +
        (box.height - scroll.clientHeight) / 2 : 0;
      const instant = recenter || audio.seeking || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      scroll.scrollTo({ top, behavior: instant ? 'instant' : 'smooth' });
    }
  }
  for (const unit of line?.units || []) {
    const progress = Math.round(Math.min(1, Math.max(0, (time - unit.t) / (unit.end - unit.t))) * 100);
    if (progress !== unit.progress) {
      unit.progress = progress;
      unit.element.classList.toggle('is-singing', progress > 0 && progress < 100);
      unit.element.classList.toggle('is-sung', progress >= 100);
      unit.element.style.setProperty('--lyric-fill', `${progress}%`);
    }
  }
}

function updateLyricAnimation() {
  if (lyricFrame || !lyricLines.length || audio.paused || audio.ended || !lyricsVisible()) return;
  lyricFrame = requestAnimationFrame(now => {
    lyricFrame = 0;
    if (!lyricsVisible() || audio.paused || audio.ended) return;
    const time = audio.currentTime;
    if (now - lastLyricPaint >= 33 || time >= lyricLines[lyricClockIndex + 1]?.t || time < lyricLines[lyricClockIndex]?.t) {
      lastLyricPaint = now;
      syncLyric(time);
    }
    updateLyricAnimation();
  });
}

function stopLyricAnimation() {
  cancelAnimationFrame(lyricFrame);
  lyricFrame = 0;
  lastLyricPaint = -Infinity;
}

function syncLyricsVisibility() {
  if (document.hidden) stopLyricAnimation();
  else {
    syncLyric(audio.currentTime, true);
    updateLyricAnimation();
  }
}

function syncPlayingLyrics() {
  deskLyricsBuffering = false;
  updateLyricAnimation();
  sendDesktopLyrics();
}

function setLyricsOpen(open) {
  if (open) closeVinylStage();
  $('#lyricsPanel').classList.toggle('open', open);
  $('#lyricsToggle').classList.toggle('on', open);
  if (open) {
    typeof closeComments === 'function' && closeComments();
    $('#dlDrawer').classList.remove('open');
    setQueueOpen(false);
    syncLyric(audio.currentTime, true);
    updateLyricAnimation();
  } else {
    stopLyricAnimation();
  }
}

function initLyricsWidth() {
  const toggle = $('#lyricsExpandToggle');
  const panel = $('#lyricsPanel');
  if (!toggle || !panel) return;
  const key = 'soundtrack.lyrics.wide';
  function setWide(wide) {
    panel.classList.toggle('wide', wide);
    toggle.setAttribute('aria-pressed', String(wide));
    toggle.textContent = wide ? '收窄' : '宽屏';
  }
  try {
    setWide(sessionStorage.getItem(key) === 'true');
  } catch { /* Storage may be disabled in the desktop host. */ }
  toggle.onclick = () => {
    const wide = !panel.classList.contains('wide');
    setWide(wide);
    try { sessionStorage.setItem(key, String(wide)); } catch {}
    if (lyricLines.length) syncLyric(audio.currentTime, true);
  };
}

function initLyrics() {
  document.addEventListener('visibilitychange', syncLyricsVisibility);
  initLyricsWidth();
  $('#lyricsToggle').onclick = () => {
    if (document.body.classList.contains('mini-mode')) {
      if (windowHost) {
        windowHost.postMessage('desktop-lyrics-toggle');
      } else {
        const mini = $('#miniLyricLine');
        if (mini) mini.hidden = !mini.hidden;
      }
      return;
    }
    setLyricsOpen(!$('#lyricsPanel').classList.contains('open'));
  };
  $('#lyricsClose').onclick = () => setLyricsOpen(false);
  onActiveAudio('playing', syncPlayingLyrics);
  onActiveAudio('pause', stopLyricAnimation);
  onActiveAudio('ended', stopLyricAnimation);
  onActiveAudio('seeking', () => syncLyric(audio.currentTime));
  onActiveAudio('seeked', () => syncLyric(audio.currentTime));
  const button = $('#desktopLyricsToggle');
  const lockButton = $('#desktopLyricsLock');
  const resetButton = $('#desktopLyricsReset');
  const quickUnlock = $('#desktopLyricsQuickUnlock');
  if (!windowHost) return;
  resetButton.onclick = () => windowHost.postMessage('desktop-lyrics-reset');
  quickUnlock.onclick = () => windowHost.postMessage('desktop-lyrics-unlock');
  button.hidden = false;
  button.onclick = () => windowHost.postMessage('desktop-lyrics-toggle');
  lockButton.onclick = () => windowHost.postMessage('desktop-lyrics-lock-toggle');
  windowHost.addEventListener('message', ({ data }) => {
    if (data === 'desktop-lyrics-error') { toast('桌面歌词窗口暂未打开'); return; }
    if (data === 'desktop-lyrics-locked' || data === 'desktop-lyrics-unlocked') {
      const locked = data === 'desktop-lyrics-locked';
      quickUnlock.hidden = !deskLyricsOpen || !locked;
      lockButton.setAttribute('aria-pressed', String(locked));
      lockButton.textContent = locked ? '解锁' : '锁定';
      return;
    }
    if (data !== 'desktop-lyrics-open' && data !== 'desktop-lyrics-closed') return;
    deskLyricsOpen = data === 'desktop-lyrics-open';
    button.setAttribute('aria-pressed', String(deskLyricsOpen));
    if (document.body.classList.contains('mini-mode')) {
      $('#lyricsToggle')?.classList.toggle('on', deskLyricsOpen);
    }
    lockButton.hidden = !deskLyricsOpen;
    resetButton.hidden = !deskLyricsOpen;
    if (!deskLyricsOpen) quickUnlock.hidden = true;
    sentLyricRevision = -1;
    sendDesktopLyrics();
  });
  onActiveAudio('waiting', () => { deskLyricsBuffering = true; sendDesktopLyrics(); });
  for (const event of ['timeupdate', 'pause', 'seeking', 'seeked', 'ratechange', 'ended', 'emptied']) {
    onActiveAudio(event, sendDesktopLyrics);
  }
}

function sendDesktopLyrics() {
  if (!deskLyricsOpen) return;
  const payload = {
    kind: 'desktop-lyrics', time: audio.currentTime, rate: audio.playbackRate,
    playing: !audio.paused && !audio.ended && !audio.seeking && !deskLyricsBuffering && audio.readyState >= 3,
    label: currentTrack ? `${currentTrack.song_name} · ${currentTrack.singers}` : '等待播放'
  };
  if (sentLyricRevision !== lyricRevision) {
    sentLyricRevision = lyricRevision;
    payload.lines = lyricLines.map(line => ({ t: line.t, words: line.desktopWords }));
  }
  windowHost.postMessage(payload);
}
