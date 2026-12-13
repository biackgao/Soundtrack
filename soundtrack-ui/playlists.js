'use strict';

const startingPlaylists = [
  ['城市夜航', '华语抒情', '0 0', '#382644', [
    ['晴天', '周杰伦'], ['小幸运', '田馥甄'], ['富士山下', '陈奕迅'], ['我怀念的', '孙燕姿']
  ]],
  ['唱片里的旧时光', '经典华语', '50% 0', '#5d2f47', [
    ['红豆', '王菲'], ['当爱已成往事', '李宗盛'], ['光阴的故事', '罗大佑'], ['漂洋过海来看你', '娃娃']
  ]],
  ['留一点安静', '轻音乐', '100% 0', '#254350', [
    ['River Flows in You', 'Yiruma'], ['Kiss the Rain', 'Yiruma'], ['风居住的街道', '矶村由纪子']
  ]],
  ['爵士小夜场', '经典爵士', '0 100%', '#5c3d38', [
    ['Take Five', 'Dave Brubeck'], ['Autumn Leaves', 'Bill Evans'], ['Blue in Green', 'Miles Davis']
  ]],
  ['公路上的风', '欧美流行', '50% 100%', '#594358', [
    ['Viva La Vida', 'Coldplay'], ['Counting Stars', 'OneRepublic'], ['Hello', 'Adele'], ['Yellow', 'Coldplay']
  ]],
  ['月光下的琴键', '古典钢琴', '100% 100%', '#2a3455', [
    ['Clair de Lune', 'Debussy'], ['Für Elise', 'Beethoven'], ['Gymnopédie No. 1', 'Erik Satie']
  ]]
];

const playlistRecords = new Map();
const coverUrls = new Map();
let playlistsDatabase;
let playlistsReady = false;
let editorPlaylist = null;
let editorTrack = null;
let pickerTrack = null;
let savingToPlaylist = false;
let deletingPlaylist = null;
let playlistImportRequest = null;

function openPlaylistsDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('soundtrack-library', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('playlists', { keyPath: 'id' });
      startingPlaylists.forEach(([title, genre, coverPosition, coverColor, songs], order) => {
        store.add({ id: `starter-${order}`, title, genre, coverPosition, coverColor, order,
          tracks: songs.map(([song_name, singers]) => ({ song_name, singers })) });
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function loadPlaylists() {
  return new Promise((resolve, reject) => {
    const request = playlistsDatabase.transaction('playlists').objectStore('playlists').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function changePlaylist(id, update) {
  return new Promise((resolve, reject) => {
    const transaction = playlistsDatabase.transaction('playlists', 'readwrite');
    const store = transaction.objectStore('playlists');
    const request = store.get(id);
    let saved;
    request.onsuccess = () => {
      try {
        saved = update(request.result);
        if (saved === null) store.delete(id);
        else store.put(saved);
      } catch { transaction.abort(); }
    };
    transaction.oncomplete = () => resolve(saved);
    transaction.onabort = () => reject(transaction.error || new Error('Playlist change canceled'));
    transaction.onerror = () => reject(transaction.error);
  });
}

function orderedPlaylists() {
  return [...playlistRecords.values()].sort((first, second) => first.order - second.order);
}

function mergePlaylistRecords(records) {
  return new Promise((resolve, reject) => {
    const transaction = playlistsDatabase.transaction('playlists', 'readwrite');
    const store = transaction.objectStore('playlists');
    const inserted = [];
    const order = Date.now();
    for (const [index, record] of records.entries()) {
      const existing = store.get(record.id);
      existing.onsuccess = () => {
        if (existing.result) return;
        const playlist = { ...record, order: order + index };
        store.add(playlist);
        inserted.push(playlist);
      };
    }
    transaction.oncomplete = () => {
      for (const playlist of inserted) playlistRecords.set(playlist.id, playlist);
      renderPlaylistCards();
      resolve(inserted.length);
    };
    transaction.onabort = () => reject(new Error('歌单恢复失败，请检查磁盘空间后重试。'));
  });
}

function releasePlaylistCover(id) {
  const cover = coverUrls.get(id);
  if (cover) { URL.revokeObjectURL(cover); coverUrls.delete(id); }
}

function applyPlaylistChange(playlist) {
  releasePlaylistCover(playlist.id);
  playlistRecords.set(playlist.id, playlist);
  renderPlaylistCards();
  if (activePane === 'playlist' && openPlaylistId === playlist.id) renderLibrary('playlist', playlist);
}

function renderPlaylistCards() {
  const playlists = orderedPlaylists();
  const cards = playlists.map(playlist => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'playlist-card';
    card.innerHTML = '<span class="playlist-cover" aria-hidden="true"></span><span class="playlist-caption"><strong></strong><small></small></span>';
    const cover = card.querySelector('.playlist-cover');
    if (playlist.coverBlob) {
      if (!coverUrls.has(playlist.id)) coverUrls.set(playlist.id, URL.createObjectURL(playlist.coverBlob));
      cover.classList.add('custom-cover');
      cover.style.setProperty('--local-cover', `url("${coverUrls.get(playlist.id)}")`);
    } else if (playlist.coverPosition) {
      cover.style.setProperty('--cover-position', playlist.coverPosition);
      cover.style.setProperty('--cover-color', playlist.coverColor);
    } else {
      cover.classList.add('blank-cover');
    }
    card.querySelector('strong').textContent = playlist.title;
    card.querySelector('small').textContent = playlist.genre ? `${playlist.genre} · ${playlist.tracks.length} 首` : `${playlist.tracks.length} 首`;
    card.onclick = () => showPlaylist(playlist);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'playlist-card-delete';
    remove.title = '删除歌单';
    remove.setAttribute('aria-label', `删除歌单「${playlist.title}」`);
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6m4-6v6"/></svg>';
    remove.onclick = () => openPlaylistDeleteDialog(playlist);
    const wrapper = document.createElement('div');
    wrapper.className = 'playlist-card-wrap';
    wrapper.append(card, remove);
    return wrapper;
  });
  $('#playlistGrid').replaceChildren(...cards);
  const sidebar = $('#sidebarPlaylistList');
  const focusedId = sidebar.contains(document.activeElement) ? document.activeElement.dataset.playlistId : null;
  const links = playlists.map(playlist => {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'nav-item';
    link.dataset.playlistId = playlist.id;
    link.title = playlist.title;
    link.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h15M4 11h10M4 16h8m6-4v6m0-6 3 1m-3 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z"/></svg><span></span>';
    link.lastElementChild.textContent = playlist.title;
    link.onclick = () => showPlaylist(playlist);
    if (playlist.id === openPlaylistId) link.setAttribute('aria-current', 'page');
    return link;
  });
  sidebar.replaceChildren(...links);
  links.find(link => link.dataset.playlistId === focusedId)?.focus({ preventScroll: true });
  const status = $('#playlistStatus');
  status.hidden = cards.length !== 0;
  status.textContent = '还没有歌单，点击「新建歌单」即可创建。';
}

function showPlaylist(playlist) {
  renderLibrary('playlist', playlist);
  $('#libraryView').scrollTop = 0;
}

function initPlaylistImport() {
  const dialog = $('#playlistImportDialog');
  const form = $('#playlistImportForm');
  const feedback = $('#playlistImportStatus');
  const submit = $('#submitPlaylistImport');
  const cancel = dialog.querySelector('[data-close-dialog]');
  const open = () => {
    form.reset();
    feedback.hidden = true;
    submit.disabled = cancel.disabled = false;
    dialog.showModal();
    $('#playlistImportLink').focus();
  };
  $('#importPlaylist').onclick = $('#sidebarImportPlaylist').onclick = open;
  dialog.addEventListener('close', () => { if (!dialog.open) playlistImportRequest?.abort(); });
  dialog.addEventListener('cancel', event => { if (cancel.disabled) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    const controller = new AbortController();
    playlistImportRequest = controller;
    submit.disabled = true;
    feedback.removeAttribute('data-error');
    feedback.textContent = '正在读取歌单和曲目…';
    feedback.hidden = false;
    let errorMessage = '暂时无法导入歌单，请重试。';
    try {
      const response = await fetch('/api/playlist/import', { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: $('#playlistImportLink').value }) });
      const result = await response.json();
      if (!response.ok) { errorMessage = result.error || errorMessage; throw new Error(errorMessage); }
      if (!dialog.open || controller.signal.aborted) return;
      const coverBlob = result.cover ? new Blob([Uint8Array.from(atob(result.cover.data), character => character.charCodeAt(0))], { type: result.cover.type }) : undefined;
      cancel.disabled = true;
      let duplicate = false;
      const record = await changePlaylist(result.id, current => {
        duplicate = Boolean(current);
        return current || { id: result.id, title: result.title, tracks: result.tracks, order: Date.now(),
          coverBlob, importMissing: result.missing };
      });
      applyPlaylistChange(record);
      dialog.close();
      showPlaylist(record);
      toast(duplicate ? '这份歌单已导入，已打开本地版本' : `已导入 ${record.tracks.length} 首歌曲`);
    } catch {
      if (!controller.signal.aborted && dialog.open) {
        feedback.textContent = errorMessage;
        feedback.setAttribute('data-error', '');
      }
    } finally {
      if (playlistImportRequest === controller) {
        playlistImportRequest = null;
        submit.disabled = cancel.disabled = false;
      }
    }
  };
}

function openPlaylistDeleteDialog(playlist) {
  if (!playlist) return;
  deletingPlaylist = playlist;
  $('#playlistDeleteMessage').textContent = `确定删除「${playlist.title}」吗？`;
  $('#playlistDeleteError').hidden = true;
  $('#playlistDeleteDialog').showModal();
}

async function confirmPlaylistDelete() {
  const { id } = deletingPlaylist;
  const dialog = $('#playlistDeleteDialog');
  const confirm = $('#confirmPlaylistDelete');
  const cancel = dialog.querySelector('[data-close-dialog]');
  const feedback = $('#playlistDeleteError');
  confirm.disabled = cancel.disabled = true;
  feedback.hidden = true;
  try {
    await changePlaylist(id, () => null);
    releasePlaylistCover(id);
    playlistRecords.delete(id);
    dialog.close();
    renderPlaylistCards();
    if (openPlaylistId === id) showPane('home');
    $('#createPlaylist').focus();
    toast('歌单已删除');
  } catch {
    feedback.textContent = '删除失败，请重试。';
    feedback.hidden = false;
  } finally {
    confirm.disabled = cancel.disabled = false;
  }
}

function uniquePlaylistTracks(target) {
  const tracks = new Map();
  for (const track of target) {
    const key = libraryKey(track);
    if (!tracks.has(key)) tracks.set(key, describeTrack(track));
  }
  return [...tracks.values()];
}

function openPlaylistEditor(playlist = null, target = null) {
  editorPlaylist = playlist;
  editorTrack = Array.isArray(target) ? uniquePlaylistTracks(target) : target;
  $('#playlistForm').reset();
  $('#playlistError').hidden = true;
  $('#playlistEditorTitle').textContent = playlist ? '编辑歌单' : '新建歌单';
  if (Array.isArray(editorTrack)) $('#playlistEditorTitle').textContent += ` · 已选 ${editorTrack.length} 首曲目`;
  $('#playlistName').value = playlist?.title || '';
  $('#playlistEditor').showModal();
  $('#playlistName').focus();
}

async function readPlaylistCover(file) {
  if (!file.type.startsWith('image/') || file.size > 20 * 1024 * 1024) {
    throw new Error('请选择 20 MB 以内的图片。');
  }
  const url = URL.createObjectURL(file);
  try {
    const preview = new Image();
    preview.src = url;
    await preview.decode();
    return file.slice(0, file.size, file.type);
  } catch {
    throw new Error('这张图片无法读取，请试试 JPG、PNG 或 WebP。');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function openPlaylistPicker(target) {
  if (!playlistsReady) { toast('歌单暂时无法打开'); return; }
  pickerTrack = Array.isArray(target) ? uniquePlaylistTracks(target) : describeTrack(target);
  $('#pickerTrack').textContent = Array.isArray(pickerTrack)
    ? `已选 ${pickerTrack.length} 首曲目` : `${target.song_name} · ${target.singers}`;
  renderPlaylistOptions();
  $('#playlistPicker').showModal();
}

function renderPlaylistOptions() {
  const batch = Array.isArray(pickerTrack);
  const selected = batch ? pickerTrack : [pickerTrack];
  const missing = playlist => {
    const keys = new Set(playlist.tracks.map(libraryKey));
    return selected.filter(track => !keys.has(libraryKey(track)));
  };
  const options = orderedPlaylists().map(playlist => {
    const button = document.createElement('button');
    button.className = 'playlist-option';
    button.type = 'button';
    const title = document.createElement('span');
    title.textContent = playlist.title;
    const detail = document.createElement('small');
    const saved = missing(playlist).length === 0;
    button.disabled = saved;
    detail.textContent = saved ? '已收藏' : `${playlist.tracks.length} 首`;
    button.append(title, detail);
    button.onclick = async () => {
      if (savingToPlaylist) return;
      savingToPlaylist = true;
      let added = 0;
      const picker = $('#playlistPicker');
      picker.querySelectorAll('button').forEach(control => { control.disabled = true; });
      try {
        const updated = await changePlaylist(playlist.id, current => {
          const additions = missing(current);
          current.tracks.push(...additions);
          added = additions.length;
          return current;
        });
        applyPlaylistChange(updated);
        picker.close();
        toast(batch ? `「${updated.title}」新增 ${added} 首，跳过 ${selected.length - added} 首` : `已收藏到「${updated.title}」`);
      } catch {
        renderPlaylistOptions();
        toast('歌单保存失败，请重试');
      } finally {
        savingToPlaylist = false;
        picker.querySelectorAll('.dialog-actions button').forEach(control => { control.disabled = false; });
      }
    };
    return button;
  });
  $('#playlistOptions').replaceChildren(...options);
}

async function removeFromPlaylist(playlist, track, button) {
  button.disabled = true;
  try {
    const key = libraryKey(track);
    applyPlaylistChange(await changePlaylist(playlist.id, current => {
      current.tracks = current.tracks.filter(item => libraryKey(item) !== key);
      return current;
    }));
  } catch {
    button.disabled = false;
    toast('曲目暂未移出，请重试');
  }
}

function bindCollect(button, track) {
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14m-14 5h9m-9 5h9m4-3v6m-3-3h6"/></svg>';
  button.setAttribute('aria-label', '收藏到歌单');
  button.title = '收藏到歌单';
  button.onclick = () => openPlaylistPicker(track);
}

async function initPlaylists() {
  initPlaylistImport();
  $('#createPlaylist').onclick = () => openPlaylistEditor();
  $('#editPlaylist').onclick = () => openPlaylistEditor(playlistRecords.get(openPlaylistId));
  $('#deletePlaylist').onclick = () => openPlaylistDeleteDialog(playlistRecords.get(openPlaylistId));
  $('#confirmPlaylistDelete').onclick = confirmPlaylistDelete;
  $('#playlistDeleteDialog').addEventListener('cancel', event => {
    if ($('#confirmPlaylistDelete').disabled) event.preventDefault();
  });
  $('#newPlaylistFromPicker').onclick = () => {
    $('#playlistPicker').close();
    openPlaylistEditor(null, pickerTrack);
  };
  document.querySelectorAll('[data-close-dialog]').forEach(button => {
    button.onclick = () => button.closest('dialog').close();
  });
  $('#playlistForm').onsubmit = async (event) => {
    event.preventDefault();
    const title = $('#playlistName').value.trim();
    const feedback = $('#playlistError');
    if (!title) { feedback.textContent = '请输入歌单名。'; feedback.hidden = false; return; }
    const submit = $('#savePlaylist');
    const cancel = $('#playlistEditor [data-close-dialog]');
    submit.disabled = cancel.disabled = true;
    feedback.hidden = true;
    const existing = editorPlaylist;
    const track = editorTrack;
    const file = $('#playlistImage').files[0];
    try {
      const coverBlob = file ? await readPlaylistCover(file) : null;
      const id = existing ? existing.id : crypto.randomUUID();
      const saved = await changePlaylist(id, current => {
        if (existing && !current) throw new Error('Playlist was deleted');
        const playlist = current || { id, order: Date.now(), tracks: Array.isArray(track) ? [...track] : track ? [track] : [] };
        playlist.title = title;
        if (coverBlob) playlist.coverBlob = coverBlob;
        return playlist;
      });
      applyPlaylistChange(saved);
      $('#playlistEditor').close();
      if (!existing) renderLibrary('playlist', saved);
      if (Array.isArray(track)) toast(`「${saved.title}」新增 ${track.length} 首`);
      else toast(track ? `已收藏到「${saved.title}」` : '歌单已保存');
    } catch (error) {
      feedback.textContent = error.message.startsWith('这张') || error.message.startsWith('请选择') ? error.message : '歌单保存失败，请重试。';
      feedback.hidden = false;
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  };
  $('#playlistEditor').addEventListener('cancel', event => {
    if ($('#savePlaylist').disabled) event.preventDefault();
  });
  $('#playlistPicker').addEventListener('cancel', event => {
    if (savingToPlaylist) event.preventDefault();
  });
  try {
    playlistsDatabase = await openPlaylistsDatabase();
    for (const playlist of await loadPlaylists()) playlistRecords.set(playlist.id, playlist);
    renderPlaylistCards();
    playlistsReady = true;
    $('#createPlaylist').disabled = false;
    $('#importPlaylist').disabled = $('#sidebarImportPlaylist').disabled = false;
    $('#openBackup').disabled = false;
  } catch {
    $('#playlistStatus').textContent = '自建歌单暂时无法加载，请重新打开声轨。';
    $('#playlistStatus').hidden = false;
  }
}
