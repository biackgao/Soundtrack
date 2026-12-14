'use strict';

/* Listening Statistics Dashboard (event-driven, zero polling) */

const STATS_STORAGE_KEY = 'soundtrack.stats.v1';
let statsData = { totalSeconds: 0, totalPlays: 0, daily: {}, artists: {}, tracks: {} };
let statsTrackSession = { token: '', track: null, lastPos: null, pendingSec: 0, counted: false };

function statsTodayKey(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadStatsData() {
  try {
    const saved = JSON.parse(localStorage.getItem(STATS_STORAGE_KEY));
    if (saved && typeof saved === 'object') {
      statsData = {
        totalSeconds: Number(saved.totalSeconds) || 0,
        totalPlays: Number(saved.totalPlays) || 0,
        daily: saved.daily && typeof saved.daily === 'object' ? saved.daily : {},
        artists: saved.artists && typeof saved.artists === 'object' ? saved.artists : {},
        tracks: saved.tracks && typeof saved.tracks === 'object' ? saved.tracks : {}
      };
    }
  } catch { /* Optional storage fallback. */ }
}

function saveStatsData() {
  try {
    // Keep last 60 days and top 200 artists/tracks to keep storage compact
    const keys = Object.keys(statsData.daily).sort();
    if (keys.length > 60) {
      for (const old of keys.slice(0, keys.length - 60)) delete statsData.daily[old];
    }
    const trimMap = (obj, max) => {
      const entries = Object.entries(obj);
      if (entries.length <= max) return obj;
      entries.sort((a, b) => (b[1].seconds || 0) - (a[1].seconds || 0));
      return Object.fromEntries(entries.slice(0, max));
    };
    statsData.artists = trimMap(statsData.artists, 200);
    statsData.tracks = trimMap(statsData.tracks, 200);
    localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(statsData));
  } catch { /* Optional storage fallback. */ }
}

function flushStatsSeconds(force = false) {
  const s = statsTrackSession;
  if (!s.track) return;
  const addSec = Math.floor(s.pendingSec);
  if (!force && addSec < 10) return;
  if (addSec <= 0 && !force) return;
  if (addSec > 0) {
    s.pendingSec -= addSec;
    const day = statsTodayKey();
    statsData.totalSeconds += addSec;
    statsData.daily[day] = statsData.daily[day] || { plays: 0, seconds: 0 };
    statsData.daily[day].seconds += addSec;

    const primaryArtist = String(s.track.singers || '').split(/[,，、/&;；]|\s+(?:feat\.?|featuring|with)\s+/i)[0].trim();
    if (primaryArtist && primaryArtist !== '未知艺人') {
      const aKey = normalizeTrackText(primaryArtist);
      if (aKey) {
        statsData.artists[aKey] = statsData.artists[aKey] || { name: primaryArtist, plays: 0, seconds: 0 };
        statsData.artists[aKey].seconds += addSec;
      }
    }
    const tKey = libraryKey(s.track);
    if (tKey && s.track.song_name) {
      statsData.tracks[tKey] = statsData.tracks[tKey] || {
        song_name: s.track.song_name,
        singers: s.track.singers || '',
        album: s.track.album || '',
        plays: 0,
        seconds: 0
      };
      statsData.tracks[tKey].seconds += addSec;
    }
    if (!s.counted && (statsData.tracks[tKey]?.seconds || 0) >= 15) {
      s.counted = true;
      statsData.totalPlays += 1;
      statsData.daily[day].plays += 1;
      if (primaryArtist && primaryArtist !== '未知艺人') {
        const aKey = normalizeTrackText(primaryArtist);
        if (aKey && statsData.artists[aKey]) statsData.artists[aKey].plays += 1;
      }
      if (tKey && statsData.tracks[tKey]) statsData.tracks[tKey].plays += 1;
    }
    saveStatsData();
    if (activePane === 'stats') renderStatsView();
  }
}

function onStatsAudioTick(ended = false) {
  if (!currentTrack || !currentToken) return;
  if (statsTrackSession.token !== currentToken) {
    flushStatsSeconds(true);
    statsTrackSession = { token: currentToken, track: currentTrack, lastPos: audio.currentTime, pendingSec: 0, counted: false };
    return;
  }
  if (audio.seeking || (!ended && audio.paused)) {
    statsTrackSession.lastPos = null;
    return;
  }
  const now = audio.currentTime;
  if (statsTrackSession.lastPos !== null) {
    const delta = now - statsTrackSession.lastPos;
    if (delta > 0 && delta < 5) statsTrackSession.pendingSec += delta;
  }
  statsTrackSession.lastPos = now;
  flushStatsSeconds(ended);
}

function formatListeningDuration(seconds) {
  const sec = Math.max(0, Math.round(seconds || 0));
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hours} 小时 ${rem} 分` : `${hours} 小时`;
}

function renderStatsView() {
  const cards = $('#statsCards');
  const chart = $('#statsDailyChart');
  const topArtistsEl = $('#statsTopArtists');
  const topTracksEl = $('#statsTopTracks');
  if (!cards || !chart || !topArtistsEl || !topTracksEl) return;

  const likesCount = libraryData.likes.length;
  const localCount = libraryData.local.length;
  const recentCount = libraryData.recent.length;
  const totalPlaysDisplay = Math.max(statsData.totalPlays, recentCount);

  cards.innerHTML = `
    <div class="stat-card"><small>累计听歌时长</small><strong>${esc(formatListeningDuration(statsData.totalSeconds))}</strong></div>
    <div class="stat-card"><small>累计播放曲次</small><strong>${totalPlaysDisplay} 首</strong></div>
    <div class="stat-card"><small>我的喜欢</small><strong>${likesCount} 首</strong></div>
    <div class="stat-card"><small>本地音乐</small><strong>${localCount} 首</strong></div>
  `;

  // 14-day bar chart
  const days = [];
  let maxVal = 1;
  for (let offset = -13; offset <= 0; offset++) {
    const key = statsTodayKey(offset);
    const entry = statsData.daily[key] || { plays: 0, seconds: 0 };
    const val = Math.round((entry.seconds || 0) / 60);
    if (val > maxVal) maxVal = val;
    days.push({ key, label: key.slice(5), minutes: val, plays: entry.plays || 0 });
  }
  chart.replaceChildren(...days.map(d => {
    const col = document.createElement('div');
    col.className = 'stats-bar-col';
    const pct = d.minutes > 0 ? Math.max(8, Math.round((d.minutes / maxVal) * 100)) : 3;
    col.title = `${d.key} · ${d.minutes} 分钟 (${d.plays} 次)`;
    col.innerHTML = `<div class="stats-bar-wrap"><div class="stats-bar${d.minutes > 0 ? ' active' : ''}" style="height:${pct}%"></div></div><span>${d.label.slice(3)}</span>`;
    return col;
  }));

  // Combine logged artist stats + fallback from likes/recent so new upgrades still look rich
  const artistMap = new Map();
  for (const [k, v] of Object.entries(statsData.artists)) {
    artistMap.set(k, { name: v.name, score: (v.plays || 0) * 3 + Math.round((v.seconds || 0) / 60), detail: `${v.plays || 0} 次 · ${formatListeningDuration(v.seconds || 0)}` });
  }
  if (artistMap.size < 5) {
    const fallback = new Map();
    for (const item of [...libraryData.likes, ...libraryData.recent]) {
      const name = String(item.singers || '').split(/[,，、/&;；]|\s+(?:feat\.?|featuring|with)\s+/i)[0].trim();
      const k = normalizeTrackText(name);
      if (!k || name === '未知艺人' || artistMap.has(k)) continue;
      fallback.set(k, { name, count: (fallback.get(k)?.count || 0) + 1 });
    }
    for (const [k, v] of fallback) {
      artistMap.set(k, { name: v.name, score: v.count, detail: `曲库出现 ${v.count} 次` });
    }
  }
  const topArtists = [...artistMap.values()].sort((a, b) => b.score - a.score).slice(0, 10);
  if (!topArtists.length) {
    topArtistsEl.innerHTML = '<li class="stats-empty">播放歌曲或收藏喜欢后，这里会展示你的常听歌手 Top 10。</li>';
  } else {
    topArtistsEl.replaceChildren(...topArtists.map((a, idx) => {
      const li = document.createElement('li');
      li.className = 'stats-rank-item';
      li.innerHTML = `<span class="stats-rank-no">${idx + 1}</span><button type="button" class="stats-rank-btn"><strong></strong><small></small></button>`;
      li.querySelector('strong').textContent = a.name;
      li.querySelector('small').textContent = a.detail;
      li.querySelector('button').onclick = () => typeof openArtistDetail === 'function' && openArtistDetail(a.name);
      return li;
    }));
  }

  // Top tracks
  const trackEntries = Object.values(statsData.tracks).sort((a, b) => (b.seconds || 0) - (a.seconds || 0)).slice(0, 10);
  const displayTracks = trackEntries.length ? trackEntries : libraryData.recent.slice(0, 10).map(t => ({
    song_name: t.song_name, singers: t.singers, album: t.album || '', plays: 1, seconds: 0, fallback: true
  }));
  if (!displayTracks.length) {
    topTracksEl.innerHTML = '<li class="stats-empty">还没有听歌记录，快去听一首吧。</li>';
  } else {
    topTracksEl.replaceChildren(...displayTracks.map((t, idx) => {
      const li = document.createElement('li');
      li.className = 'stats-rank-item';
      li.innerHTML = `<span class="stats-rank-no">${idx + 1}</span><button type="button" class="stats-rank-btn"><strong></strong><small></small></button>`;
      li.querySelector('strong').textContent = t.song_name;
      li.querySelector('small').textContent = t.fallback ? `${t.singers} · 最近播放` : `${t.singers} · ${t.plays || 1} 次 · ${formatListeningDuration(t.seconds)}`;
      li.querySelector('button').onclick = () => startQueue(displayTracks, idx);
      return li;
    }));
  }
}

function initStats() {
  loadStatsData();
  onActiveAudio('timeupdate', () => onStatsAudioTick(false));
  onActiveAudio('pause', () => { statsTrackSession.lastPos = null; flushStatsSeconds(true); });
  onActiveAudio('ended', () => onStatsAudioTick(true));
  onActiveAudio('seeking', () => { statsTrackSession.lastPos = null; });
  window.addEventListener('beforeunload', () => flushStatsSeconds(true));
  const clearBtn = $('#statsClearBtn');
  if (clearBtn) {
    clearBtn.onclick = () => {
      statsData = { totalSeconds: 0, totalPlays: 0, daily: {}, artists: {}, tracks: {} };
      statsTrackSession = { token: '', track: null, lastPos: null, pendingSec: 0, counted: false };
      saveStatsData();
      renderStatsView();
      toast('已清空听歌统计记录');
    };
  }
}

initStats();
