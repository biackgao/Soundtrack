'use strict';

const host = window.chrome?.webview;
const lineBox = document.getElementById('desktopLine');
const trackBox = document.getElementById('desktopTrack');
const pin = document.getElementById('desktopPin');
let lines = [];
let timing = null;
let activeIndex = -2;
let activeWords = [];
let frame = 0;
let lastPaint = -Infinity;

function renderLine(index) {
  activeIndex = index;
  activeWords = [];
  if (index < 0) {
    lineBox.textContent = timing.label === '等待播放' ? '等待播放' : lines.length ? '等待歌词' : '暂无同步歌词';
    return;
  }
  const nodes = [];
  for (const word of lines[index].words) {
    if (typeof word.t !== 'number' || typeof word.end !== 'number') {
      nodes.push(document.createTextNode(word.text));
      continue;
    }
    const match = word.text.match(/^(\s*)(.*?)(\s*)$/su);
    if (!match?.[2]) { nodes.push(document.createTextNode(word.text)); continue; }
    const span = document.createElement('span');
    span.className = 'desktop-word';
    span.textContent = match[2];
    nodes.push(document.createTextNode(match[1]), span, document.createTextNode(match[3]));
    activeWords.push({ element: span, t: word.t, end: word.end, progress: 0 });
  }
  lineBox.replaceChildren(...nodes);
}

function paint(now, force = false) {
  frame = 0;
  if (document.hidden || !timing) return;
  if (timing.playing) frame = requestAnimationFrame(paint);
  const time = timing.time + (timing.playing ? Math.max(0, now - timing.received) / 1000 * timing.rate : 0);
  if (!force && now - lastPaint < 33 && activeIndex >= -1 &&
      !(time >= lines[activeIndex + 1]?.t || time < lines[activeIndex]?.t)) return;
  lastPaint = now;
  let low = 0, high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle].t <= time) low = middle + 1;
    else high = middle;
  }
  const index = low - 1;
  if (index !== activeIndex) renderLine(index);
  for (const word of activeWords) {
    const progress = Math.round(Math.min(1, Math.max(0, (time - word.t) / (word.end - word.t))) * 100);
    if (progress !== word.progress) {
      word.progress = progress;
      word.element.style.setProperty('--fill', `${progress}%`);
    }
  }
}

if (host) {
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    paint(performance.now(), true);
  });
  pin.onclick = () => host.postMessage('desktop-lyrics-pin');
  host.addEventListener('message', ({ data }) => {
    if (data === 'pinned' || data === 'unpinned') {
      const pinned = data === 'pinned';
      const title = pinned ? '取消置顶' : '置顶';
      pin.setAttribute('aria-pressed', String(pinned));
      pin.setAttribute('aria-label', title);
      pin.title = title;
      return;
    }
    if (data?.kind !== 'desktop-lyrics') return;
    if (Array.isArray(data.lines)) {
      lines = data.lines;
      activeIndex = -2;
    }
    if (!timing || timing.label !== data.label) {
      trackBox.textContent = data.label === '等待播放' ? '' : data.label;
      activeIndex = -2;
    }
    timing = { ...data, received: performance.now() };
    cancelAnimationFrame(frame);
    paint(timing.received, true);
  });
}
