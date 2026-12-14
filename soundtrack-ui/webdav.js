'use strict';

/* WebDAV / Subsonic Private Cloud Library UI & Account Binding */

let webdavTracks = [];
let webdavBound = false;
let webdavFilter = '';

async function webdavApi(path, body) {
  const options = { cache: 'no-store', redirect: 'error' };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const resp = await fetch(path, options);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || '操作失败，请重试');
  return data;
}

function renderWebdavList() {
  const list = $('#webdavTracks');
  const empty = $('#webdavEmpty');
  const status = $('#webdavStatusText');
  if (!list || !empty) return;
  const q = webdavFilter.trim().toLowerCase();
  const visible = q ? webdavTracks.filter(t =>
    `${t.song_name || ''} ${t.singers || ''} ${t.album || ''}`.toLowerCase().includes(q)
  ) : webdavTracks;

  if (status) {
    status.textContent = q ? `筛选 ${visible.length} / ${webdavTracks.length} 首` : `共读取 ${webdavTracks.length} 首私人云曲目`;
  }
  empty.hidden = visible.length > 0;
  empty.textContent = q ? `未找到包含「${webdavFilter.trim()}」的曲目。` : '当前目录暂未扫描到支持的音频文件，可点击「刷新列表」或在「账号绑定」检查目录路径。';
  $('#webdavPlayAll').hidden = $('#webdavQueueAll').hidden = !visible.length;
  $('#webdavPlayAll').onclick = () => startQueue(visible, 0);
  $('#webdavQueueAll').onclick = () => {
    if (!playbackQueue) {
      playbackQueue = createPlaybackQueue(null, [], -1);
      resetShuffle();
    }
    const added = appendMissingQueueTracks(visible);
    toast(added ? `已加入队列 ${added} 首私人云曲目` : '这些曲目已在队列中');
  };

  list.replaceChildren(...visible.map((track, idx) => {
    const li = document.createElement('li');
    li.className = 'library-track catalog-track-row';
    li.innerHTML = `<span class="library-track-number">${idx + 1}</span>
      <button type="button" class="library-track-title" title="播放"><strong></strong><small></small></button>
      <span class="library-track-source"></span>
      <span class="library-track-actions">
        <button type="button" class="favorite-button"></button>
        <button type="button" class="collect-button"></button>
      </span>`;
    li.querySelector('strong').textContent = track.song_name;
    li.querySelector('small').textContent = [track.singers, track.album].filter(Boolean).join(' · ');
    li.querySelector('.library-track-source').textContent = [track.ext?.toUpperCase(), track.file_size].filter(Boolean).join(' · ');
    li.querySelector('.library-track-title').onclick = () => startQueue(visible, idx);
    bindFavorite(li.querySelector('.favorite-button'), track);
    bindCollect(li.querySelector('.collect-button'), track);
    return li;
  }));
}

async function openWebdavLibrary(refresh = false) {
  showPane('webdav');
  $('#webdavView').scrollTop = 0;
  const status = $('#webdavStatusText');
  if (status) status.textContent = '正在加载私人云曲库…';
  try {
    const data = await webdavApi('/api/webdav/tracks' + (refresh ? '?refresh=1' : ''));
    webdavTracks = Array.isArray(data.tracks) ? data.tracks : [];
    renderWebdavList();
  } catch (error) {
    webdavTracks = [];
    if (status) status.textContent = error.message;
    $('#webdavEmpty').hidden = false;
    $('#webdavEmpty').textContent = error.message;
    $('#webdavTracks').replaceChildren();
    $('#webdavPlayAll').hidden = $('#webdavQueueAll').hidden = true;
  }
}

function initWebdavAccount() {
  const navBtn = $('#navWebdav');
  const badge = $('#webdavBadge');
  const statusEl = $('#webdavAccountStatus');
  const msgEl = $('#webdavMessage');
  const modeEl = $('#webdavMode');
  const urlEl = $('#webdavUrl');
  const pathEl = $('#webdavRootPath');
  const userEl = $('#webdavUser');
  const passEl = $('#webdavPass');
  const saveBtn = $('#webdavSave');
  const testBtn = $('#webdavTest');
  const unbindBtn = $('#webdavUnbind');
  if (!modeEl || !urlEl || !saveBtn) return;

  function syncState(data) {
    webdavBound = Boolean(data.bound);
    if (navBtn) navBtn.hidden = !webdavBound;
    if (badge) badge.hidden = !webdavBound;
    if (statusEl) {
      statusEl.textContent = webdavBound
        ? `已绑定 · ${data.mode === 'subsonic' ? 'Subsonic / Navidrome' : 'WebDAV'} · ${data.url}`
        : '未绑定';
    }
    if (webdavBound) {
      modeEl.value = data.mode || 'webdav';
      urlEl.value = data.url || '';
      pathEl.value = data.root_path || '';
      userEl.value = data.username || '';
      passEl.placeholder = '留空则保持已保存的加密密码';
    } else {
      passEl.placeholder = '输入密码（仅本机 DPAPI 加密保存）';
    }
    pathEl.closest('label').hidden = modeEl.value === 'subsonic';
    testBtn.disabled = unbindBtn.disabled = !webdavBound;
  }

  modeEl.onchange = () => {
    pathEl.closest('label').hidden = modeEl.value === 'subsonic';
  };

  async function readState() {
    try {
      syncState(await webdavApi('/api/account/webdav'));
    } catch {
      if (statusEl) statusEl.textContent = '绑定状态未知';
    }
  }

  saveBtn.onclick = async () => {
    msgEl.textContent = '正在加密保存配置…';
    saveBtn.disabled = testBtn.disabled = unbindBtn.disabled = true;
    try {
      const data = await webdavApi('/api/account/webdav', {
        mode: modeEl.value,
        url: urlEl.value.trim(),
        root_path: pathEl.value.trim(),
        username: userEl.value.trim(),
        password: passEl.value
      });
      passEl.value = '';
      syncState(data);
      msgEl.textContent = '已加密保存，点击「测试连通」验证并在左侧打开「私人云曲库」。';
      toast('已保存私人云曲库配置');
    } catch (err) {
      msgEl.textContent = err.message;
    } finally {
      saveBtn.disabled = false;
      testBtn.disabled = unbindBtn.disabled = !webdavBound;
    }
  };

  testBtn.onclick = async () => {
    msgEl.textContent = '正在测试连通性…';
    testBtn.disabled = true;
    try {
      const data = await webdavApi('/api/account/webdav/test', {});
      msgEl.textContent = data.message || (data.ok ? '连通正常' : '连接失败');
    } catch (err) {
      msgEl.textContent = err.message;
    } finally {
      testBtn.disabled = !webdavBound;
    }
  };

  unbindBtn.onclick = async () => {
    msgEl.textContent = '';
    unbindBtn.disabled = true;
    try {
      const data = await webdavApi('/api/account/webdav/unbind', {});
      urlEl.value = pathEl.value = userEl.value = passEl.value = '';
      webdavTracks = [];
      syncState(data);
      if (activePane === 'webdav') showPane('home');
      msgEl.textContent = '已清除私人云曲库凭据。';
      toast('已解绑私人云曲库');
    } catch (err) {
      msgEl.textContent = err.message;
    } finally {
      unbindBtn.disabled = !webdavBound;
    }
  };

  $('#quarkAccountBtn')?.addEventListener('click', readState);
  $('#webdavRefreshBtn')?.addEventListener('click', () => openWebdavLibrary(true));
  const filterEl = $('#webdavFilterInput');
  if (filterEl) {
    filterEl.addEventListener('input', () => {
      webdavFilter = filterEl.value;
      renderWebdavList();
    });
  }
  readState();
}

initWebdavAccount();
