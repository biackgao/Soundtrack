'use strict';

const libraryData = {
  likes: readTrackList('likes'),
  recent: readTrackList('recent'),
  local: []
};
let activePane = 'home';
let openPlaylistId = null;
let libraryFilterQuery = '';
let libraryRenderTarget = null;
let savedLookup = null;
let playbackQueue = null;
const playedQueueTracks = new WeakMap();
const playedOnlineTracks = new Map();

function trackListKey(name) {
  // Keep likes under the earlier key so existing hearts stay selected.
  return `soundtrack.${name === 'likes' ? 'favorites' : name}`;
}

function readTrackList(name) {
  try {
    const items = JSON.parse(localStorage.getItem(trackListKey(name)));
    return Array.isArray(items) ? items.filter(item => typeof item?.song_name === 'string' && typeof item.singers === 'string') : [];
  } catch {
    return [];
  }
}

function saveTrackList(name, items) {
  libraryData[name] = items;
  updateLibraryCounts();
  try { localStorage.setItem(trackListKey(name), JSON.stringify(items)); }
  catch { toast('当前窗口无法保存记录'); return false; }
  return true;
}

function normalizeTrackText(text) {
  return (text || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

function libraryKey(track) {
  if (track.local_id) return track.local_id;
  if (track.webdav_id) return track.webdav_id;
  return `${normalizeTrackText(track.song_name)}|${normalizeTrackText(track.singers)}`;
}

function describeTrack(track) {
  const known = sourceLabels(track.known_sources);
  return {
    song_name: track.song_name,
    singers: track.singers,
    album: track.album || '',
    duration: track.duration || '',
    source_id: track.source_id || '',
    source_label: track.source_label || '',
    ...(known.length ? { known_sources: known } : {}),
    ...(track.isrc ? {isrc:track.isrc} : {}),
    track_id: track.track_id || '',
    ...(typeof track.netease_id === 'string' && /^[0-9]{1,20}$/.test(track.netease_id)
      ? { netease_id: track.netease_id } : {}),
    ...(track.local_id ? { local_id: track.local_id, ext: track.ext, file_name: track.file_name } : {}),
    ...(track.webdav_id ? { webdav_id: track.webdav_id, ext: track.ext } : {})
  };
}

function savedRecordingKey(track) {
  return recordingKey({
    ...track, song_name: normalizeTrackText(track.song_name),
    singers: recordingText(track.singers).split(/[,、;/&]/u).map(normalizeTrackText).join(',')
  });
}

function isSameTrack(saved, track) {
  if (saved.qq_song_id && saved.qq_song_id === track.qq_song_id) return true;
  if (saved.track_id && saved.source_id === track.source_id && saved.track_id === track.track_id) return true;
  return recordingScore(saved,track)>=85;
}

function sourceLabels(labels) {
  if (!Array.isArray(labels)) return [];
  return [...new Set(labels.filter(label => typeof label === 'string').map(label => label.trim()).filter(Boolean))].slice(0, 5);
}

function renderTrackSources(element, song) {
  const labels = sourceLabels([...sourceLabels(song.known_sources), song.source_label]);
  element.title = element.textContent = labels.join(' · ');
}

function recordTrackKnownSources(target, labels) {
  const latest = sourceLabels(labels);
  if (!target || target.local_id || !latest.length) return;
  let changed = false;
  libraryData.likes.forEach((song, index) => {
    if (song.local_id || !isSameTrack(song, target)) return;
    const known = sourceLabels([...latest, ...sourceLabels(song.known_sources), song.source_label]);
    if (JSON.stringify(known) === JSON.stringify(song.known_sources)) return;
    song.known_sources = known;
    changed = true;
    if (activePane === 'likes') {
      const element = $('#libraryTracks').children[index]?.querySelector('.library-track-source');
      if (element) renderTrackSources(element, song);
    }
  });
  if (changed) saveTrackList('likes', libraryData.likes);
}

function updateLibraryCounts() {
  for (const [name, id] of [['likes', 'likeCount'], ['recent', 'recentCount']]) {
    const badge = document.getElementById(id);
    const count = libraryData[name].length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }
}

function setFavoriteState(button, saved) {
  const label = saved ? '取消喜欢' : '喜欢';
  button.setAttribute('aria-pressed', String(saved));
  button.setAttribute('aria-label', label);
  button.title = label;
}

function bindFavorite(button, track) {
  const key = libraryKey(track);
  button.dataset.favoriteKey = key;
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.6c0 4.1-8.8 9-8.8 9S3.2 12.7 3.2 8.6A4.2 4.2 0 0 1 12 7.1a4.2 4.2 0 0 1 8.8 1.5z"/></svg>';
  setFavoriteState(button, libraryData.likes.some(item => libraryKey(item) === key));
  button.onclick = () => {
    const remaining = libraryData.likes.filter(item => libraryKey(item) !== key);
    const adding = remaining.length === libraryData.likes.length;
    saveTrackList('likes', adding ? [describeTrack(track), ...remaining] : remaining);
    document.querySelectorAll('[data-favorite-key]').forEach(control => {
      if (control.dataset.favoriteKey === key) setFavoriteState(control, adding);
    });
    if (activePane === 'likes') renderLibrary('likes');
  };
}

function recordRecent(track) {
  const key = libraryKey(track);
  const remaining = libraryData.recent.filter(item => libraryKey(item) !== key);
  saveTrackList('recent', [describeTrack(track), ...remaining].slice(0, 100));
  if (activePane === 'recent') renderLibrary('recent');
}

let searchScrollTop = 0;

function preserveSearchView() {
  searchScrollTop = $('#searchView').scrollTop;
}

function showPane(pane, playlistId = null) {
  if (activePane === 'local' && pane !== 'local') stopAcousticMonitor();
  const returning = activePane !== 'search' && pane === 'search';
  if (activePane === 'search' && pane !== 'search') preserveSearchView();
  activePane = pane;
  openPlaylistId = playlistId;
  document.querySelectorAll('.nav-item').forEach(button => {
    if (button.dataset.pane === pane || (playlistId !== null && button.dataset.playlistId === playlistId)) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $('#homeView').hidden = pane !== 'home';
  $('#dailyView').hidden = pane !== 'daily';
  $('#searchView').hidden = pane !== 'search';
  if ($('#catalogView')) $('#catalogView').hidden = pane !== 'catalog';
  if ($('#statsView')) $('#statsView').hidden = pane !== 'stats';
  if ($('#webdavView')) $('#webdavView').hidden = pane !== 'webdav';
  $('#libraryView').hidden = pane === 'home' || pane === 'search' || pane === 'daily' ||
    pane === 'catalog' || pane === 'stats' || pane === 'webdav';
  if (returning) $('#searchView').scrollTop = searchScrollTop;
  if (pane === 'stats' && typeof renderStatsView === 'function') renderStatsView();
  if (pane === 'daily') { refreshDailyDate(); if(displayedDaily) startDailyScout(); }
  else stopDailyScout();
}

const localOrderKey = 'soundtrack.local.order.v1';
let libraryDrag = null;

function applyLocalOrder(tracks) {
  if (!Array.isArray(tracks) || tracks.length < 2) return tracks;
  let saved = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(localOrderKey) || '[]');
    if (Array.isArray(parsed)) saved = parsed.filter(id => typeof id === 'string' && id);
  } catch {}
  if (!saved.length) return tracks;
  const order = new Map(saved.map((id, idx) => [id, idx]));
  return [...tracks].sort((a, b) => {
    const ai = order.has(a.local_id) ? order.get(a.local_id) : -1;
    const bi = order.has(b.local_id) ? order.get(b.local_id) : -1;
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return -1;
    if (bi === -1) return 1;
    return ai - bi;
  });
}

function saveLocalOrder(tracks) {
  try {
    localStorage.setItem(localOrderKey, JSON.stringify(tracks.map(t => t.local_id).filter(Boolean)));
  } catch { toast('本地音乐排序仅在本次会话生效'); }
}

function finishLibraryDrag() {
  if (!libraryDrag) return;
  libraryDrag.target?.classList.remove('drop-before', 'drop-after');
  $('#libraryTracks')?.querySelectorAll('.library-track.dragging').forEach(el => el.classList.remove('dragging'));
  libraryDrag = null;
}

function moveLibraryTrack(pane, playlist, song, target, after) {
  const isPlaylist = pane === 'playlist';
  const songs = isPlaylist ? playlist?.tracks : libraryData[pane];
  if (!Array.isArray(songs) || !song || !target || song === target) return;
  const from = songs.indexOf(song);
  if (from < 0 || songs.indexOf(target) < 0) return;
  const reordered = songs.filter(item => item !== song);
  const insertAt = reordered.indexOf(target) + (after ? 1 : 0);
  if (insertAt === from) return;
  reordered.splice(insertAt, 0, song);
  if (isPlaylist) {
    const playlistId = playlist.id;
    playlist.tracks = reordered;
    renderLibrary('playlist', playlist, insertAt);
    changePlaylist(playlistId, current => {
      if (!current || !Array.isArray(current.tracks)) return current;
      const byKey = new Map();
      for (const item of current.tracks) {
        const k = libraryKey(item);
        const list = byKey.get(k) || [];
        list.push(item);
        byKey.set(k, list);
      }
      const nextTracks = [];
      for (const item of reordered) {
        const list = byKey.get(libraryKey(item));
        if (list?.length) nextTracks.push(list.shift());
      }
      for (const leftover of byKey.values()) nextTracks.push(...leftover);
      return { ...current, tracks: nextTracks };
    }).then(saved => {
      if (saved) playlistRecords.set(saved.id, saved);
    }).catch(() => toast('歌单排序保存失败'));
  } else if (pane === 'local') {
    libraryData.local = reordered;
    saveLocalOrder(reordered);
    renderLibrary('local', null, insertAt);
  } else {
    saveTrackList(pane, reordered);
    renderLibrary(pane, null, insertAt);
  }
}

function bindLibraryDrag(handle, row, pane, playlist, song, index) {
  handle.setAttribute('aria-label', `拖动调整《${song.song_name}》顺序`);
  handle.title = '拖动调整顺序，也可用 Alt + ↑ / ↓';
  handle.addEventListener('dragstart', event => {
    finishLibraryDrag();
    libraryDrag = { pane, playlistId: playlist?.id || null, song, target: null };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', 'soundtrack-library-track');
    event.dataTransfer.setDragImage(row, 28, row.offsetHeight / 2);
    row.classList.add('dragging');
  });
  handle.addEventListener('dragend', () => finishLibraryDrag());
  handle.addEventListener('keydown', event => {
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const songs = pane === 'playlist' ? playlist?.tracks : libraryData[pane];
    const after = event.key === 'ArrowDown';
    moveLibraryTrack(pane, playlist, song, songs?.[index + (after ? 1 : -1)], after);
  });
  row.addEventListener('dragover', event => {
    if (!libraryDrag || libraryDrag.pane !== pane || libraryDrag.playlistId !== (playlist?.id || null) || libraryDrag.song === song) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = row.getBoundingClientRect();
    const after = event.clientY >= bounds.top + bounds.height / 2;
    if (libraryDrag.target !== row) libraryDrag.target?.classList.remove('drop-before', 'drop-after');
    libraryDrag.target = row;
    row.classList.toggle('drop-before', !after);
    row.classList.toggle('drop-after', after);
  });
  row.addEventListener('dragleave', event => {
    if (!row.contains(event.relatedTarget)) row.classList.remove('drop-before', 'drop-after');
  });
  row.addEventListener('drop', event => {
    if (!libraryDrag || libraryDrag.pane !== pane || libraryDrag.playlistId !== (playlist?.id || null)) return;
    event.preventDefault();
    const dragged = libraryDrag.song;
    const bounds = row.getBoundingClientRect();
    const after = event.clientY >= bounds.top + bounds.height / 2;
    finishLibraryDrag();
    moveLibraryTrack(pane, playlist, dragged, song, after);
  });
}

function renderLibrary(pane, playlist, movedIndex = null) {
  finishLibraryDrag();
  const isPlaylist = pane === 'playlist';
  const targetKey = isPlaylist ? `playlist:${playlist.id}` : pane;
  if (libraryRenderTarget !== targetKey) {
    libraryRenderTarget = targetKey;
    libraryFilterQuery = '';
    const filterInput = $('#libraryFilterInput');
    if (filterInput) filterInput.value = '';
  }
  showPane(pane, isPlaylist ? playlist.id : null);
  const songs = isPlaylist ? playlist.tracks : libraryData[pane];
  const title = isPlaylist ? playlist.title : { likes: '我的喜欢', recent: '最近播放', local: '本地音乐' }[pane];
  $('#libraryTitle').textContent = title;
  $('#libraryBack').hidden = !isPlaylist;
  $('#playlistHeaderActions').hidden = !isPlaylist;
  $('#clearRecent').hidden = pane !== 'recent' || !songs.length;
  $('#localActions').hidden = pane !== 'local';
  $('#acousticStatus').hidden = pane !== 'local' || !$('#acousticStatus').textContent;
  $('#localLibraryStatus').hidden = pane !== 'local' || !$('#localLibraryStatus').textContent;
  const notice = $('#playlistImportNotice');
  notice.hidden = !playlist?.importMissing;
  notice.textContent = playlist?.importMissing ? `原平台有 ${playlist.importMissing} 首未返回，本次导入了 ${songs.length} 首。` : '';

  const filterBar = $('#libraryFilterBar');
  const filterCount = $('#libraryFilterCount');
  const filterClear = $('#libraryFilterClear');
  const query = libraryFilterQuery.trim().toLowerCase();
  const indexedSongs = songs.map((song, originalIndex) => ({ song, originalIndex }));
  const visible = query ? indexedSongs.filter(({ song }) =>
    `${song.song_name || ''} ${song.singers || ''} ${song.album || ''}`.toLowerCase().includes(query)
  ) : indexedSongs;
  if (filterBar) filterBar.hidden = songs.length === 0;
  if (filterClear) filterClear.hidden = !query;
  if (filterCount) {
    filterCount.textContent = query ? `筛选 ${visible.length} / ${songs.length} 首（清空后可拖拽排序）` : `共 ${songs.length} 首`;
  }

  const empty = $('#libraryEmpty');
  empty.hidden = visible.length !== 0;
  empty.textContent = query ? `没有找到包含「${libraryFilterQuery.trim()}」的曲目。` : {
    playlist: '搜索歌曲后，点击「收藏到歌单」就能添加曲目。',
    likes: '点击曲目旁的爱心，将歌曲加入「我的喜欢」。',
    recent: '播放过的曲目会显示在这里。',
    local: '将文件或整个文件夹拖进声轨，或者使用上方的添加按钮。已下载的歌曲也会显示在这里。'
  }[pane];
  const fragment = document.createDocumentFragment();
  visible.forEach(({ song, originalIndex }, displayIndex) => {
    const row = document.createElement('li');
    row.className = 'library-track';
    row.innerHTML = `<button type="button" class="library-drag" draggable="${query ? 'false' : 'true'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01"/></svg></button>
      <span class="library-track-number"></span><button type="button" class="library-track-title" title="播放"><strong></strong><small></small></button>
      <span class="library-track-source"></span><span class="library-track-actions"><button type="button" class="favorite-button"></button>
      <button type="button" class="collect-button"></button></span>`;
    row.querySelector('.library-track-number').textContent = String(originalIndex + 1);
    row.querySelector('strong').textContent = song.song_name;
    row.querySelector('small').textContent = song.singers;
    renderTrackSources(row.querySelector('.library-track-source'), song);
    row.querySelector('.library-track-title').onclick = () => startQueue(songs, originalIndex);
    const dragBtn = row.querySelector('.library-drag');
    if (query) {
      dragBtn.disabled = true;
      dragBtn.title = '清空筛选后可拖动排序';
    } else {
      bindLibraryDrag(dragBtn, row, pane, playlist, song, originalIndex);
    }
    bindFavorite(row.querySelector('.favorite-button'), song);
    bindCollect(row.querySelector('.collect-button'), song);
    if (pane === 'local') {
      const similar = document.createElement('button');
      similar.type = 'button';
      similar.className = 'find-similar';
      similar.textContent = '相似';
      similar.setAttribute('aria-label', `查找与「${song.song_name}」听感相似的歌曲`);
      similar.onclick = () => recommendLocal(song, similar);
      row.querySelector('.library-track-actions').appendChild(similar);
    }
    if (isPlaylist || pane === 'recent') {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = isPlaylist ? 'remove-track' : 'remove-recent';
      remove.title = isPlaylist ? '移出歌单' : '删除播放记录';
      remove.setAttribute('aria-label', isPlaylist ? remove.title : `从最近播放删除「${song.song_name}」`);
      remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10m0-10L7 17"/></svg>';
      remove.onclick = () => {
        if (isPlaylist) { removeFromPlaylist(playlist, song, remove); return; }
        saveTrackList('recent', libraryData.recent.filter(entry => entry !== song));
        renderLibrary('recent');
        const remaining = $('#libraryTracks').querySelectorAll('.remove-recent');
        (remaining[Math.min(displayIndex, remaining.length - 1)] || $('[data-pane="recent"]')).focus();
        toast('已删除这条播放记录');
      };
      row.querySelector('.library-track-actions').appendChild(remove);
    }
    fragment.appendChild(row);
  });
  $('#libraryTracks').replaceChildren(fragment);
  if (movedIndex !== null && !query) {
    $('#libraryTracks').children[movedIndex]?.querySelector('.library-drag')?.focus({ preventScroll: true });
  }
}

function initLibrary() {
  document.querySelectorAll('.nav-item[data-pane]').forEach(button => {
    button.onclick = () => {
      const pane = button.dataset.pane;
      if (pane === 'home' || pane === 'daily' || pane === 'search' || pane === 'stats') { showPane(pane); return; }
      if (pane === 'webdav') { typeof openWebdavLibrary === 'function' && openWebdavLibrary(); return; }
      if (pane === 'local') openLocalLibrary();
      else renderLibrary(pane);
      $('#libraryView').scrollTop = 0;
    };
  });
  $('#libraryBack').onclick = () => showPane('home');
  const filterInput = $('#libraryFilterInput');
  const filterClear = $('#libraryFilterClear');
  const reapplyLibraryFilter = () => {
    if (!['likes', 'recent', 'local', 'playlist'].includes(activePane)) return;
    if (activePane === 'playlist') {
      const pl = playlistRecords.get(openPlaylistId);
      if (pl) renderLibrary('playlist', pl);
    } else {
      renderLibrary(activePane);
    }
  };
  if (filterInput) {
    filterInput.addEventListener('input', () => {
      libraryFilterQuery = filterInput.value;
      reapplyLibraryFilter();
    });
  }
  if (filterClear) {
    filterClear.onclick = () => {
      libraryFilterQuery = '';
      if (filterInput) { filterInput.value = ''; filterInput.focus(); }
      reapplyLibraryFilter();
    };
  }
  $('#clearRecent').onclick = () => $('#clearRecentDialog').showModal();
  $('#confirmClearRecent').onclick = () => {
    saveTrackList('recent', []);
    $('#clearRecentDialog').close();
    renderLibrary('recent');
    $('[data-pane="recent"]').focus();
    toast('已清空最近播放');
  };
  updateLibraryCounts();
  initPlaylists();
}

function cancelSavedLookup() {
  savedLookup?.();
  savedLookup = null;
}

function createPlaybackQueue(origin, songs, index) {
  resetCapacityCache();
  return { origin, songs, index, current: null, pending: null, playNext: [], followResults: true,
    choices: new Map(), discovered: new Map() };
}

function startQueue(songs, index, manual = null) {
  const selected = songs[index];
  if (!selected) return;
  if (playbackQueue?.origin !== songs) {
    playbackQueue = createPlaybackQueue(songs, [...songs], index);
  } else if (!playbackQueue.songs.includes(selected)) {
    playbackQueue.songs.push(selected);
  }
  selectQueueTrack(playbackQueue.songs.indexOf(selected), manual);
}

function matchesQueueEntry(entry, track) {
  if (entry === track || (entry.token && entry.token === track.token)) return true;
  if (entry.local_id || track.local_id) return entry.local_id === track.local_id;
  if (entry.webdav_id || track.webdav_id) return entry.webdav_id === track.webdav_id;
  const entryGroup = recordingByTrack.get(entry);
  const trackGroup = recordingByTrack.get(track);
  if (entryGroup && trackGroup) {
    if (entryGroup === trackGroup) return true;
    if (entryGroup.generation === trackGroup.generation) return false;
  }
  if (entry.source_id && track.source_id && entry.source_id !== track.source_id) return sameRecording(entry, track);
  if (entry.track_id && track.track_id) return entry.track_id === track.track_id;
  return libraryKey(entry) === libraryKey(track);
}

function addToPlaybackQueue(track, playNext, silent = false) {
  if (preferredTrack(track).playable === false) return false;
  if (!playbackQueue) {
    playbackQueue = createPlaybackQueue(null, [], -1);
    resetShuffle();
  }
  const state = playbackQueue;
  const existing = state.songs.find(entry => matchesQueueEntry(entry, track));
  const entry = existing || track;
  if (entry === state.current || entry === state.pending) {
    if (!silent) toast(entry === state.current ? '这首歌已在当前播放位置' : '这首歌已在准备播放');
    return false;
  }

  const cursor = state.pending || state.current;
  if (existing) state.songs.splice(state.songs.indexOf(existing), 1);
  state.playNext = state.playNext.filter(song => song !== entry);
  if (playNext) {
    state.songs.splice(state.songs.indexOf(state.current || state.pending) + 1, 0, entry);
    state.playNext.unshift(entry);
  } else {
    state.songs.push(entry);
  }
  state.index = state.songs.indexOf(cursor);
  rebuildUpcoming();
  syncAudioRepeat();
  renderPlaybackQueue();
  if (!silent) toast(playNext ? '已设为下一首播放' : '已添加到队列末尾');
  return existing ? 'moved' : 'added';
}

function appendQueueTracks(origin, tracks) {
  if (origin !== playbackQueue?.origin || !playbackQueue.followResults) return;
  appendMissingQueueTracks(tracks);
}

function appendMissingQueueTracks(tracks) {
  const length = playbackQueue.songs.length;
  for (const track of tracks) {
    if (!playbackQueue.songs.some(entry => matchesQueueEntry(entry, track))) playbackQueue.songs.push(track);
  }
  const added = playbackQueue.songs.length - length;
  if (!added) return 0;
  if ($('#playMode').value === 'repeat') rebuildUpcoming();
  else if (playbackQueue.current || playbackQueue.pending) fillUpcomingTracks();
  renderPlaybackQueue();
  return added;
}

function selectQueueTrack(index, manual = null) {
  const state = playbackQueue;
  const mode = $('#playMode').value;
  const selected = state.songs[index];
  const preloaded = !manual && mode !== 'shuffle' && upcomingTracks.find(item => item.selected === selected &&
    item.choice.state === state && (!state.playNext.length || item === firstUpcomingTrack()) && upcomingReady(item));
  state.index = index;
  resetShuffle();
  if (preloaded) {
    finishCrossfade();
    if (playPreloadedNext(preloaded)) return;
  }
  playQueueTrack(index, null, true, null, null, manual);
}

function removeQueueTrack(index) {
  const state = playbackQueue;
  const removed = state.songs[index];
  if (capacityJob?.song === removed) stopCapacityJob();
  cachePriority.delete(removed);
  cacheSkipped.delete(removed);
  const wasPlaying = !audio.paused;
  state.songs.splice(index, 1);
  state.playNext = state.playNext.filter(song => song !== removed);
  syncAudioRepeat();
  if (state.index > index) state.index--;
  else if (state.index === index) state.index = state.songs.indexOf(state.current);
  if (!state.songs.length) state.followResults = false;
  if (removed === state.pending || !state.songs.length) {
    cancelSavedLookup();
    state.pending = null;
    state.index = state.songs.indexOf(state.current);
  }
  if (removed === state.current || !state.songs.length) {
    state.current = null;
    resetCurrentTrack();
    if (state.songs.length && !state.pending) {
      const replacement = Math.min(index, state.songs.length - 1);
      state.index = replacement;
      resetShuffle();
      playQueueTrack(replacement, null, wasPlaying);
      return;
    }
  }
  resetShuffle();
  rebuildUpcoming();
  renderPlaybackQueue();
}

let queueDrag = null;

function moveQueueTrack(song, target, after = false) {
  const state = playbackQueue;
  if (!state || song === target || !state.songs.includes(song) || !state.songs.includes(target)) return;
  const cursor = state.songs[state.index];
  state.songs.splice(state.songs.indexOf(song), 1);
  const position = state.songs.indexOf(target) + Number(after);
  state.songs.splice(position, 0, song);
  state.index = state.songs.indexOf(cursor);

  const priority = new Set(state.playNext);
  const firstUpcoming = state.songs.indexOf(state.current || state.pending) + 1;
  state.playNext = [];
  for (const entry of state.songs.slice(firstUpcoming)) {
    if (!priority.has(entry)) break;
    state.playNext.push(entry);
  }
  syncAudioRepeat();
  rebuildUpcoming();
  renderPlaybackQueue(position);
}

function finishQueueDrag() {
  queueDrag = null;
  $('#queueTracks').querySelectorAll('.dragging,.drop-before,.drop-after').forEach(row => {
    row.classList.remove('dragging', 'drop-before', 'drop-after');
  });
}

function bindQueueDrag(handle, row, song, index) {
  handle.setAttribute('aria-label', `调整《${song.song_name}》的顺序`);
  handle.title = '拖动调整顺序，也可用 Alt + ↑ / ↓';
  handle.addEventListener('dragstart', event => {
    finishQueueDrag();
    queueDrag = { state: playbackQueue, song, target: null };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', 'soundtrack-queue-track');
    event.dataTransfer.setDragImage(row, 22, row.offsetHeight / 2);
    row.classList.add('dragging');
  });
  handle.addEventListener('dragend', () => {
    if (!queueDrag) return;
    finishQueueDrag();
    renderPlaybackQueue();
  });
  handle.addEventListener('keydown', event => {
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const after = event.key === 'ArrowDown';
    moveQueueTrack(song, playbackQueue.songs[index + (after ? 1 : -1)], after);
  });
  row.addEventListener('dragover', event => {
    if (queueDrag?.state !== playbackQueue || queueDrag?.song === song) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = row.getBoundingClientRect();
    const after = event.clientY >= bounds.top + bounds.height / 2;
    if (queueDrag.target !== row) queueDrag.target?.classList.remove('drop-before', 'drop-after');
    queueDrag.target = row;
    row.classList.toggle('drop-before', !after);
    row.classList.toggle('drop-after', after);
  });
  row.addEventListener('dragleave', event => {
    if (!row.contains(event.relatedTarget)) row.classList.remove('drop-before', 'drop-after');
  });
  row.addEventListener('drop', event => {
    if (queueDrag?.state !== playbackQueue) return;
    event.preventDefault();
    const dragged = queueDrag.song;
    const bounds = row.getBoundingClientRect();
    const after = event.clientY >= bounds.top + bounds.height / 2;
    finishQueueDrag();
    moveQueueTrack(dragged, song, after);
  });
}

const queueLabels = { queued: '待准备', searching: '查找中', buffering: '缓冲中', warm: '已预热',
  ready: '已就绪', retry: '需重试', unavailable: '不可用' };

function updateQueueBadges() {
  if (!playbackQueue || $('#queuePanel').inert || queueDrag) return;
  const planned = new Map(upcomingTracks.map(item => [item.selected, item]));
  for (const badge of $('#queueTracks').querySelectorAll('.queue-badge')) {
    const song = playbackQueue.songs[Number(badge.closest('li').dataset.index)];
    if (!song) continue;
    const item = planned.get(song);
    const cached = cachedQueueTracks.get(song);
    let status = item?.status || 'queued';
    if (cached || song.local_id) status = 'ready';
    else if (song === playbackQueue.pending) status = 'searching';
    else if (status === 'ready') status = 'warm';
    else if (capacityJob?.song === song) status = capacityJob.track ? 'buffering' : 'searching';
    const platform = cached ? recordingSourceName(cached) : song.local_id ? '本地' : item?.platform;
    const label = queueLabels[status] + (status === 'ready' || status === 'warm' ? ' · ' + platform : '');
    if (badge.textContent !== label) {
      badge.dataset.state = status;
      badge.textContent = badge.title = label;
    }
  }
}

function renderPlaybackQueue(movedIndex = null) {
  reportCapacityCache();
  scheduleCapacityCache();
  const panel = $('#queuePanel');
  const songs = playbackQueue?.songs || [];
  $('#player').dataset.queued = String(songs.length > 0);
  syncDesktopPlayback();
  if (panel.inert || queueDrag) return;
  const list = $('#queueTracks');
  const active = document.activeElement;
  const focusedRow = active?.closest('.queue-track');
  const focusIndex = focusedRow ? Number(focusedRow.dataset.index) : null;
  $('#queueCount').textContent = songs.length ? `${songs.length} 首` : '';
  $('#queueEmpty').hidden = songs.length > 0;

  const rows = songs.map((song, index) => {
    const row = document.createElement('li');
    row.className = 'queue-track';
    row.dataset.index = String(index);
    const current = song === playbackQueue.current;
    row.classList.toggle('current', current);
    row.innerHTML = '<button type="button" class="queue-track-select"><span aria-hidden="true"></span><span><strong></strong><small></small></span></button><button type="button" class="queue-drag" draggable="true"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h.01M16 5h.01M8 12h.01M16 12h.01M8 19h.01M16 19h.01"/></svg></button><button type="button" class="queue-remove">×</button>';
    const select = row.querySelector('.queue-track-select');
    if (current) select.setAttribute('aria-current', 'true');
    select.firstElementChild.textContent = current ? '♪' : String(index + 1);
    select.querySelector('strong').textContent = song.song_name;
    const status = song === playbackQueue.playNext[0] ? ' · 下一首' : '';
    select.querySelector('small').textContent = song.singers + status;
    if (!current) {
      const badge = document.createElement('span');
      badge.className = 'queue-badge';
      select.lastElementChild.append(badge);
    }
    select.onclick = () => selectQueueTrack(index);
    if (!song.local_id) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'queue-source-btn';
      button.setAttribute('aria-label', `为《${song.song_name}》换源`);
      const count = collectQueueTrackSources(song).length;
      button.textContent = count > 1 ? `${count} 源 ▾` : '换源';
      button.onclick = event => {
        event.stopPropagation();
        showQueueTrackSources(song, index);
      };
      select.after(button);
    }
    bindQueueDrag(row.querySelector('.queue-drag'), row, song, index);
    const remove = row.querySelector('.queue-remove');
    remove.setAttribute('aria-label', `从队列移除《${song.song_name}》`);
    remove.title = '从队列移除';
    remove.onclick = () => removeQueueTrack(index);
    return row;
  });
  list.replaceChildren(...rows);
  updateQueueBadges();

  if (movedIndex !== null) {
    rows[movedIndex]?.querySelector('.queue-drag').focus({ preventScroll: true });
  } else if (focusIndex !== null) {
    const row = rows[Math.min(focusIndex, rows.length - 1)];
    const selector = active.classList.contains('queue-remove') ? '.queue-remove' : active.classList.contains('queue-drag') ? '.queue-drag' :
      active.classList.contains('queue-source-btn') && row?.querySelector('.queue-source-btn') ? '.queue-source-btn' : '.queue-track-select';
    (row ? row.querySelector(selector) : $('#queueClose')).focus({ preventScroll: true });
  }
}

function setQueueOpen(open, returnFocus = false) {
  const panel = $('#queuePanel');
  panel.classList.toggle('open', open);
  panel.inert = !open;
  $('#queueToggle').setAttribute('aria-expanded', String(open));
  if (open) {
    typeof closeComments === 'function' && closeComments();
    setLyricsOpen(false);
    $('#dlDrawer').classList.remove('open');
    renderPlaybackQueue();
    $('#queueClose').focus({ preventScroll: true });
  } else {
    finishQueueDrag();
    if (returnFocus) $('#queueToggle').focus({ preventScroll: true });
  }
}

function initQueuePanel() {
  $('#queueToggle').onclick = () => {
    const open = $('#queuePanel').inert;
    setQueueOpen(open, !open);
  };
  $('#queueClose').onclick = () => setQueueOpen(false, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('#queuePanel').inert && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      setQueueOpen(false, true);
    }
  });
}

function resetShuffle() {
  if (!playbackQueue) return;
  const current = playbackQueue.songs[playbackQueue.index];
  playbackQueue.shuffle = { seen: new Set(current ? [current] : []), back: [], forward: [] };
}

function shuffleTrack(state, direction) {
  const { songs, index, shuffle } = state;
  const current = songs[index];
  if (direction < 0) {
    if (!shuffle.back.length) return null;
    if (current) shuffle.forward.push(current);
    return shuffle.back.pop();
  }
  if (current) shuffle.back.push(current);
  if (shuffle.forward.length) return shuffle.forward.pop();
  const candidates = songs.filter(song => song !== current);
  let available = candidates.filter(song => !shuffle.seen.has(song));
  if (!available.length) {
    shuffle.seen = new Set(current ? [current] : []);
    available = candidates;
  }
  const next = available.length ? available[Math.floor(Math.random() * available.length)] : current;
  shuffle.seen.add(next);
  return next;
}

function queueStep(state, direction) {
  const { songs, index } = state;
  const mode = $('#playMode').value;
  const shuffle = mode === 'shuffle' ? {
    seen: new Set(state.shuffle.seen), back: [...state.shuffle.back], forward: [...state.shuffle.forward]
  } : null;
  const priority = direction > 0 ? state.playNext[0] : null;
  let next = index + direction;
  if (priority) {
    next = songs.indexOf(priority);
    if (shuffle && songs[index]) {
      shuffle.back.push(songs[index]);
      shuffle.forward = [];
      shuffle.seen.add(priority);
    }
  } else if (shuffle) {
    next = songs.indexOf(shuffleTrack({ ...state, shuffle }, direction));
  } else if (mode === 'repeat') {
    next = (next + songs.length) % songs.length;
  }
  return songs[next] ? { state, next, shuffle } : null;
}

function upcomingQueueStep(state, planned) {
  const priority = new Set(planned.map(item => item.selected));
  const previous = planned.at(-1)?.choice;
  const view = {
    ...state, index: previous?.next ?? state.index, shuffle: previous?.shuffle ?? state.shuffle,
    playNext: state.playNext.filter(song => !priority.has(song))
  };
  if ($('#playMode').value === 'single' && !view.playNext.length) return null;
  const choice = queueStep(view, 1);
  const selected = state.songs[choice?.next];
  if (!selected || selected === state.songs[state.index] || priority.has(selected)) return null;
  return { choice: { ...choice, state }, selected };
}

function step(direction, automatic = false, attempts = 0) {
  finishCrossfade();
  const state = playbackQueue;
  if (!state || attempts >= state.songs.length) return;
  const upcoming = direction === 1 ? firstUpcomingTrack() : null;
  const onUnavailable = automatic ? () => step(direction, true, attempts + 1) : null;
  const canUsePreloaded = !automatic || audio.ended || playbackAttempt?.failed;
  if (upcoming && canUsePreloaded && playPreloadedNext(upcoming, onUnavailable)) return;
  if (upcoming?.cancelLookup && canUsePreloaded) {
    takeUpcomingTrack(upcoming, true);
    playQueueStep(upcoming.choice, onUnavailable, null, upcoming);
    return;
  }
  const exhausted = direction === 1 && automatic && upcomingTracks.length && !upcoming;
  const choice = upcoming?.choice || (!exhausted && queueStep(state, direction));
  if (exhausted) toast('后续曲目暂无可用音源');
  cancelUpcomingTrack();
  if (choice) playQueueStep(choice, onUnavailable);
}

function playQueueStep({ state, next, shuffle }, onUnavailable, prepared, resolving) {
  if (shuffle) state.shuffle = shuffle;
  playQueueTrack(next, onUnavailable, true, prepared, resolving);
}

function playQueueTrack(index, onUnavailable, autoplay = true, prepared = null, resolving = null, manual = null) {
  const state = playbackQueue;
  const selected = state.songs[index];
  if (!selected) return;
  if (capacityJob?.song === selected && (!capacityJob.track || manual)) stopCapacityJob();
  if (manual) state.choices.set(selected, manual);
  if (!prepared && !resolving) {
    finishCrossfade();
    cancelUpcomingTrack();
  }
  state.playNext = state.playNext.filter(song => song !== selected);
  syncAudioRepeat();
  state.index = index;
  cancelSavedLookup();
  const activate = (track) => {
    if (playbackQueue !== state || !state.songs.includes(selected)) return;
    state.current = selected;
    state.acceptPending = null;
    state.pending = null;
    playTrack(manual || prepared || track, autoplay, {
      onUnavailable, prepared: !!prepared, keepUpcoming: true, queueEntry: selected, manual
    });
    if (autoplay) fillUpcomingTracks();
    renderPlaybackQueue();
  };
  const found = manual || prepared || (!resolving && findQueuedTrack(selected));
  if (found) { activate(found); return; }
  ensureAudioGraph();
  if (audioCtx.state === 'suspended') audioCtx.resume();

  if ($('#queuePanel').inert) toast(`正在查找：${selected.song_name}`);
  state.pending = selected;
  renderPlaybackQueue();
  const onFound = (track) => {
    savedLookup = null;
    activate(track);
  };
  const onMissing = () => {
    savedLookup = null;
    state.acceptPending = null;
    state.pending = null;
    cacheSkipped.add(selected);
    renderPlaybackQueue();
    const clip = findQueuedTrack(selected,true);
    toast(clip?.preview_only ? '仅找到试听，可在音源选项中手动试听' : '当前音源未找到可播放的《'+selected.song_name+'》');
    onUnavailable?.();
  };
  state.acceptPending = onFound;
  if (resolving) {
    resolving.onFound = onFound;
    resolving.onMissing = onMissing;
    savedLookup = resolving.cancelLookup;
  } else {
    savedLookup = lookupQueuedTrack(selected, onFound, onMissing);
  }
  if (autoplay) fillUpcomingTracks();
}

function collectQueueTrackSources(song) {
  if (!song || song.local_id) return [];
  const candidates = new Set([song, playedQueueTracks.get(song)]);
  candidates.add(playbackQueue?.choices.get(song));
  candidates.add(playbackQueue?.discovered.get(song));
  if (typeof currentTrack !== 'undefined') candidates.add(currentTrack);
  for (const track of cachedQueueTracks.values()) candidates.add(track);
  for (const item of upcomingTracks) {
    candidates.add(item.track);
    for (const track of item.alternates || []) candidates.add(track);
  }
  for (const track of playedOnlineTracks.values()) candidates.add(track);
  for (const track of tracks.values()) candidates.add(track);
  const available = [];
  for (const track of candidates) {
    if (!track || track.local_id || (track !== song && !isSameTrack(song, track))) continue;
    for (const other of recordingByTrack.get(track)?.sources || []) candidates.add(other);
    for (const other of lookupCandidates.get(track) || []) candidates.add(other);
    if (track.token && track.playable !== false && sourceAvailable(track)) available.push(track);
  }
  const seen = new Set();
  return rankTracksForPlayback(available, song).filter(track => {
    const key = track.track_id ? `${track.source_id || track.source}/${track.track_id}` : track.token;
    if (seen.has(key) || seen.has(track.token)) return false;
    seen.add(key);
    seen.add(track.token);
    return true;
  });
}

function findQueuedTrack(selected, allowFallback = false) {
  const found = resolveKnownTrack(selected,allowFallback);
  if (found?.preview_only && !allowFallback && playbackQueue?.choices.get(selected)!==found) return null;
  return found;
}

function resolveKnownTrack(selected, allowFallback = false) {
  if (selected.local_id || selected.webdav_id) return selected;
  const choice = playbackQueue?.choices.get(selected);
  if (choice && sourceAvailable(choice)) return choice;
  const cached = cachedQueueTracks.get(selected);
  if (cached && sourceAvailable(cached)) return cached;
  const discovered = playbackQueue?.discovered.get(selected);
  if (discovered && sourceAvailable(discovered)) return discovered;
  const daily = dailyMatches.get(selected);
  if (daily && sourceAvailable(daily) && !daily.preview_only) return daily;
  if (recordingByTrack.has(selected)) {
    const best=playbackCandidates(selected)[0];
    if (best && !best.preview_only) return best;
  }
  const played = playedQueueTracks.get(selected);
  const available = [...new Set([played, selected.token && selected, currentTrack, ...playedOnlineTracks.values(), ...tracks.values()])]
    .filter(track => track && !track.local_id && isSameTrack(selected, track) && sourceAvailable(track));
  const exact = available.find(track => track === played || track === selected ||
    (selected.qq_song_id && selected.qq_song_id === track.qq_song_id) ||
    (selected.track_id && track.track_id === selected.track_id && track.source_id === selected.source_id));
  if (exact) available.unshift(...available.splice(available.indexOf(exact), 1));
  const order = orderedPlatforms(selected).filter(id => enabledPlatforms.has(id));
  const ranked = rankTracksForPlayback(available, selected);
  if (ranked.length > 1 && !recordingByTrack.has(ranked[0])) lookupCandidates.set(ranked[0], ranked);
  // A cached match may predate a priority change. Check higher platforms first.
  if (!allowFallback && !selected.token && order.length && ranked.length && platformId(ranked[0]) !== order[0]) return null;
  return ranked[0];
}

function rememberPlayedTrack(selected, track) {
  rememberMatch(selected,track);
  if (selected) playedQueueTracks.set(selected, track);
  playedOnlineTracks.set(track.token, track);
  recordTrackKnownSources(selected || track, [recordingSourceName(track)]);
}

const LIGHTWEIGHT_TRACK_BYTES = 15 * 1024 * 1024;
const LOOKUP_LIGHTWEIGHT_WAIT_MS = 800;
const MAX_LOOKUP_BUDGET_MS = 180000;
const BATCH_LOOKUP_TIMEOUT_MS = 12000;
const BATCH_GAP_MS = 250;
const ROUND_RETRY_DELAY_MS = 10000;
const FAST_LOOKUP_SOURCES = [
  'MiguMusicClient', 'BodianMusicClient', 'KuwoMusicClient', 'QQMusicClient', 'NeteaseMusicClient',
  'KugouMusicClient', 'BilibiliMusicClient', 'QianqianMusicClient',
  'FiveSingMusicClient', 'SodaMusicClient'
];

const directNeteaseCache = new Map();
async function directNeteaseTrack(neteaseId, signal) {
  const cached = directNeteaseCache.get(neteaseId);
  if (cached?.expires > Date.now()) return cached.track;
  directNeteaseCache.delete(neteaseId);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) return null;
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, 6000);
  try {
    const response = await fetch('/api/netease/track?netease_id=' + encodeURIComponent(neteaseId),
      { signal: controller.signal, credentials: 'omit', cache: 'no-store' });
    if (!response.ok) return null;
    const track = await response.json();
    if (controller.signal.aborted || !track?.token || track.playable === false || track.preview_only) return null;
    if (directNeteaseCache.size >= 500) directNeteaseCache.delete(directNeteaseCache.keys().next().value);
    directNeteaseCache.set(neteaseId, { track, expires: Date.now() + 15 * 60 * 1000 });
    return track;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function lookupQueuedTrack(selected, onFound, onMissing, onCandidate = null, excluded = null, allSources = false, scout = false) {
  const search = () => lookupQueuedTrackBySearch(selected, onFound, onMissing, onCandidate, excluded, allSources, scout);
  const id = String(selected.netease_id ?? '');
  const source = 'NeteaseMusicClient';
  if (!/^[0-9]{1,20}$/.test(id) || selected.local_id || selected.webdav_id || onCandidate ||
      excluded?.has(source) || !enabledPlatforms.has(source)) return search();
  const manual = recordingByTrack.get(selected)?.manual;
  const preferred = manual ? platformId(manual) : preferenceFor(selected)?.id;
  if (preferred && preferred !== source) return search();

  const controller = new AbortController();
  let cancelSearch;
  directNeteaseTrack(id, controller.signal).then(track => {
    if (controller.signal.aborted) return;
    if (track && !excluded?.has(upcomingSourceKey(track))) onFound(track);
    else cancelSearch = search();
  });
  return () => {
    controller.abort();
    cancelSearch?.();
  };
}

function lookupQueuedTrackBySearch(selected, onFound, onMissing, onCandidate = null, excluded = null, allSources = false, scout = false) {
  const daily = Number.isInteger(selected.rank);
  const enabled = [...enabledPlatforms];
  const memory = recentMatches.get(matchKey(selected));
  const preview = selected.preview_only || recordingByTrack.get(selected)?.sources.every(t=>t.preview_only);
  let sawPreview = false;
  const order = orderedPlatforms(selected).filter(id => enabled.includes(id));
  const previous = !excluded && order.length && findQueuedTrack(selected, true);
  const fallback = previous && !previous.preview_only && previous;
  const batchSize = daily ? 2 : (onCandidate ? 3 : 4);
  const orderedSources = [...new Set([...order, memory?.source, ...FAST_LOOKUP_SOURCES, selected.source_id, ...enabled])]
    .filter(id => enabledPlatforms.has(id) && (allSources || !sourceCooling(id)) &&
      (allSources || !preview || id!=='AppleMusicClient'));
  if (!orderedSources.length && !scout && !allSources) {
    const retry = enabled.find(id=>!preview || id!=='AppleMusicClient');
    if(retry)orderedSources.push(retry);
  }
  if (scout) orderedSources.length=Math.min(4,orderedSources.length);
  if (fallback) {
    const index = order.indexOf(platformId(fallback));
    orderedSources.length = Math.min(orderedSources.length, index < 0 ? order.length : index);
  }
  if (!orderedSources.length) {
    let stopped = false;
    queueMicrotask(() => {
      if (stopped) return;
      if (fallback) (onCandidate || onFound)(fallback);
      if (!stopped && (!fallback || onCandidate)) onMissing();
    });
    return () => { stopped = true; };
  }
  const artist = selected.singers === '未知艺人' ? '' : selected.singers;
  const keywords = (selected.song_name+' '+artist).trim();
  const startedAt = Date.now();
  const budgetLeft = () => (scout ? 9000 : preview ? 42000 : MAX_LOOKUP_BUDGET_MS) - (Date.now() - startedAt);
  const remaining = [...orderedSources];
  let emittedCandidate = false;
  let request;
  let deadline;
  let lightweightTimer;
  let nextTimer;
  let cancelled = false;
  let interrupted = false;
  const closeBatch = () => {
    clearTimeout(deadline);
    clearTimeout(lightweightTimer);
    clearTimeout(nextTimer);
    deadline = lightweightTimer = nextTimer = undefined;
    const stream = request;
    request = null;
    stream?.close();
  };
  const close = () => {
    cancelled = true;
    closeBatch();
  };
  const start = (track) => {
    if (cancelled) return;
    close();
    tracks.set(track.token, track);
    const group=recordingByTrack.get(selected);
    if (group && !recordingByTrack.has(track) && !group.sources.some(t=>upcomingSourceKey(t)===upcomingSourceKey(track))) {
      group.sources.push(track);
      recordingByTrack.set(track,group);
      updateRecordingRow(group);
    }
    onFound(track);
  };
  const complete = () => {
    if (cancelled) return;
    close();
    onMissing(interrupted);
  };
  const finishRound = () => {
    if (cancelled) return;
    if (fallback && sourceAvailable(fallback)) {
      if (!onCandidate) return start(fallback);
      emittedCandidate = true;
      onCandidate(fallback);
      if (cancelled) return;
    }
    const remainingBudget = budgetLeft();
    if (scout || preview || sawPreview || allSources || emittedCandidate || remainingBudget <= 0) return complete();
    if (remainingBudget <= ROUND_RETRY_DELAY_MS) {
      nextTimer = setTimeout(complete, remainingBudget);
      return;
    }
    nextTimer = setTimeout(() => {
      if (cancelled) return;
      remaining.push(...orderedSources);
      startBatch();
    }, ROUND_RETRY_DELAY_MS);
  };
  const startBatch = () => {
    if (cancelled) return;
    nextTimer = undefined;
    const remainingBudget = budgetLeft();
    if (remainingBudget <= 0) return finishRound();
    const candidates = [];
    let published = false;
    let lightweightTrack;
    const batch = remaining.splice(0, batchSize);
    const stream = sharedSearch(keywords,batch,!!onCandidate || scout);
    request = stream;
    stream.addEventListener('result', event => {
      if (cancelled || request !== stream) return;
      const track = JSON.parse(event.data);
      if (!sourceAvailable(track) || !isSameTrack(selected, track) || excluded?.has(upcomingSourceKey(track))) return;
      tracks.set(track.token, track);
      if (track.preview_only && !allSources) {
        sawPreview=true;
        return;
      }
      const lightweight = !isShortClip(track) && fileSizeBytes(track) <= LIGHTWEIGHT_TRACK_BYTES;
      if (published) {
        onCandidate(track);
        if (lightweight && !allSources) complete();
        return;
      }
      candidates.push(track);
      if (lightweight) {
        lightweightTrack = track;
        publish();
      } else {
        lightweightTimer ??= setTimeout(publish, LOOKUP_LIGHTWEIGHT_WAIT_MS);
      }
    });
    const publish = () => {
      if (cancelled || published || request !== stream) return;
      clearTimeout(lightweightTimer);
      lightweightTimer = undefined;
      published = true;
      const ranked = rankTracksForPlayback(candidates, selected);
      for (const track of ranked) lookupCandidates.set(track, ranked);
      if (!onCandidate) return start(lightweightTrack || ranked[0]);
      for (const track of ranked) {
        if (cancelled) break;
        emittedCandidate = true;
        onCandidate(track);
        if (track === lightweightTrack && !allSources) return complete();
      }
    };
    const finish = (failed = false) => {
      if (cancelled || request !== stream) return;
      interrupted ||= failed;
      if (candidates.length && !published) publish();
      if (cancelled) return;
      closeBatch();
      const budget = budgetLeft();
      if (!remaining.length || budget <= 0) return finishRound();
      nextTimer = setTimeout(startBatch, Math.min(BATCH_GAP_MS, budget));
    };
    stream.addEventListener('done', () => finish());
    stream.onerror = () => finish(true);
    deadline = setTimeout(() => {
      if (!scout) stream.missed().forEach(noteFailure);
      finish(true);
    }, Math.min(scout ? 4400 : preview && !remaining.length ? 32000 : BATCH_LOOKUP_TIMEOUT_MS, remainingBudget));
  };
  startBatch();
  return close;
}

// Share identical in-flight searches; a consumer may detach without stopping the others.
const sharedLookups = new Map();
const sourceFailures = new Map();
const dailyMatches = new WeakMap();
function sourceCooling(id) {
  return (sourceFailures.get(id)?.until || 0)>Date.now();
}
function noteFailure(id) {
  if (!id) return;
  const count=(sourceFailures.get(id)?.count || 0)+1;
  sourceFailures.set(id,{count,until:count>=2 ? Date.now()+90000 : 0});
}
function sharedSearch(query,ids,background=false) {
  const key=JSON.stringify([query.trim().toLowerCase(),[...ids].sort()]);
  let entry=sharedLookups.get(key);
  if (!entry) {
    const params=new URLSearchParams({q:query,sources:ids.join(',')});
    if (background) params.set('background','1');
    const socket=new EventSource('/api/search?'+params);
    entry={socket,events:[],listeners:new Set(),success:new Set()};
    sharedLookups.set(key,entry);
    for(const type of ['result','source_start','source_done','source_error','done','error']) {
      socket.addEventListener(type,event=>{
        if (sharedLookups.get(key)!==entry) return;
        if (type==='result') {
          const id=JSON.parse(event.data).source_id;
          entry.success.add(id);
          sourceFailures.delete(id);
        }
        if (type==='source_error' || type==='source_done') {
          const info=JSON.parse(event.data);
          if (type==='source_error' || (info.timed_out && !info.count)) noteFailure(info.source);
        }
        if(type==='done'||type==='error') {
          sharedLookups.delete(key);
          socket.close();
        } else entry.events.push([type,event.data]);
        for(const listener of [...entry.listeners]) listener(type,event.data);
      });
    }
  }
  const consumer=new EventTarget();
  const send=(type,data)=>{
    if(type==='error') consumer.onerror?.();
    else consumer.dispatchEvent(new MessageEvent(type,{data}));
  };
  entry.listeners.add(send);
  const history=entry.events.slice();
  queueMicrotask(()=>{for(const pair of history) if(entry.listeners.has(send)) send(...pair);});
  consumer.close=()=>{
    entry.listeners.delete(send);
    if(!entry.listeners.size && sharedLookups.get(key)===entry) {
      entry.socket.close();
      sharedLookups.delete(key);
    }
  };
  consumer.missed=()=>ids.filter(id=>!entry.success.has(id));
  return consumer;
}

// Explicit searches still enumerate every selected service. Limit concurrent batches.
function stagedSearch(query,ids) {
  const stream=new EventTarget(), running=new Set();
  const term=matchText(query);
  const history=[...recentMatches.values()].reverse().find(item=>item.key.includes(term));
  const preferred=[...sourcePriority,history?.source,...FAST_LOOKUP_SOURCES];
  const rest=[...new Set([...preferred,...ids])].filter(id=>ids.includes(id))
    .sort((a,b)=>Number(sourceCooling(a))-Number(sourceCooling(b)));
  let closed=false,timer,failed=false;
  stream.close=()=>{closed=true;clearTimeout(timer);for(const batch of running)batch.close();running.clear();};
  function launch(){
    clearTimeout(timer);
    if(closed || running.size>=2)return;
    if(!rest.length){
      if(!running.size) failed ? stream.onerror?.() : stream.dispatchEvent(new Event('done'));
      return;
    }
    const batch=sharedSearch(query,rest.splice(0,5));
    running.add(batch);
    for(const type of ['result','source_start','source_done','source_error'])
      batch.addEventListener(type,e=>stream.dispatchEvent(new MessageEvent(type,{data:e.data})));
    const finish=()=>{batch.close();running.delete(batch);launch();};
    batch.onerror=()=>{failed=true;finish();};
    batch.addEventListener('done',finish);
    if(rest.length)timer=setTimeout(launch,700);
  }
  queueMicrotask(launch);
  return stream;
}

