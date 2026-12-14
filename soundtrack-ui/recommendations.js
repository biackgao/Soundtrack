'use strict';

const DAILY_DISMISSED_KEY = 'soundtrack.daily.dismissed';
const DAILY_BLOCKED_KEY = 'soundtrack.daily.blocked';
const DAILY_PREFS_VERSION = 1;
const DAILY_LIMIT = 10;
const PERSONAL_MODE_KEY = 'soundtrack.daily.explore';
const PERSONAL_SIGNALS_KEY = 'soundtrack.daily.signals';
let personalMode = readDailyPrefsStorage(PERSONAL_MODE_KEY);
if (!['familiar', 'balanced', 'discover'].includes(personalMode)) personalMode = 'balanced';

function personalTrack(item) {
  const track = item?.track || item;
  const clean = value => Array.from(String(value || '').replace(/[\p{C}\p{Z}]/gu, ' ').trim()).slice(0, 160).join('');
  const id = value => /^\d{1,20}$/.test(value) ? String(value) : '';
  return {
    song_name: clean(track?.song_name || track?.title),
    singers: clean(track?.singers || track?.artist),
    qq_song_id: id(track?.qq_song_id),
    netease_id: id(track?.netease_id)
  };
}

function recordPersonalSignal(kind, track) {
  const saved = readDailyPrefsStorage(PERSONAL_SIGNALS_KEY);
  const signals = Array.isArray(saved) ? saved : [];
  signals.unshift({ kind, track: personalTrack(track) });
  writeDailyPrefsStorage(PERSONAL_SIGNALS_KEY, signals.slice(0, 300));
}

function personalPayload(previous) {
  const values = list => list instanceof Map || list instanceof Set ? [...list.values()] : Object.values(list || {});
  const compact = (items, limit) => values(items).slice(0, limit).map(personalTrack)
    .filter(t => t.song_name && t.singers);
  const records = typeof playlistRecords === 'function' ? playlistRecords() :
    typeof playlistRecords === 'undefined' ? libraryData.playlists : playlistRecords;
  const entries = records instanceof Map ? [...records] : Object.entries(records || {});
  const playlists = [];
  let remaining = 600;
  for (const [key, record] of entries) {
    if (!remaining || playlists.length === 80) break;
    const id = String(record?.id || record?.playlist_id || record?.key || key);
    if (id.startsWith('starter-') || key.toString().startsWith('starter-')) continue;
    const tracks = compact(record?.tracks || record?.items || record?.songs ||
      (Array.isArray(record) ? record : libraryData.playlists?.[id] || libraryData[id]), Math.min(200, remaining));
    if (tracks.length) playlists.push({ id: String(playlists.length), tracks });
    remaining -= tracks.length;
  }
  const signals = values(readDailyPrefsStorage(PERSONAL_SIGNALS_KEY));
  return {
    explore_mode: personalMode, playlists,
    likes: compact(libraryData.likes, 300), recent: compact(libraryData.recent, 200),
    local: compact(libraryData.local, 300), blocked: compact(dailyBlocked.items.slice(-500), 500),
    dismissed: compact(dailyDismissed.items.slice(-200), 200),
    completed: compact(signals.filter(s => s?.kind === 'completed'), 150),
    skipped: compact(signals.filter(s => s?.kind === 'skipped'), 150),
    previous: compact(previous, DAILY_LIMIT)
  };
}

function updatePersonalControls(loading = false, summary = '') {
  const bar = $('#dailyPersonal');
  bar.hidden = selectedDailyChart !== 'personal';
  if (bar.hidden) return;
  $('#dailyProfile').textContent = summary;
  for (const button of bar.querySelectorAll('button')) {
    button.disabled = loading;
    if (button.dataset.explore) button.setAttribute('aria-pressed', String(button.dataset.explore === personalMode));
  }
}

const dailyChartButtons = document.querySelectorAll('[data-daily-chart]');
const heardIds = new Map();
const heardRecordings = new Map();
const dailyRequests = new Map();
const dailyMutations = new Map();
const dailySnapshots = new Map();
const dailyChartStates = new Map();
const dailyTrackMetadata = new Map();
const officialYouTubeVideos = new Map([
  ['Go Easy', 'Dua Lipa', 'eqQRPRcoIYo'],
  ['Calico Christmas', 'Lana Del Rey', 'C7ivBVH69GA'],
  ['SOLITAIRE', 'Alan Walker, Khalid, ERA', 'nn205mu7PrA'],
  ['Last Christmas', 'Wham!', 'E8gmARGvPlI'],
  ['All I Want For Christmas Is You', 'Mariah Carey', 'yXQViqx6GMY'],
  ['Snowman', 'Sia', 'gset79KMmt0'],
  ['Santa Tell Me', 'Ariana Grande', 'nlR0MkrRklg']
].map(([song_name, singers, video]) => [libraryKey({ song_name, singers }), video]));

let dailyRows = new Map();
let loadingDailyMetadata = false;
const listeningSessions = new WeakMap();
let dailyStorage;
let selectedDailyChart = '';
let displayedDaily = null;
let dailySelection = 0;
let dailySelectionDate = '';
let dailyDismissed = { version: DAILY_PREFS_VERSION, day: '', items: [] };
let dailyBlocked = { version: DAILY_PREFS_VERSION, items: [] };
let dailyUndoState = null;
let dailyUndoTimer = null;

function dailyLocalDate() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
}

function recommendationIdentity(track) {
  const artists = (track.singers || '').replace(/\s+(?:feat\.?|featuring|with)\s+/gi, ', ');
  return {
    id: track.local_id ? `local/${track.local_id}` : track.source_id && track.track_id ?
      `${track.source_id}/${track.track_id}` : '',
    recording: savedRecordingKey({ ...track, singers: artists }),
    duration: durationSeconds(track.duration)
  };
}

function sameRecommendationIdentity(first, second) {
  if (!first || !second) return false;
  return Boolean(
    (first.id && first.id === second.id) ||
    (first.recording && first.recording === second.recording &&
      (!first.duration || !second.duration || Math.abs(first.duration - second.duration) <= 2))
  );
}

function recommendationStorageKey(identity, track) {
  return identity.id || (identity.recording ? `${identity.recording}#${identity.duration || 0}` :
    JSON.stringify([track?.song_name || '', track?.singers || '', track?.album || '']));
}

function readDailyPrefsStorage(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeDailyPrefsStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* Optional browser storage fallback. */ }
}

function normalizePrefItem(item) {
  if (!item || typeof item !== 'object') return null;
  const id = typeof item.id === 'string' ? item.id : '';
  const recording = typeof item.recording === 'string' ? item.recording : '';
  const duration = Number.isFinite(Number(item.duration)) ? Math.max(0, Number(item.duration)) : 0;
  if (!id && !recording) return null;
  return {
    key: typeof item.key === 'string' && item.key ? item.key : recommendationStorageKey({ id, recording, duration }, item),
    id,
    recording,
    duration,
    song_name: typeof item.song_name === 'string' ? item.song_name : '',
    singers: typeof item.singers === 'string' ? item.singers : '',
    album: typeof item.album === 'string' ? item.album : '',
    blockedAt: typeof item.blockedAt === 'string' ? item.blockedAt : '',
    day: typeof item.day === 'string' ? item.day : ''
  };
}

function loadDailyPreferences(day = dailyLocalDate()) {
  const savedDismissed = readDailyPrefsStorage(DAILY_DISMISSED_KEY);
  if (savedDismissed && savedDismissed.day === day && Array.isArray(savedDismissed.items)) {
    dailyDismissed = {
      version: DAILY_PREFS_VERSION,
      day,
      items: savedDismissed.items.map(normalizePrefItem).filter(Boolean)
    };
  } else {
    dailyDismissed = { version: DAILY_PREFS_VERSION, day, items: [] };
    if (savedDismissed && savedDismissed.day !== day) writeDailyPrefsStorage(DAILY_DISMISSED_KEY, dailyDismissed);
  }

  const savedBlocked = readDailyPrefsStorage(DAILY_BLOCKED_KEY);
  if (savedBlocked && Array.isArray(savedBlocked.items)) {
    dailyBlocked = {
      version: DAILY_PREFS_VERSION,
      items: savedBlocked.items.map(normalizePrefItem).filter(Boolean)
    };
  } else {
    dailyBlocked = { version: DAILY_PREFS_VERSION, items: [] };
  }
}

function getDailyBlockedSnapshot() {
  return dailyBlocked.items.map(item => ({ ...item }));
}

function mergeDailyBlockedItems(items) {
  let added = 0;
  for (const item of items) {
    if (!item?.song_name || !item.singers) continue;
    const identity = recommendationIdentity(item);
    const key = item.key || recommendationStorageKey(identity, item);
    if (/^[^/]+\/.+/.test(key)) identity.id = key;
    if (dailyBlocked.items.some(other => other.key === key || sameRecommendationIdentity(other, identity))) continue;
    dailyBlocked.items.push({ ...item, ...identity, key });
    added++;
  }
  if (added) writeDailyPrefsStorage(DAILY_BLOCKED_KEY, dailyBlocked);
  renderDailyBlockedPanel();
  return added;
}

function ensureDailyDismissedDate(day) {
  if (dailyDismissed.day !== day) {
    dailyDismissed = { version: DAILY_PREFS_VERSION, day, items: [] };
    writeDailyPrefsStorage(DAILY_DISMISSED_KEY, dailyDismissed);
  }
}

function isRecommendationDismissed(track, day) {
  ensureDailyDismissedDate(day);
  const identity = recommendationIdentity(track);
  return dailyDismissed.items.some(item => sameRecommendationIdentity(item, identity));
}

function isRecommendationBlocked(track) {
  const identity = recommendationIdentity(track);
  return dailyBlocked.items.some(item => sameRecommendationIdentity(item, identity));
}

function isRecommendationHidden(track, day) {
  return isRecommendationDismissed(track, day) || isRecommendationBlocked(track);
}

function indexHeardTrack({ id, recording, duration, day = '' }) {
  if (id && (!heardIds.has(id) || day < heardIds.get(id))) heardIds.set(id, day);
  if (!recording) return;
  if (!heardRecordings.has(recording)) heardRecordings.set(recording, new Map());
  const dates = heardRecordings.get(recording);
  if (!dates.has(duration) || day < dates.get(duration)) dates.set(duration, day);
}

function isRecommendationHeard(track, beforeDay) {
  const { id, recording, duration } = recommendationIdentity(track);
  const eligible = day => day !== undefined && (!beforeDay || day < beforeDay);
  return eligible(heardIds.get(id)) || [...(heardRecordings.get(recording) || [])].some(
    ([seconds, day]) => eligible(day) && (!seconds || !duration || Math.abs(seconds - duration) <= 2));
}

function isRecommendationHeardOnDay(track, targetDay) {
  const { id, recording, duration } = recommendationIdentity(track);
  if (id && heardIds.get(id) === targetDay) return true;
  return [...(heardRecordings.get(recording) || [])].some(
    ([seconds, day]) => day === targetDay && (!seconds || !duration || Math.abs(seconds - duration) <= 2));
}

function compareDailyRank(first, second) {
  const firstRank = Number.isInteger(first?.rank) ? first.rank : Number.MAX_SAFE_INTEGER;
  const secondRank = Number.isInteger(second?.rank) ? second.rank : Number.MAX_SAFE_INTEGER;
  return firstRank - secondRank;
}

function backfillDailyTracks(chart, existingTracks, day) {
  const counts = new Map();
  const results = [];
  const identities = [];
  const addIfUnique = track => {
    const identity = recommendationIdentity(track);
    if (identities.some(other => sameRecommendationIdentity(identity, other))) return false;
    if (chart?.explore_mode) {
      const artists = new Set(track.singers.normalize('NFKC').toLowerCase()
        .split(/[,、/&;]|\s+(?:feat\.?|featuring|with)\s+/)
        .map(name => name.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean));
      if ([...artists].some(name => counts.get(name) >= 2)) return false;
      artists.forEach(name => counts.set(name, (counts.get(name) || 0) + 1));
    }
    identities.push(identity);
    results.push(track);
    return true;
  };

  for (const track of existingTracks || []) {
    if (isRecommendationHidden(track, day)) continue;
    addIfUnique(track);
    if (results.length >= DAILY_LIMIT) break;
  }

  if (results.length < DAILY_LIMIT) {
    const candidates = [...(chart?.tracks || [])].sort(compareDailyRank);
    for (const track of candidates) {
      if (isRecommendationHeard(track, chart?.explore_mode ? undefined : day) || isRecommendationHidden(track, day)) continue;
      addIfUnique(track);
      if (results.length >= DAILY_LIMIT) break;
    }
  }

  return results.sort(compareDailyRank);
}

function selectDailyTracks(chart, day) {
  return backfillDailyTracks(chart, [], day);
}

function openDailyStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('soundtrack-daily-recommendations', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('daily');
      const heard = request.result.createObjectStore('heard');
      for (const track of libraryData.recent) {
        const identity = recommendationIdentity(track);
        if (identity.id || identity.recording) heard.put(identity, JSON.stringify(identity));
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function dailyTransaction(db, store, mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = operation(tx.objectStore(store));
    tx.oncomplete = () => resolve(result.result);
    tx.onabort = tx.onerror = () => reject(tx.error || result.error);
  });
}

function enqueueDailyMutation(category, day, task) {
  const key = `${category}/${day}`;
  const previous = dailyMutations.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  const tracked = next.finally(() => {
    if (dailyMutations.get(key) === tracked) dailyMutations.delete(key);
  });
  dailyMutations.set(key, tracked);
  return next;
}

function formatDailyFetchedAt(fetchedAt) {
  if (!fetchedAt) return '更新时间未知';
  const date = new Date(fetchedAt);
  if (Number.isNaN(date.getTime())) return '更新时间未知';
  const today = dailyLocalDate();
  const datePart = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
  const timePart = [date.getHours(), date.getMinutes()]
    .map(value => String(value).padStart(2, '0')).join(':');
  return datePart === today ? `更新于 ${timePart}` : `更新于 ${datePart} ${timePart}`;
}

function syncDailyTracksWithPreferences(daily, day) {
  const nextTracks = backfillDailyTracks(daily.chart, daily.tracks, day);
  const sameOrder = nextTracks.length === (daily.tracks || []).length &&
    nextTracks.every((track, index) => {
      const current = daily.tracks[index];
      return current && current.rank === track.rank &&
        sameRecommendationIdentity(recommendationIdentity(current), recommendationIdentity(track));
    });
  return sameOrder ? daily : { ...daily, tracks: nextTracks };
}

async function readDailyChart(category, day, retry) {
  const db = await dailyStorage;
  const saved = await dailyTransaction(db, 'daily', 'readonly', store => store.get(category));
  const personal = category === 'personal';
  const sameDay = saved?.day === day && (!personal || (!retry && saved.chart.explore_mode === personalMode));
  const upgrade = sameDay && !saved.stale && category !== 'global' &&
    !saved.metadataChecked && !saved.chart.metadata_version;
  if (sameDay && (!retry || !saved.stale) && !upgrade) {
    const synced = syncDailyTracksWithPreferences(saved, day);
    if (synced !== saved && day === dailyLocalDate()) {
      await dailyTransaction(db, 'daily', 'readwrite', store => store.put(synced, category));
    }
    return synced;
  }

  let chart;
  let stale = false;
  let fetchedAt = saved?.fetchedAt || '';
  let staleReason = '';
  try {
    if (personal && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') throw new Error('仅限本机生成推荐');
    const response = personal ? await fetch('/api/recommendations/personal', {
      method: 'POST', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(personalPayload(retry ? saved?.tracks : [])), signal: AbortSignal.timeout(16000)
    }) : await fetch(`/api/recommendations/chart/${category}`, { signal: AbortSignal.timeout(upgrade ? 6500 : 24000) });
    if (!response.ok) throw new Error('无法获取榜单');
    chart = await response.json();
    fetchedAt = new Date().toISOString();
  } catch (error) {
    if (!saved?.chart) throw error;
    chart = saved.chart;
    stale = true;
    staleReason = navigator.onLine === false ? 'offline' : 'upstream';
  }

  let daily;
  if (upgrade) {
    const key = track => JSON.stringify([track.track_id, track.song_name, track.singers]);
    const tracks = new Map(chart.tracks.map(track => [key(track), track]));
    const withNativeMetadata = track => {
      const fresh = tracks.get(key(track));
      return fresh ? { ...track, cover_url: fresh.cover_url, qq_song_id: fresh.qq_song_id } : track;
    };
    const merged = {
      ...saved,
      metadataChecked: true,
      stale,
      staleReason: stale ? staleReason : '',
      fetchedAt: stale ? (saved.fetchedAt || '') : fetchedAt,
      chart: { ...saved.chart, tracks: saved.chart.tracks.map(withNativeMetadata) },
      tracks: saved.tracks.map(withNativeMetadata)
    };
    daily = syncDailyTracksWithPreferences(merged, day);
  } else {
    daily = {
      day,
      chart,
      stale,
      staleReason: stale ? staleReason : '',
      fetchedAt: stale ? (saved?.fetchedAt || '') : fetchedAt,
      tracks: selectDailyTracks(chart, day)
    };
  }

  if (day !== dailyLocalDate()) return daily;
  await dailyTransaction(db, 'daily', 'readwrite', store => store.put(daily, category));
  return daily;
}

function applyDailyMetadata(row, track, details) {
  if (details?.duration && !track.duration) track.duration=details.duration;
  const album = track.album || details?.album;
  const duration = track.duration || details?.duration;
  const url = track.cover_url || details?.cover_url;
  if (album) row.querySelector('.r-album').textContent = album;
  if (duration) row.querySelector('.r-dur').textContent = duration;
  const cover = row.querySelector('.r-cover');
  if (!url || cover.querySelector('img')) return;
  const image = document.createElement('img');
  const placeholder = cover.querySelector('.ph');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.fetchPriority = 'low';
  image.referrerPolicy = 'no-referrer';
  image.onload = () => { placeholder.hidden = true; };
  image.onerror = () => { image.remove(); };
  cover.prepend(image);
  image.src = url;
}

async function loadDailyMetadata() {
  if (loadingDailyMetadata) return;
  loadingDailyMetadata = true;
  try {
    while (activePane === 'daily' && displayedDaily) {
      const pending = [...dailyRows].find(([key, { track }]) =>
        !dailyTrackMetadata.has(key) && (!track.cover_url || !track.album || !track.duration));
      if (!pending) break;
      const [key, { track }] = pending;
      let details = null;
      try {
        const response = await fetch('/api/recommendations/metadata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ song_name: track.song_name, singers: track.singers, album: track.album || '',
            youtube_fallback: enabledPlatforms.has('YouTubeMusicClient'),
            seconds: durationSeconds(track.duration), qq_song_id: track.qq_song_id || '' }),
          signal: AbortSignal.timeout(13500)
        });
        if (response.ok) details = await response.json();
      } catch { /* The recommendation remains available with its chart data. */ }
      if (dailyTrackMetadata.size >= 256) dailyTrackMetadata.delete(dailyTrackMetadata.keys().next().value);
      dailyTrackMetadata.set(key, details);
      const current = dailyRows.get(key);
      if (current && details) applyDailyMetadata(current.row, current.track, details);
    }
  } finally {
    loadingDailyMetadata = false;
  }
}

function downloadDailyTrack(track, button) {
  if (button.classList.contains('busy')) return;
  const download = source => {
    button.title = '下载';
    tracks.set(source.token, source);
    startDownload(source.token, button);
  };
  const source = findQueuedTrack(track);
  if (source?.token) {
    download(source);
    return;
  }
  button.classList.add('busy');
  button.title = '正在查找可下载音源';
  lookupQueuedTrack(track, download, () => {
    button.classList.remove('busy');
    button.title = '下载';
    toast(`当前音源暂未找到可下载的《${track.song_name}》`);
  });
}

function ensureDailyTrackDetail(row) {
  let details = row.querySelector('.daily-track-detail');
  if (details) return details;
  const artist = row.querySelector('.artist');
  details = document.createElement('div');
  details.className = 'daily-track-detail';
  artist.replaceWith(details);
  details.append(artist);
  return details;
}

function addDailyYouTubeLink(row, track) {
  const video = officialYouTubeVideos.get(libraryKey(track));
  const url = new URL(video ? 'https://www.youtube.com/watch' : 'https://www.youtube.com/results');
  if (video) url.searchParams.set('v', video);
  else url.searchParams.set('search_query', `${track.song_name} ${track.singers} official audio`);

  const link = document.createElement('a');
  link.className = 'daily-youtube';
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'YouTube ↗';
  link.title = video ? '在 YouTube 打开官方版' : '在 YouTube 搜索官方音源';
  link.setAttribute('aria-label', link.title);
  if (windowHost) {
    link.onclick = async event => {
      event.preventDefault();
      if (event.detail > 1) return;
      try {
        const response = await fetch('/api/recommendations/open-youtube', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: link.href })
        });
        if (!response.ok) throw new Error('Browser launch failed');
      } catch {
        toast('无法打开浏览器，可右键复制 YouTube 链接');
      }
    };
  }

  ensureDailyTrackDetail(row).append(link);
}

function addDailyFeedbackActions(row, track) {
  const controls = document.createElement('span');
  controls.className = 'daily-row-actions';

  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'daily-row-btn daily-dismiss-btn';
  dismissBtn.textContent = '不感兴趣';
  dismissBtn.title = '今天不再推荐这首歌（次日恢复）';
  dismissBtn.setAttribute('aria-label', `不感兴趣：${track.song_name}`);
  dismissBtn.onclick = event => {
    event.stopPropagation();
    dismissDailyTrack(track);
  };

  const blockBtn = document.createElement('button');
  blockBtn.type = 'button';
  blockBtn.className = 'daily-row-btn daily-block-btn';
  blockBtn.textContent = '屏蔽单曲';
  blockBtn.title = '跨日不再推荐这首歌（可在已屏蔽列表解除）';
  blockBtn.setAttribute('aria-label', `屏蔽单曲：${track.song_name}`);
  blockBtn.onclick = event => {
    event.stopPropagation();
    blockDailyTrack(track);
  };

  controls.append(dismissBtn, blockBtn);
  ensureDailyTrackDetail(row).append(controls);
}

function hideDailyUndoBar() {
  if (dailyUndoTimer) {
    clearTimeout(dailyUndoTimer);
    dailyUndoTimer = null;
  }
  dailyUndoState = null;
  const bar = $('#dailyUndoBar');
  if (bar) bar.hidden = true;
}

function showDailyUndoBar(message, state) {
  if (dailyUndoTimer) clearTimeout(dailyUndoTimer);
  dailyUndoState = state;
  const bar = $('#dailyUndoBar');
  const text = $('#dailyUndoText');
  if (!bar || !text) return;
  text.textContent = message;
  bar.hidden = false;
  dailyUndoTimer = setTimeout(() => {
    dailyUndoTimer = null;
    dailyUndoState = null;
    bar.hidden = true;
  }, 6500);
}

function renderDailyBlockedPanel() {
  const countEl = $('#dailyBlockedCount');
  const clearBtn = $('#dailyBlockedClear');
  const emptyEl = $('#dailyBlockedEmpty');
  const listEl = $('#dailyBlockedList');
  const items = dailyBlocked.items;

  if (countEl) {
    countEl.textContent = String(items.length);
    countEl.hidden = items.length === 0;
  }
  if (clearBtn) clearBtn.hidden = items.length === 0;
  if (emptyEl) emptyEl.hidden = items.length > 0;
  if (!listEl) return;

  const rows = items.map(item => {
    const li = document.createElement('li');
    li.className = 'daily-blocked-item';

    const info = document.createElement('div');
    info.className = 'daily-blocked-info';
    const name = document.createElement('span');
    name.className = 'daily-blocked-name';
    name.textContent = item.song_name || '未知曲目';
    const meta = document.createElement('span');
    meta.className = 'daily-blocked-meta';
    meta.textContent = [item.singers, item.album, item.blockedAt ? `屏蔽于 ${item.blockedAt}` : ''].filter(Boolean).join(' · ');
    info.append(name, meta);

    const unblock = document.createElement('button');
    unblock.type = 'button';
    unblock.className = 'playlist-action';
    unblock.textContent = '解除屏蔽';
    unblock.onclick = () => unblockDailyTrack(item.key);

    li.append(info, unblock);
    return li;
  });
  listEl.replaceChildren(...rows);
}

function buildDailyStatusText(daily) {
  const tracks = daily.tracks || [];
  const day = daily.day || dailyLocalDate();
  const heardToday = tracks.filter(track => isRecommendationHeardOnDay(track, day)).length;
  const stateLabel = daily.stale
    ? (daily.staleReason === 'offline' || navigator.onLine === false ? '离线回退（沿用缓存）' : '获取失败（沿用缓存）')
    : '已更新';
  const countLabel = tracks.length
    ? (heardToday ? `${tracks.length} 首（今日已听 ${heardToday}/${tracks.length}）` : `${tracks.length} 首`)
    : '今天没有符合条件的推荐';
  return [
    daily.chart?.title,
    daily.chart?.date ? `榜单 ${daily.chart.date}` : '',
    formatDailyFetchedAt(daily.fetchedAt),
    stateLabel,
    countLabel
  ].filter(Boolean).join(' · ');
}

function renderDailyChart(daily) {
  updatePersonalControls(false, daily.chart.profile_summary);
  const tracks = daily.tracks || [];
  const statusEl = $('#dailyStatus');
  statusEl.textContent = buildDailyStatusText(daily);
  statusEl.dataset.state = daily.stale ? 'stale' : 'ok';
  $('#dailyRetry').hidden = !daily.stale;

  const refreshBtn = $('#dailyRefresh');
  if (refreshBtn) refreshBtn.hidden = !daily.chart;

  const playAll = $('#dailyPlay');
  playAll.hidden = !tracks.length;
  playAll.onclick = () => startQueue(tracks, 0);

  const queueAll = $('#dailyQueue');
  queueAll.hidden = !tracks.length;
  queueAll.onclick = () => {
    if (!playbackQueue) {
      playbackQueue = createPlaybackQueue(null, [], -1);
      resetShuffle();
    }
    const added = appendMissingQueueTracks(tracks);
    toast(added ? `已加入播放队列 ${added} 首` : '这些歌曲已在播放队列中');
  };

  dailyRows = new Map();
  const rows = tracks.map((track, index) => {
    const row = createTrackRow(track, {
      rank: track.rank,
      play: () => startQueue(tracks, index),
      download: button => downloadDailyTrack(track, button)
    });
    if (selectedDailyChart === 'western' || selectedDailyChart === 'global') addDailyYouTubeLink(row, track);
    if (selectedDailyChart === 'personal' && track.reason) {
      const badge = document.createElement('span');
      badge.className = 'daily-reason';
      badge.textContent = track.reason;
      ensureDailyTrackDetail(row).append(badge);
    }
    addDailyFeedbackActions(row, track);
    const key = JSON.stringify([track.song_name, track.singers, track.album, track.duration, track.qq_song_id]);
    dailyRows.set(key, { track, row });
    applyDailyMetadata(row, track, dailyTrackMetadata.get(key));
    return row;
  });
  $('#dailyTracks').replaceChildren(...rows);
  loadDailyMetadata();
  startDailyScout();
}

async function syncAllCachedDailySnapshots(day) {
  const categories = [...dailySnapshots.keys()];
  for (const category of categories) {
    const cached = dailySnapshots.get(category);
    if (!cached || cached.day !== day) continue;
    await enqueueDailyMutation(category, day, async () => {
      if (day !== dailyLocalDate()) return;
      const current = dailySnapshots.get(category);
      if (!current || current.day !== day) return;
      const updated = syncDailyTracksWithPreferences(current, day);
      if (updated === current) return;
      dailySnapshots.set(category, updated);
      const db = await dailyStorage;
      await dailyTransaction(db, 'daily', 'readwrite', store => store.put(updated, category));
      if (selectedDailyChart === category && displayedDaily?.day === day) {
        displayedDaily = updated;
        renderDailyChart(updated);
      }
    });
  }
}

async function mutateCurrentDailySnapshot(category, day, mutator) {
  return enqueueDailyMutation(category, day, async () => {
    if (day !== dailyLocalDate()) return null;
    const db = await dailyStorage;
    const base = dailySnapshots.get(category) ||
      await dailyTransaction(db, 'daily', 'readonly', store => store.get(category));
    if (!base || base.day !== day) return null;
    const updated = mutator(base);
    if (!updated) return base;
    await dailyTransaction(db, 'daily', 'readwrite', store => store.put(updated, category));
    if (day !== dailyLocalDate()) return null;
    dailySnapshots.set(category, updated);
    if (selectedDailyChart === category) {
      displayedDaily = updated;
      renderDailyChart(updated);
    }
    return updated;
  });
}

async function dismissDailyTrack(track) {
  const category = selectedDailyChart;
  const day = dailyLocalDate();
  if (!category || !displayedDaily || displayedDaily.day !== day) return;
  ensureDailyDismissedDate(day);
  const identity = recommendationIdentity(track);
  const key = recommendationStorageKey(identity, track);
  if (!dailyDismissed.items.some(item => sameRecommendationIdentity(item, identity))) {
    dailyDismissed.items.push({
      key,
      ...identity,
      song_name: track.song_name || '',
      singers: track.singers || '',
      album: track.album || '',
      day
    });
    writeDailyPrefsStorage(DAILY_DISMISSED_KEY, dailyDismissed);
  }
  const previousTracks = [...(displayedDaily.tracks || [])];
  await syncAllCachedDailySnapshots(day);
  showDailyUndoBar(`已隐藏《${track.song_name}》（今日不再推荐，已自动补位）`, {
    kind: 'dismiss',
    category,
    day,
    key,
    track,
    previousTracks
  });
}

async function blockDailyTrack(track) {
  const category = selectedDailyChart;
  const day = dailyLocalDate();
  if (!category || !displayedDaily || displayedDaily.day !== day) return;
  const identity = recommendationIdentity(track);
  const key = recommendationStorageKey(identity, track);
  if (!dailyBlocked.items.some(item => sameRecommendationIdentity(item, identity))) {
    dailyBlocked.items.unshift({
      key,
      ...identity,
      song_name: track.song_name || '',
      singers: track.singers || '',
      album: track.album || '',
      blockedAt: day
    });
    writeDailyPrefsStorage(DAILY_BLOCKED_KEY, dailyBlocked);
  }
  renderDailyBlockedPanel();
  const previousTracks = [...(displayedDaily.tracks || [])];
  await syncAllCachedDailySnapshots(day);
  showDailyUndoBar(`已屏蔽《${track.song_name}》（跨日不再推荐，已自动补位）`, {
    kind: 'block',
    category,
    day,
    key,
    track,
    previousTracks
  });
}

async function undoDailyFeedback() {
  const state = dailyUndoState;
  if (!state) return;
  hideDailyUndoBar();
  const day = dailyLocalDate();
  const identity = recommendationIdentity(state.track);
  if (state.kind === 'dismiss') {
    ensureDailyDismissedDate(day);
    dailyDismissed.items = dailyDismissed.items.filter(item =>
      item.key !== state.key && !sameRecommendationIdentity(item, identity));
    writeDailyPrefsStorage(DAILY_DISMISSED_KEY, dailyDismissed);
  } else if (state.kind === 'block') {
    dailyBlocked.items = dailyBlocked.items.filter(item =>
      item.key !== state.key && !sameRecommendationIdentity(item, identity));
    writeDailyPrefsStorage(DAILY_BLOCKED_KEY, dailyBlocked);
    renderDailyBlockedPanel();
  }
  if (state.day !== day) {
    toast(`已撤销《${state.track.song_name}》的隐藏设置`);
    return;
  }
  await mutateCurrentDailySnapshot(state.category, day, base => {
    const restored = backfillDailyTracks(base.chart, state.previousTracks, day);
    return { ...base, tracks: restored };
  });
  toast(`已恢复《${state.track.song_name}》`);
}

function unblockDailyTrack(key) {
  const removed = dailyBlocked.items.find(item => item.key === key);
  if (!removed) return;
  dailyBlocked.items = dailyBlocked.items.filter(item => item.key !== key);
  writeDailyPrefsStorage(DAILY_BLOCKED_KEY, dailyBlocked);
  renderDailyBlockedPanel();
  toast(`已解除屏蔽《${removed.song_name || '该曲目'}》，将在下次补位或次日推荐生效`);
}

function clearBlockedDailyTracks() {
  if (!dailyBlocked.items.length) return;
  dailyBlocked = { version: DAILY_PREFS_VERSION, items: [] };
  writeDailyPrefsStorage(DAILY_BLOCKED_KEY, dailyBlocked);
  renderDailyBlockedPanel();
  toast('已清空屏蔽列表，解除的曲目将在下次补位或次日推荐生效');
}

async function refreshDailyBackfill() {
  const category = selectedDailyChart;
  const day = dailyLocalDate();
  if (!category || !displayedDaily) return;
  if (displayedDaily.day !== day) {
    await showDailyChart(category);
    return;
  }
  const beforeCount = (displayedDaily.tracks || []).length;
  const updated = await mutateCurrentDailySnapshot(category, day, base => {
    const nextTracks = backfillDailyTracks(base.chart, base.tracks, day);
    return { ...base, tracks: nextTracks };
  });
  if (!updated) return;
  const added = Math.max(0, updated.tracks.length - beforeCount);
  if (added > 0) toast(`已补位 ${added} 首推荐曲目`);
  else if (updated.tracks.length >= DAILY_LIMIT) toast('当前推荐已满 10 首');
  else toast('暂无更多可补位的候选曲目');
}

async function showDailyChart(category, retry = false) {
  stopDailyScout();
  const selection = ++dailySelection;
  selectedDailyChart = category;
  updatePersonalControls(true);
  displayedDaily = null;
  dailyRows.clear();
  dailyChartButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dailyChart === category)));
  $('#dailyTracks').replaceChildren();
  $('#dailyPlay').hidden = $('#dailyQueue').hidden = $('#dailyRetry').hidden = true;
  if ($('#dailyRefresh')) $('#dailyRefresh').hidden = true;
  const statusEl = $('#dailyStatus');
  statusEl.textContent = '正在读取榜单…';
  statusEl.dataset.state = 'loading';
  dailyChartStates.set(category, { state: 'loading' });

  const day = dailyLocalDate();
  dailySelectionDate = day;
  ensureDailyDismissedDate(day);
  const personal = category === 'personal';
  const key = personal ? `personal/${day}/${personalMode}/${retry ? 'regen' : 'normal'}` : `${category}/${day}/${retry ? 'retry' : 'normal'}`;
  const snapshot = dailySnapshots.get(category);
  if (snapshot?.day === day && (personal ?
    !retry && !dailyRequests.has(key) && snapshot.chart.explore_mode === personalMode : !retry || !snapshot.stale)) {
    const synced = syncDailyTracksWithPreferences(snapshot, day);
    if (synced !== snapshot) {
      dailySnapshots.set(category, synced);
      dailyStorage.then(db => dailyTransaction(db, 'daily', 'readwrite', store => store.put(synced, category))).catch(() => {});
    }
    dailyChartStates.set(category, { state: synced.stale ? 'stale' : 'ok' });
    displayedDaily = synced;
    renderDailyChart(synced);
    return;
  }
  if (!dailyRequests.has(key)) {
    dailyRequests.set(key, readDailyChart(category, day, retry).finally(() => dailyRequests.delete(key)));
  }
  try {
    const daily = await dailyRequests.get(key);
    if (selection !== dailySelection || day !== dailyLocalDate()) return;
    dailySnapshots.set(category, daily);
    dailyChartStates.set(category, { state: daily.stale ? 'stale' : 'ok' });
    displayedDaily = daily;
    renderDailyChart(daily);
  } catch {
    if (selection !== dailySelection || day !== dailyLocalDate()) return;
    const offline = navigator.onLine === false;
    updatePersonalControls();
    dailyChartStates.set(category, { state: 'error', offline });
    statusEl.textContent = offline ? '当前处于离线状态，且该榜暂无可用缓存。' : '该榜暂时无法读取，其他榜单不受影响。';
    statusEl.dataset.state = 'error';
    $('#dailyRetry').hidden = false;
  }
}

function refreshDailyDate() {
  const today = dailyLocalDate();
  ensureDailyDismissedDate(today);
  if (activePane === 'daily' && selectedDailyChart && dailySelectionDate !== today) {
    hideDailyUndoBar();
    showDailyChart(selectedDailyChart);
  } else if (activePane === 'daily') {
    loadDailyMetadata();
  }
}

function scheduleDailyRefresh() {
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  setTimeout(() => {
    refreshDailyDate();
    scheduleDailyRefresh();
  }, tomorrow - now);
}

function startRecommendationListening(media, track, attempt) {
  if (!track) return;
  const listening = listeningSessions.get(media);
  if (listening?.attempt === attempt && listening.track === track) {
    listening.position = media.currentTime;
  } else {
    if (listening && !listening.completed && listening.seconds >= 1 && listening.seconds < 30 &&
        !sameRecommendationIdentity(recommendationIdentity(listening.track), recommendationIdentity(track))) {
      recordPersonalSignal('skipped', listening.track);
    }
    listeningSessions.set(media, { track, attempt, position: media.currentTime, seconds: 0, recorded: false });
  }
}

function interruptRecommendationListening(media) {
  const listening = listeningSessions.get(media);
  if (listening) listening.position = null;
}

function updateRecommendationListening(media, ended = false) {
  const listening = listeningSessions.get(media);
  if (!listening || media.seeking || (!ended && (media.paused || media.readyState < 2))) return;
  const position = media.currentTime;
  const elapsed = listening.position === null ? 0 : position - listening.position;
  listening.position = position;
  if (elapsed > 0) listening.seconds += elapsed / media.playbackRate;
  if (ended && !listening.completed && media.duration > 0 && listening.seconds >= media.duration * .85) {
    listening.completed = true;
    recordPersonalSignal('completed', listening.track);
  }
  if (listening.recorded) return;
  const completedShortTrack = ended && media.duration > 0 && media.duration < 30 && listening.seconds >= media.duration - 0.25;
  if (listening.seconds < 30 && !completedShortTrack) return;
  listening.recorded = true;
  const heard = [listening.track];
  if (Number.isInteger(listening.attempt?.queueEntry?.rank)) heard.push(listening.attempt.queueEntry);
  const identities = heard.map(recommendationIdentity).filter(identity => identity.id || identity.recording);
  if (!identities.length) return;
  const day = dailyLocalDate();
  identities.forEach(identity => indexHeardTrack({ ...identity, day }));
  if (activePane === 'daily' && displayedDaily?.day === day) {
    const statusEl = $('#dailyStatus');
    if (statusEl) statusEl.textContent = buildDailyStatusText(displayedDaily);
  }
  dailyStorage.then(db => dailyTransaction(db, 'heard', 'readwrite', store => {
    let request;
    for (const identity of identities) {
      const key = JSON.stringify(identity);
      request = store.get(key);
      request.onsuccess = event => {
        const existing = event.target.result;
        if (!existing || existing.day > day) store.put({ ...identity, day }, key);
      };
    }
    return request;
  }))
    .catch(() => toast('无法保存已听记录'));
}

function initRecommendations() {
  $('#dailyPersonal').onclick = event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.explore) {
      if (button.dataset.explore === personalMode) return;
      personalMode = button.dataset.explore;
      writeDailyPrefsStorage(PERSONAL_MODE_KEY, personalMode);
    }
    hideDailyUndoBar();
    showDailyChart('personal', true);
  };
  loadDailyPreferences(dailyLocalDate());
  renderDailyBlockedPanel();

  dailyStorage = openDailyStorage().then(async db => {
    const heard = await dailyTransaction(db, 'heard', 'readonly', store => store.getAll());
    heard.forEach(indexHeardTrack);
    return db;
  });
  dailyStorage.catch(() => {});

  dailyChartButtons.forEach(button => {
    button.onclick = () => showDailyChart(button.dataset.dailyChart);
  });
  $('#dailyRetry').onclick = () => showDailyChart(selectedDailyChart, true);

  const refreshBtn = $('#dailyRefresh');
  if (refreshBtn) refreshBtn.onclick = () => refreshDailyBackfill();

  const undoBtn = $('#dailyUndoBtn');
  if (undoBtn) undoBtn.onclick = () => undoDailyFeedback();
  const undoClose = $('#dailyUndoClose');
  if (undoClose) undoClose.onclick = () => hideDailyUndoBar();

  const blockedToggle = $('#dailyBlockedToggle');
  const blockedPanel = $('#dailyBlockedPanel');
  const setBlockedOpen = open => {
    if (!blockedPanel || !blockedToggle) return;
    blockedPanel.hidden = !open;
    blockedToggle.setAttribute('aria-expanded', String(open));
  };
  if (blockedToggle) blockedToggle.onclick = () => setBlockedOpen(blockedPanel.hidden);
  const blockedClose = $('#dailyBlockedClose');
  if (blockedClose) blockedClose.onclick = () => setBlockedOpen(false);
  const blockedClear = $('#dailyBlockedClear');
  if (blockedClear) blockedClear.onclick = () => clearBlockedDailyTracks();

  window.addEventListener('focus', refreshDailyDate);
  scheduleDailyRefresh();
}

// Only the visible chart has a scout. Playback and explicit searches always take precedence.
let dailyScoutCancel=null, dailyScoutTimer=0;
function stopDailyScout() {
  clearTimeout(dailyScoutTimer);
  dailyScoutTimer=0;
  lastDailyQueue=null;
  dailyScoutCancel?.();
  dailyScoutCancel=null;
}
function refreshDailyMatches() {
  if(document.hidden || activePane!=='daily')return;
  for (const item of dailyRows.values()) {
    const {track,row}=item;
    const cached=cachedQueueTracks.get(track);
    const upcoming=upcomingTracks.find(u=>u.selected===track);
    const found=[cached,upcoming?.track,playbackQueue?.discovered.get(track),dailyMatches.get(track)].find(t=>t && sourceAvailable(t));
    const usable=found && sourceAvailable(found);
    const badge=row.querySelector('.r-src .tag');
    const state = usable && found.preview_only ? '仅试听' :
      cached && cached===found ? '已缓存' : usable && found.full_checked ? '时长匹配' :
      usable ? '已匹配' : item.busy || upcoming?.cancelLookup || capacityJob?.song===track || playbackQueue?.pending===track ? '匹配中' :
      item.checked ? '待换源' : '等待匹配';
    if (badge.textContent!==state) badge.textContent=state;
    badge.dataset.match=state;
    badge.title=usable ? recordingSourceName(found) : state==='待换源' ? '快速匹配未命中，播放时将扩大搜索' : state;
  }
}
function startDailyScout() {
  stopDailyScout();
  refreshDailyMatches();
  scheduleDailyScout(650);
}

// reportCapacityCache also runs on timeupdate. Only wake a dormant chart on a change.
let lastDailyQueue = null;
function notifyDailyQueueChange() {
  if (document.hidden || activePane !== 'daily' || !dailyRows.size) return;
  const next = firstUpcomingTrack();
  const prev = lastDailyQueue;
  if (prev && prev.job === capacityJob && prev.count === cachedQueueTracks.size &&
      prev.queue === playbackQueue && prev.current === currentTrack &&
      prev.next === next && prev.status === next?.status && prev.track === next?.track) return;
  lastDailyQueue = { job: capacityJob, count: cachedQueueTracks.size, queue: playbackQueue,
    current: currentTrack, next, status: next?.status, track: next?.track };
  if (!dailyScoutTimer && !dailyScoutCancel) {
    refreshDailyMatches();
    scheduleDailyScout();
  }
}

function scheduleDailyScout(delay=1100) {
  if(document.hidden || activePane!=='daily' || dailyScoutTimer || !dailyRows.size)return;
  const pending=upcomingTracks.some(u=>!u.unavailable && !upcomingReady(u));
  const unchecked=[...dailyRows.values()].some(x=>!x.checked && !cachedQueueTracks.has(x.track));
  if(!dailyScoutCancel && !capacityJob && !pending && !unchecked)return;
  const generation=dailySelection;
  dailyScoutTimer=setTimeout(()=>{
    dailyScoutTimer=0;
    if(document.hidden || generation!==dailySelection || activePane!=='daily')return;
    refreshDailyMatches();
    if(dailyScoutCancel || searchES || savedLookup || !enabledPlatforms.size ||
        upcomingTracks.some(u=>!u.unavailable && !upcomingReady(u)))return scheduleDailyScout();
    const item=[...dailyRows.values()].find(x=>!x.checked && !x.busy && capacityJob?.song!==x.track && !cachedQueueTracks.has(x.track));
    if(!item)return scheduleDailyScout();
    const selected=item.track;
    const done=track=>{
      if(generation!==dailySelection || !item.busy)return;
      clearTimeout(dailyScoutTimer);
      dailyScoutTimer=0;
      dailyScoutCancel=null;
      item.busy=false;
      item.checked=true;
      if(track)dailyMatches.set(selected,track);
      refreshDailyMatches();
      scheduleDailyScout();
    };
    item.busy=true;
    const found=findQueuedTrack(selected);
    if(found)return done(found);
    const cancel=lookupQueuedTrack(selected,done,()=>done(findQueuedTrack(selected,true)),null,null,false,true);
    if(item.busy) {
      dailyScoutCancel=()=>{item.busy=false;cancel();};
      refreshDailyMatches();
      scheduleDailyScout();
    }
  },delay);
}

document.addEventListener('visibilitychange',()=>{
  if(document.hidden) {
    clearTimeout(dailyScoutTimer);
    dailyScoutTimer=0;
  } else if(activePane==='daily') {
    refreshDailyMatches();
    scheduleDailyScout(650);
  }
});

