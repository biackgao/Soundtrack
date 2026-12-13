'use strict';

function backupSourceLists() {
  const priority = typeof sourcePriority !== 'undefined' && Array.isArray(sourcePriority)
    ? sourcePriority : (typeof readSourceList === 'function' ? readSourceList(priorityKey) : []);
  const preferred = typeof sourcePreferences !== 'undefined' && Array.isArray(sourcePreferences)
    ? sourcePreferences : (typeof readSourceList === 'function' ? readSourceList(preferenceKey) : []);
  return { sourcePriority: priority, preferredSources: preferred };
}

function backupPreferences() {
  const lists = backupSourceLists();
  const validId = id => typeof id === 'string' && id.trim() && /^[\p{L}\p{N}_. -]{1,64}$/u.test(id);
  const validText = value => typeof value === 'string' && value.trim() && [...value].length <= 256 &&
    !/(?:[a-z]:[/\\]|\\|^\/|(?:^|\s)~?\/\S|(?:^|\/)\.\.\/|file:|(?:cookie|authorization|password|token|secret|sessionid|api[_-]?key)\s*[:=]|bearer\s+|(?:^|[;\s])[\w.-]+=.+)/i.test(value);
  const sourcePriority = [...new Set(lists.sourcePriority.filter(validId))].slice(0, 100);
  const preferredSources = lists.preferredSources
    .filter(item => validText(item?.key) && validId(item.id) && Number.isFinite(item.seconds) && item.seconds > 0)
    .slice(0, 2000).map(({ key, seconds, id }) => ({ key, seconds, id }));
  const fields = ['key', 'song_name', 'singers', 'track_id', 'qq_song_id', 'blockedAt'];
  const dailyBlocked = getDailyBlockedSnapshot()
    .filter(item => validText(item.song_name) && validText(item.singers)).slice(0, 1000)
    .map(item => Object.fromEntries(fields.filter(key => validText(item[key])).map(key => [key, item[key]])));
  return { sourcePriority, preferredSources, dailyBlocked };
}

function backupPreferenceSummary({ sourcePriority, preferredSources, dailyBlocked }) {
  return `个人偏好 ${sourcePriority + preferredSources + dailyBlocked} 项（来源排序 ${sourcePriority}、曲目来源 ${preferredSources}、已屏蔽 ${dailyBlocked}）`;
}

function updateBackupSummary() {
  const playlists = orderedPlaylists();
  const local = new Set();
  const countLocal = track => { if (track.local_id) local.add(track.local_id); };
  libraryData.likes.forEach(countLocal);
  let tracks = 0;
  for (const playlist of playlists) {
    tracks += playlist.tracks.length;
    playlist.tracks.forEach(countLocal);
  }
  const counts = Object.fromEntries(Object.entries(backupPreferences()).map(([key, items]) => [key, items.length]));
  $('#backupExportSummary').textContent = [
    `自建歌单 ${playlists.length} 份 · 曲目 ${tracks} 首 · 封面 ${playlists.filter(p => p.coverBlob).length} 张`,
    `喜欢 ${libraryData.likes.length} 条 · 引用本地音频 ${local.size} 个`,
    backupPreferenceSummary(counts)
  ].join('\n');
}

function mergeBackupPreferences(preferences) {
  if (!preferences) return 0;
  let added = 0;
  const currentPriority = typeof sourcePriority !== 'undefined' && Array.isArray(sourcePriority) ? sourcePriority : [];
  const seenPriority = new Set(currentPriority);
  const extraPriority = [];
  for (const id of preferences.sourcePriority || []) {
    if (typeof id !== 'string' || !id.trim() || seenPriority.has(id)) continue;
    seenPriority.add(id);
    extraPriority.push(id);
  }
  if (extraPriority.length) {
    currentPriority.push(...extraPriority);
    if (typeof saveSourceList === 'function') saveSourceList(priorityKey, currentPriority);
    added += extraPriority.length;
  }
  const currentPrefs = typeof sourcePreferences !== 'undefined' && Array.isArray(sourcePreferences) ? sourcePreferences : [];
  const extraPrefs = [];
  for (const item of preferences.preferredSources || []) {
    if (!item || typeof item.key !== 'string' || !Number.isFinite(item.seconds) || typeof item.id !== 'string') continue;
    const exists = currentPrefs.some(other => other.key === item.key && Math.abs(other.seconds - item.seconds) <= 2) ||
      extraPrefs.some(other => other.key === item.key && Math.abs(other.seconds - item.seconds) <= 2);
    if (exists) continue;
    extraPrefs.push({ key: item.key, seconds: item.seconds, id: item.id });
  }
  if (extraPrefs.length) {
    currentPrefs.push(...extraPrefs);
    if (typeof saveSourceList === 'function') saveSourceList(preferenceKey, currentPrefs);
    added += extraPrefs.length;
  }
  if (typeof mergeDailyBlockedItems === 'function') added += mergeDailyBlockedItems(preferences.dailyBlocked || []);
  if (typeof refreshSourceSettings === 'function') refreshSourceSettings();
  return added;
}

function backupSnapshot() {
  const body = new FormData();
  const playlists = orderedPlaylists().map(({ coverBlob, tracks, ...playlist }, index) => {
    if (coverBlob) {
      body.append(`cover-${index}`, coverBlob, 'cover');
      playlist.coverType = coverBlob.type;
    }
    return { ...playlist, tracks: tracks.map(describeTrack) };
  });
  const manifest = JSON.stringify({ format: 'soundtrack-library', version: 1, playlists,
    likes: libraryData.likes.map(describeTrack), preferences: backupPreferences() });
  body.append('library', new Blob([manifest], { type: 'application/json' }), 'library.json');
  return body;
}

async function mergeRestoredLibrary(backup) {
  const records = backup.playlists.map(({ coverType, coverData, ...record }) => {
    const coverBlob = coverData ? new Blob([Uint8Array.from(atob(coverData), character => character.charCodeAt(0))], { type: coverType }) : undefined;
    return { ...record, coverBlob };
  });
  const added = await mergePlaylistRecords(records);
  const likes = [...libraryData.likes];
  const keys = new Set(likes.map(libraryKey));
  for (const track of backup.likes) {
    const key = libraryKey(track);
    if (keys.has(key)) continue;
    keys.add(key);
    likes.push(track);
  }
  const newLikes = likes.length - libraryData.likes.length;
  if (!saveTrackList('likes', likes)) throw new Error('歌单已恢复，喜欢记录保存失败。请检查磁盘空间后重试。');
  if (activePane === 'likes') renderLibrary('likes');
  const preferences = mergeBackupPreferences(backup.preferences);
  updateBackupSummary();
  return `新增 ${added} 份歌单、${newLikes} 条喜欢记录、${preferences} 项个人偏好，${records.length - added} 份歌单保留本机版本${backup.missingLocal ? `，${backup.missingLocal} 个本地文件未包含在备份中` : ''}。`;
}

function initLibraryBackup() {
  const dialog = $('#libraryBackupDialog');
  const status = $('#libraryBackupStatus');
  const backup = $('#exportLibrary');
  const restore = $('#restoreLibrary');
  const file = $('#restoreLibraryFile');
  const close = dialog.querySelector('[data-close-dialog]');
  const preview = $('#backupRestorePreview');
  const details = $('#backupRestoreDetails');
  const confirm = $('#confirmRestoreLibrary');
  let pendingFile = null;
  let selection = 0;
  function clearPreview() {
    selection++;
    pendingFile = null;
    file.value = '';
    details.textContent = '';
    preview.hidden = true;
    backup.disabled = restore.disabled = close.disabled;
  }
  const message = (text, error = false) => {
    status.textContent = text;
    status.toggleAttribute('data-error', error);
    status.hidden = !text;
  };
  async function requestBackup(url, body, pending, resolve) {
    close.disabled = backup.disabled = restore.disabled = true;
    message(pending);
    try {
      const response = await fetch(url, { method: 'POST', body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作失败，请重试。');
      message(await resolve(result));
    } catch (error) {
      message(error.message || '操作失败，请重试。', true);
    } finally {
      close.disabled = false;
      backup.disabled = restore.disabled = Boolean(pendingFile);
    }
  }
  $('#openBackup').onclick = () => { clearPreview(); message(''); updateBackupSummary(); dialog.showModal(); };
  dialog.addEventListener('close', clearPreview);
  $('#cancelRestoreLibrary').onclick = () => { clearPreview(); message(''); restore.focus(); };
  dialog.addEventListener('cancel', event => { if (close.disabled) event.preventDefault(); });
  backup.onclick = () => requestBackup('/api/library/backup', backupSnapshot(), '正在生成 ZIP 备份…', result => {
    const download = document.createElement('a');
    download.href = result.url;
    download.download = '';
    document.body.appendChild(download);
    download.click();
    download.remove();
    return result.missingLocal ? `备份开始下载，${result.missingLocal} 个本地文件已找不到，只保存了记录。` : '备份已生成，正在下载 ZIP 文件。';
  });
  restore.onclick = () => file.click();
  file.onchange = () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    clearPreview();
    const token = selection;
    const body = new FormData();
    body.append('backup', chosen);
    requestBackup('/api/library/backup/inspect', body, '正在检查备份清单…', result => {
      if (token !== selection) return '';
      const ids = new Set(orderedPlaylists().map(p => p.id));
      const existing = result.playlistIds.filter(id => ids.has(id)).length;
      details.textContent = [
        chosen.name,
        `将新增 ${result.playlistCount - existing} 份歌单，已有 ${existing} 份保留本机版本`,
        `喜欢 ${result.likeCount} 条 · 本地音频 ${result.localAudioCount} 个`,
        result.missingLocalCount ? `另有 ${result.missingLocalCount} 个本地文件缺失` : '',
        backupPreferenceSummary(result.preferences)
      ].filter(Boolean).join('\n');
      pendingFile = chosen;
      preview.hidden = false;
      confirm.focus();
      return '';
    });
  };
  confirm.onclick = () => {
    if (!pendingFile || close.disabled) return;
    const body = new FormData();
    body.append('backup', pendingFile);
    clearPreview();
    requestBackup('/api/library/restore', body, '正在恢复到音乐库…', mergeRestoredLibrary);
  };
}
