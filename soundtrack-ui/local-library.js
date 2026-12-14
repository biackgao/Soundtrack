'use strict';

const localAudioExtension = /\.(mp3|flac|wav|m4a|aac|ogg|oga|opus|webm|mp4)$/i;
let importingLocalMusic = false;

function localLibraryStatus(message) {
  const status = $('#localLibraryStatus');
  status.textContent = message;
  status.hidden = activePane !== 'local' || !message;
}

async function refreshLocalLibrary() {
  const response = await fetch('/api/local/tracks');
  if (!response.ok) throw new Error('本地音乐暂时无法读取');
  libraryData.local = applyLocalOrder(await response.json());
  if (activePane === 'local') renderLibrary('local');
}

function openLocalLibrary() {
  renderLibrary('local');
  refreshLocalLibrary().then(() => monitorAcoustic()).catch(error => localLibraryStatus(error.message));
}

let acousticTimer;
let acousticRevision = 0;
let pendingRadio = false;

function stopAcousticMonitor() {
  clearTimeout(acousticTimer);
  acousticRevision++;
  pendingRadio = false;
  $('#acousticRadio').disabled = false;
  $('#acousticScan').disabled = false;
}

async function acousticRequest(path, body) {
  const response = await fetch('/api/local/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '暂时无法分析本地音乐，请稍后再试。');
  return data;
}

function acousticNotice(message) {
  const status = $('#acousticStatus');
  status.textContent = message;
  status.hidden = activePane !== 'local' || !message;
}

async function monitorAcoustic(start = false) {
  clearTimeout(acousticTimer);
  const revision = ++acousticRevision;
  const scan = $('#acousticScan');
  if (start) scan.disabled = true;
  try {
    const state = await (start ? acousticRequest('acoustic/scan', {}) : acousticRequest('acoustic/status'));
    if (revision !== acousticRevision) return;
    scan.disabled = state.scanning;
    if (activePane !== 'local') {
      pendingRadio = false;
      return;
    }
    if (state.scanning) {
      acousticNotice(`${pendingRadio ? '正在准备听感电台' : '正在扫描声学特征'} · 已建立 ${state.indexed} / ${state.total} 首`);
      acousticTimer = setTimeout(() => monitorAcoustic(), 1500);
      return;
    }
    acousticNotice(!state.available ? '暂时找不到内置 FFmpeg，请检查 tools 目录中的 ffmpeg.exe。'
      : state.total < 2 ? '添加至少两首本地音乐，就可以查找相似歌曲。'
      : `已建立声学特征 ${state.indexed} / ${state.total} 首${state.indexed < state.total ? ' · 扫描可补充尚未分析的歌曲' : ''}`);
    if (pendingRadio && state.indexed) {
      pendingRadio = false;
      await recommendLocal(null, $('#acousticRadio'), false);
    } else if (pendingRadio) {
      toast('未能读取音频，请检查文件和内置 FFmpeg。');
    }
  } catch (error) {
    if (revision !== acousticRevision) return;
    scan.disabled = false;
    acousticNotice(error.message);
  }
  pendingRadio = false;
  $('#acousticRadio').disabled = false;
}

async function recommendLocal(seed, button, allowScan = true) {
  if (libraryData.local.length < 2) return toast('请先添加至少两首本地音乐。');
  button.disabled = true;
  try {
    const ids = new Set(libraryData.local.map(song => song.local_id));
    const seed_ids = libraryData.likes.map(song => song.local_id).filter(id => ids.has(id)).slice(0, 100);
    if (!seed && allowScan) {
      const state = await acousticRequest('acoustic/status');
      if (activePane !== 'local') return;
      if (state.available && (state.scanning || (state.indexed < state.total && state.indexed < seed_ids.length + 10))) {
        pendingRadio = true;
        await monitorAcoustic(true);
        return;
      }
    }
    const { tracks } = seed
      ? await acousticRequest('similar/' + encodeURIComponent(seed.local_id) + '?limit=10')
      : await acousticRequest('acoustic/radio', { seed_ids });
    if (activePane !== 'local') return;
    if (!tracks.length) return toast('暂时没有其他可推荐的歌曲，请扫描声学特征或添加更多音乐。');
    if (seed) showSimilarTracks(seed, tracks);
    else {
      startQueue(tracks, 0);
      toast(`听感电台 · ${seed_ids.length ? '根据本地喜欢推荐' : '从已扫描音乐中选取'} ${tracks.length} 首`);
    }
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = !seed && pendingRadio;
  }
}

function showSimilarTracks(seed, tracks) {
  const dialog = $('#similarDialog');
  $('#similarTitle').textContent = `与「${seed.song_name}」听感相似`;
  const list = $('#similarTracks');
  list.replaceChildren();
  const play = index => {
    dialog.close();
    startQueue(tracks, index);
  };
  tracks.forEach((track, index) => {
    const row = document.createElement('div');
    row.innerHTML = '<button type="button" class="library-track-title" title="播放"><strong></strong><small></small></button><button type="button" class="playlist-action">加入队列</button>';
    row.querySelector('strong').textContent = `${track.song_name} · ${track.singers}`;
    row.querySelector('small').textContent = `${track.similarity}% · ${track.label}`;
    row.firstElementChild.onclick = () => play(index);
    row.lastElementChild.onclick = () => {
      if (addToPlaybackQueue(track, false)) row.lastElementChild.textContent = '已入队';
    };
    list.appendChild(row);
  });
  $('#playSimilar').onclick = () => play(0);
  $('#queueSimilar').onclick = () => {
    tracks.forEach(track => addToPlaybackQueue(track, false, true));
    dialog.close();
    toast('已更新播放队列');
  };
  dialog.showModal();
  list.scrollTop = 0;
}

async function filesInEntry(entry, files) {
  if (entry.isFile) {
    if (localAudioExtension.test(entry.name)) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      files.push(file);
    }
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await filesInEntry(child, files);
    }
  }
}

async function importLocalMusic(getFiles) {
  if (importingLocalMusic) { toast('正在添加本地音乐，请稍候'); return; }
  importingLocalMusic = true;
  $('#chooseLocalFiles').disabled = $('#chooseLocalFolder').disabled = true;
  renderLibrary('local');
  $('#libraryView').scrollTop = 0;
  localLibraryStatus('正在查找音频文件…');
  try {
    const files = (await getFiles()).filter(file => localAudioExtension.test(file.name));
    let successful = 0;
    let failed = 0;
    let next = 0;
    const importBatch = async () => {
      while (next < files.length) {
        const file = files[next++];
        const body = new FormData();
        body.append('audio', file, file.name);
        try {
          const response = await fetch('/api/local/import', { method: 'POST', body });
          if (response.ok) successful++;
          else failed++;
        } catch { failed++; }
        localLibraryStatus(`正在添加本地音频 ${successful + failed} / ${files.length}…`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, files.length) }, importBatch));
    await refreshLocalLibrary();
    if (activePane === 'local') monitorAcoustic();
    localLibraryStatus(files.length ? `已添加 ${successful} 首${failed ? `，${failed} 个文件添加失败` : ''}。` : '这里没有找到支持的音频文件。');
  } catch {
    localLibraryStatus('本地音乐导入中断，请检查文件或文件夹能否读取，再试一次。');
  } finally {
    importingLocalMusic = false;
    $('#chooseLocalFiles').disabled = $('#chooseLocalFolder').disabled = false;
  }
}

async function collectCompletedDownload(id, button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/local/download/${encodeURIComponent(id)}`, { method: 'POST' });
    if (!response.ok) throw new Error('Download is unavailable');
    openPlaylistPicker(await response.json());
    if (activePane === 'local') refreshLocalLibrary().catch(error => localLibraryStatus(error.message));
  } catch { toast('已下载的文件暂不可用'); }
  finally { button.disabled = false; }
}

async function loadLocalTrackMetadata(track, token) {
  if (!track?.local_id) return;
  try {
    const response = await fetch('/api/local/meta/' + encodeURIComponent(track.local_id), { cache: 'no-store' });
    if (!response.ok) return;
    const meta = await response.json();
    if (token !== currentToken || track !== currentTrack) return;
    if (meta.album && !track.album) track.album = meta.album;
    if (meta.has_cover && meta.cover_url) {
      if (typeof setNowPlayingCover === 'function') setNowPlayingCover(meta.cover_url, token, track);
      if (typeof updateMediaSessionMetadata === 'function') updateMediaSessionMetadata(track, meta.cover_url);
    }
    if (meta.lyric && typeof applyLoadedLyrics === 'function') {
      applyLoadedLyrics({ lyric: meta.lyric }, token);
    }
  } catch { /* Keep local playback smooth even if metadata lookup fails. */ }
}

function initLocalLibrary() {
  $('#acousticRadio').onclick = event => recommendLocal(null, event.currentTarget);
  $('#acousticScan').onclick = () => monitorAcoustic(true);
  const files = $('#localFilesInput');
  const folder = $('#localFolderInput');
  files.accept = '.mp3,.flac,.wav,.m4a,.aac,.ogg,.oga,.opus,.webm,.mp4';
  $('#chooseLocalFiles').onclick = () => files.click();
  $('#chooseLocalFolder').onclick = () => folder.click();
  for (const input of [files, folder]) input.onchange = () => {
    const picked = Array.from(input.files);
    input.value = '';
    if (picked.length) importLocalMusic(() => picked);
  };

  const indicator = $('#localDropIndicator');
  const droppingFiles = event => event.dataTransfer?.types.includes('Files') && !document.querySelector('dialog[open]');
  document.addEventListener('dragover', event => {
    if (!droppingFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    indicator.hidden = false;
  });
  document.addEventListener('dragleave', event => {
    if (!event.relatedTarget) indicator.hidden = true;
  });
  document.addEventListener('drop', event => {
    if (!droppingFiles(event)) return;
    event.preventDefault();
    indicator.hidden = true;
    const entries = Array.from(event.dataTransfer.items, item => item.getAsEntry?.() || item.webkitGetAsEntry?.()).filter(Boolean);
    const direct = Array.from(event.dataTransfer.files);
    importLocalMusic(async () => {
      if (!entries.length) return direct;
      const found = [];
      for (const entry of entries) await filesInEntry(entry, found);
      return found;
    });
  });
}
