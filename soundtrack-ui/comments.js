'use strict';

const { commentTargetId, syncCommentEntry, closeComments } = (() => {
  const button = $('#nowComments');
  const panel = $('#commentsPanel');
  const meta = $('#commentsMeta');
  const list = $('#commentsList');
  const status = $('#commentsStatus');
  const more = $('#commentsMore');
  const importedIds = new Set();
  const importedByHash = new Map();
  const importedBySong = new Map();
  const requested = new Set();
  const valid = id => typeof id === 'string' && /^[0-9]{1,20}$/.test(id);
  let playing = null;
  let queued = null;
  let target = null;
  let pageRequest = null;
  let nextOffset = 0;
  let lastScan = -Infinity;
  let scanTimer = null;

  function songKey(track) {
    if (typeof track?.song_name !== 'string' || typeof track.singers !== 'string') return null;
    const name = track.song_name.trim();
    const singers = track.singers.trim();
    return name && singers && singers !== '未知艺人' ? JSON.stringify([name, singers]) : null;
  }

  function indexTrack(track, hashes, songs, ids) {
    if (!valid(track?.netease_id) || track.local_id) return;
    if (ids) ids.add(track.netease_id);
    if (track.track_id) hashes.set(track.track_id, track.netease_id);
    const key = songKey(track);
    if (!key) return;
    // Ambiguous recordings must have a hash or explicit provider ID.
    songs.set(key, songs.has(key) && songs.get(key) !== track.netease_id ? null : track.netease_id);
  }

  function rebuildImportedIndex() {
    importedIds.clear();
    importedByHash.clear();
    importedBySong.clear();
    for (const record of records()) {
      if (!/^import-netease-([0-9]{1,20})$/.test(record?.id) || !Array.isArray(record.tracks)) continue;
      for (const track of record.tracks) indexTrack(track, importedByHash, importedBySong, importedIds);
    }
  }

  function resolveCommentTarget(track, queueEntry) {
    if (!track || !track.token || track.local_id || queueEntry?.local_id) return null;
    if (track.source_id === 'NeteaseMusicClient' && valid(track.netease_id)) {
      return { id: track.netease_id, token: track.token, name: track.song_name };
    }
    const group = (typeof recordingByTrack !== 'undefined' && recordingByTrack)
      ? (recordingByTrack.get(track) || recordingByTrack.get(queueEntry)) : null;
    const native = group?.sources?.find(item =>
      item.source_id === 'NeteaseMusicClient' && valid(item.netease_id) && item.token);
    if (native) return { id: native.netease_id, token: native.token, name: track.song_name };
    const directImported = (valid(track.netease_id) && importedIds.has(track.netease_id) && track.netease_id) ||
      (valid(queueEntry?.netease_id) && importedIds.has(queueEntry.netease_id) && queueEntry.netease_id);
    const importedId = directImported || importedByHash.get(track.track_id) ||
      importedByHash.get(queueEntry?.track_id) || importedBySong.get(songKey(track)) ||
      importedBySong.get(songKey(queueEntry)) || null;
    return importedId ? { id: importedId, token: track.token, name: track.song_name } : null;
  }

  function commentTargetId(track, queueEntry) {
    return resolveCommentTarget(track, queueEntry)?.id || null;
  }

  function records() {
    if (typeof playlistRecords === 'undefined' || !playlistRecords) return [];
    return typeof playlistRecords.values === 'function'
      ? Array.from(playlistRecords.values()) : Object.values(playlistRecords);
  }

  function fillMissing(tracks, hashes, songs) {
    let changed = false;
    for (const track of tracks) {
      if (!track || track.local_id || valid(track.netease_id) ||
          (track.source_id && track.source_id !== 'NeteaseMusicClient')) continue;
      const id = track.track_id ? hashes.get(track.track_id) : songs.get(songKey(track));
      if (id) {
        track.netease_id = id;
        changed = true;
      }
    }
    return changed;
  }

  // Re-read the saved record in the write transaction so edits during fetch survive.
  async function persistIds(id, hashes, songs) {
    if (!globalThis.indexedDB?.databases) return;
    for (const info of await indexedDB.databases()) {
      if (!info.name || !/soundtrack/i.test(info.name)) continue;
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open(info.name);
        open.onupgradeneeded = () => open.transaction.abort();
        open.onerror = () => reject(open.error);
        open.onsuccess = () => resolve(open.result);
      });
      try {
        for (const name of db.objectStoreNames) {
          if (!/playlist/i.test(name) && !/playlist/i.test(db.name)) continue;
          const found = await new Promise((resolve, reject) => {
            const tx = db.transaction(name, 'readwrite');
            const store = tx.objectStore(name);
            const read = store.get(id);
            let matched = false;
            read.onsuccess = () => {
              const record = read.result;
              if (record?.id !== id || !Array.isArray(record.tracks)) return;
              matched = true;
              if (fillMissing(record.tracks, hashes, songs)) {
                if (store.keyPath === null) store.put(record, id);
                else store.put(record);
              }
            };
            tx.oncomplete = () => resolve(matched);
            tx.onabort = () => reject(tx.error);
          });
          if (found) return;
        }
      } finally {
        db.close();
      }
    }
  }

  async function backfill(id, playlist) {
    const response = await fetch('/api/playlist/netease-ids?playlist=' + playlist, { credentials: 'omit' });
    if (!response.ok) return;
    const rows = await response.json();
    const current = records().find(record => record.id === id);
    if (!current || !Array.isArray(rows)) return;
    const hashes = new Map();
    const songs = new Map();
    for (const row of rows) indexTrack(row, hashes, songs);
    if (!fillMissing(current.tracks, hashes, songs)) return;
    rebuildImportedIndex();
    refreshEntry();
    await persistIds(id, hashes, songs);
  }

  function scanPlaylists() {
    rebuildImportedIndex();
    refreshEntry();
    const delay = lastScan + 4000 - performance.now();
    if (delay > 0) {
      scanTimer ??= setTimeout(() => {
        scanTimer = null;
        scanPlaylists();
      }, delay);
      return;
    }
    lastScan = performance.now();
    for (const record of records()) {
      const match = /^import-netease-([0-9]{1,20})$/.exec(record?.id);
      if (!match || !Array.isArray(record.tracks)) continue;
      if (requested.has(record.id) || !record.tracks.some(track => track && !track.local_id &&
          (!track.source_id || track.source_id === 'NeteaseMusicClient') && !valid(track.netease_id))) continue;
      requested.add(record.id);
      backfill(record.id, match[1]).catch(() => { /* Playback remains available offline. */ });
    }
  }

  function refreshEntry() {
    const next = resolveCommentTarget(playing, queued);
    const changed = target?.id !== next?.id || target?.token !== next?.token;
    target = next;
    button.hidden = !target;
    if (!target) closeComments();
    else if (changed && !panel.inert) startPage();
  }

  function syncCommentEntry(track, queueEntry) {
    playing = track;
    queued = queueEntry;
    rebuildImportedIndex();
    refreshEntry();
    if (track) scanPlaylists();
  }

  function append(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function renderComments(rows) {
    for (const row of rows) {
      const article = append(list, 'article', '');
      append(article, 'strong', row.nickname || '匿名用户');
      append(article, 'p', row.content);
      if (row.reply) append(article, 'blockquote', (row.reply.nickname || '匿名用户') + '：' + row.reply.content);
      const date = row.time ? new Date(row.time).toLocaleDateString() + ' · ' : '';
      append(article, 'p', date + row.liked + ' 赞', 'comment-info');
    }
  }

  async function loadPage() {
    if (!target || pageRequest || panel.inert) return;
    const controller = new AbortController();
    pageRequest = controller;
    more.hidden = true;
    status.textContent = '正在加载评论…';
    const params = new URLSearchParams({
      token: target.token, netease_id: target.id, offset: nextOffset, limit: 20
    });
    try {
      const response = await fetch('/api/comments?' + params, {
        signal: controller.signal, credentials: 'omit', cache: 'no-store'
      });
      if (!response.ok) throw new Error();
      const page = await response.json();
      if (controller.signal.aborted) return;
      meta.textContent = target.name + ' · ' + page.total + ' 条评论';
      if (!nextOffset && page.hot.length) {
        append(list, 'h3', '热门评论');
        renderComments(page.hot);
      }
      if (!nextOffset && page.comments.length) append(list, 'h3', '最新评论');
      renderComments(page.comments);
      nextOffset = page.offset + page.limit;
      status.textContent = list.childElementCount ? '' : '暂无评论';
      more.textContent = '加载更多';
      more.hidden = !page.more || !page.comments.length || nextOffset > 1000;
    } catch {
      if (controller.signal.aborted) return;
      status.textContent = '暂时无法读取评论';
      more.textContent = '重试';
      more.hidden = false;
    } finally {
      if (pageRequest === controller) pageRequest = null;
    }
  }

  function startPage() {
    pageRequest?.abort();
    pageRequest = null;
    nextOffset = 0;
    list.replaceChildren();
    $('#commentsScroll').scrollTop = 0;
    meta.textContent = target.name;
    loadPage();
  }

  function closeComments(returnFocus = false) {
    pageRequest?.abort();
    pageRequest = null;
    panel.inert = true;
    panel.classList.remove('open');
    button.classList.remove('on');
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus && !button.hidden) button.focus({ preventScroll: true });
  }

  button.onclick = () => {
    if (!target) return;
    if (!panel.inert) return closeComments(true);
    setLyricsOpen(false);
    setQueueOpen(false);
    $('#dlDrawer').classList.remove('open');
    panel.inert = false;
    panel.classList.add('open');
    button.classList.add('on');
    button.setAttribute('aria-expanded', 'true');
    $('#commentsClose').focus({ preventScroll: true });
    startPage();
  };
  more.onclick = loadPage;
  $('#commentsClose').onclick = () => closeComments(true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.inert && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      closeComments(true);
    }
  });
  // initPlaylists loads IndexedDB asynchronously.
  setTimeout(scanPlaylists, 0);
  window.addEventListener('load', scanPlaylists, { once: true });
  return { commentTargetId, syncCommentEntry, closeComments };
})();
