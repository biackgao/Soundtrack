'use strict';

/* Artist & Album Catalog Detail Views */

let catalogPreviousPane = 'home';
let catalogPreviousPlaylist = null;
let catalogRequestSeq = 0;

function rememberCatalogOrigin() {
  if (activePane !== 'catalog') {
    catalogPreviousPane = activePane;
    catalogPreviousPlaylist = openPlaylistId;
  }
}

function goBackFromCatalog() {
  if (catalogPreviousPane === 'playlist' && catalogPreviousPlaylist) {
    const pl = playlistRecords.get(catalogPreviousPlaylist);
    if (pl) { renderLibrary('playlist', pl); return; }
  }
  if (['likes', 'recent', 'local'].includes(catalogPreviousPane)) {
    renderLibrary(catalogPreviousPane);
    return;
  }
  showPane(catalogPreviousPane || 'home');
}

function renderCatalogTrackList(tracks) {
  const list = $('#catalogTracks');
  if (!list) return;
  if (!tracks.length) {
    list.replaceChildren();
    return;
  }
  const rows = tracks.map((track, index) => {
    const li = document.createElement('li');
    li.className = 'library-track catalog-track-row';
    li.innerHTML = `<span class="library-track-number">${index + 1}</span>
      <button type="button" class="library-track-title" title="播放"><strong></strong><small></small></button>
      <span class="library-track-source"></span>
      <span class="library-track-actions">
        <button type="button" class="favorite-button"></button>
        <button type="button" class="collect-button"></button>
      </span>`;
    li.querySelector('strong').textContent = track.song_name;
    li.querySelector('small').textContent = [track.singers, track.album].filter(Boolean).join(' · ');
    li.querySelector('.library-track-source').textContent = track.duration || '';
    li.querySelector('.library-track-title').onclick = () => startQueue(tracks, index);
    bindFavorite(li.querySelector('.favorite-button'), track);
    bindCollect(li.querySelector('.collect-button'), track);
    return li;
  });
  list.replaceChildren(...rows);
}

function setCatalogCover(url, round = false) {
  const box = $('#catalogCover');
  if (!box) return;
  box.classList.toggle('is-artist', round);
  box.innerHTML = '<div class="catalog-cover-ph">♪</div>';
  if (!url) return;
  const img = document.createElement('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.onload = () => box.replaceChildren(img);
  img.onerror = () => img.remove();
  img.src = url;
}

async function openArtistDetail(rawArtist) {
  const artist = String(rawArtist || '').split(/[,，、/&;；]|\s+(?:feat\.?|featuring|with)\s+/i)[0].trim();
  if (!artist || artist === '未知艺人' || artist === '选择一首歌开始') return;
  rememberCatalogOrigin();
  const seq = ++catalogRequestSeq;
  showPane('catalog');
  $('#catalogView').scrollTop = 0;
  $('#catalogKind').textContent = '歌手主页';
  $('#catalogTitle').textContent = artist;
  $('#catalogSubtitle').textContent = '正在加载热门曲目与专辑…';
  $('#catalogPlayAll').hidden = $('#catalogQueueAll').hidden = true;
  $('#catalogAlbumsSection').hidden = true;
  $('#catalogTracksHeading').textContent = '热门单曲';
  $('#catalogTracks').replaceChildren();
  setCatalogCover('', true);

  try {
    const resp = await fetch('/api/catalog/artist?name=' + encodeURIComponent(artist), { cache: 'no-store' });
    if (seq !== catalogRequestSeq) return;
    if (!resp.ok) throw new Error('暂未获取到该歌手详情');
    const data = await resp.json();
    if (seq !== catalogRequestSeq) return;
    $('#catalogTitle').textContent = data.artist || artist;
    setCatalogCover(data.cover_url || '', true);
    const tracks = data.hot_tracks || [];
    const albums = data.albums || [];
    $('#catalogSubtitle').textContent = `热门单曲 ${tracks.length} 首 · 专辑 ${albums.length} 张`;
    renderCatalogTrackList(tracks);
    $('#catalogPlayAll').hidden = $('#catalogQueueAll').hidden = !tracks.length;
    $('#catalogPlayAll').onclick = () => startQueue(tracks, 0);
    $('#catalogQueueAll').onclick = () => {
      if (!playbackQueue) {
        playbackQueue = createPlaybackQueue(null, [], -1);
        resetShuffle();
      }
      const added = appendMissingQueueTracks(tracks);
      toast(added ? `已加入队列 ${added} 首热门曲目` : '这些曲目已在队列中');
    };

    const albumsBox = $('#catalogAlbums');
    $('#catalogAlbumsSection').hidden = !albums.length;
    if (albums.length && albumsBox) {
      albumsBox.replaceChildren(...albums.map(alb => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'catalog-album-card';
        card.innerHTML = `<div class="catalog-album-art"><div class="catalog-cover-ph">♪</div></div>
          <strong></strong><small></small>`;
        card.querySelector('strong').textContent = alb.title;
        card.querySelector('small').textContent = alb.release_date || alb.artist || '';
        if (alb.cover_url) {
          const img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.onload = () => card.querySelector('.catalog-album-art').replaceChildren(img);
          img.onerror = () => img.remove();
          img.src = alb.cover_url;
        }
        card.onclick = () => openAlbumDetail(alb.title, alb.artist || data.artist || artist, alb.id, alb.provider);
        return card;
      }));
    }
  } catch (error) {
    if (seq !== catalogRequestSeq) return;
    $('#catalogSubtitle').textContent = error.message || '加载失败，请稍后重试';
  }
}

async function openAlbumDetail(name, artist = '', albumId = '', provider = '') {
  const title = String(name || '').trim();
  if ((!title || title === '—') && !albumId) return;
  rememberCatalogOrigin();
  const seq = ++catalogRequestSeq;
  showPane('catalog');
  $('#catalogView').scrollTop = 0;
  $('#catalogKind').textContent = '专辑详情';
  $('#catalogTitle').textContent = title || '专辑';
  $('#catalogSubtitle').textContent = '正在加载专辑曲目…';
  $('#catalogPlayAll').hidden = $('#catalogQueueAll').hidden = true;
  $('#catalogAlbumsSection').hidden = true;
  $('#catalogTracksHeading').textContent = '专辑曲目';
  $('#catalogTracks').replaceChildren();
  setCatalogCover('', false);

  try {
    const params = new URLSearchParams();
    if (title) params.set('name', title);
    if (artist) params.set('artist', artist);
    if (albumId) params.set('id', albumId);
    if (provider) params.set('provider', provider);
    const resp = await fetch('/api/catalog/album?' + params.toString(), { cache: 'no-store' });
    if (seq !== catalogRequestSeq) return;
    if (!resp.ok) throw new Error('暂未获取到专辑曲目');
    const data = await resp.json();
    if (seq !== catalogRequestSeq) return;
    $('#catalogTitle').textContent = data.title || title;
    setCatalogCover(data.cover_url || '', false);
    const tracks = data.tracks || [];
    const sub = $('#catalogSubtitle');
    sub.replaceChildren();
    if (data.artist) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'catalog-artist-link';
      link.textContent = data.artist;
      link.onclick = () => openArtistDetail(data.artist);
      sub.append(link);
    }
    const metaParts = [data.release_date, tracks.length ? `共 ${tracks.length} 首` : '暂无曲目'].filter(Boolean);
    if (metaParts.length) sub.append(document.createTextNode((data.artist ? ' · ' : '') + metaParts.join(' · ')));

    renderCatalogTrackList(tracks);
    $('#catalogPlayAll').hidden = $('#catalogQueueAll').hidden = !tracks.length;
    $('#catalogPlayAll').onclick = () => startQueue(tracks, 0);
    $('#catalogQueueAll').onclick = () => {
      if (!playbackQueue) {
        playbackQueue = createPlaybackQueue(null, [], -1);
        resetShuffle();
      }
      const added = appendMissingQueueTracks(tracks);
      toast(added ? `已加入队列 ${added} 首专辑曲目` : '这些曲目已在队列中');
    };
  } catch (error) {
    if (seq !== catalogRequestSeq) return;
    $('#catalogSubtitle').textContent = error.message || '加载失败，请稍后重试';
  }
}

function initCatalog() {
  const back = $('#catalogBack');
  if (back) back.onclick = goBackFromCatalog;
  const npArtist = $('#npArtist');
  if (npArtist) {
    npArtist.classList.add('clickable-meta');
    npArtist.title = '查看歌手主页';
    npArtist.addEventListener('click', event => {
      if (document.body.classList.contains('mini-mode') || !currentTrack?.singers) return;
      event.stopPropagation();
      openArtistDetail(currentTrack.singers);
    });
  }
  document.addEventListener('click', event => {
    const artistEl = event.target.closest('.row .r-title .artist');
    if (artistEl) {
      const text = artistEl.textContent.trim();
      if (text) {
        event.stopPropagation();
        openArtistDetail(text);
      }
      return;
    }
    const albumEl = event.target.closest('.row .r-album');
    if (albumEl) {
      const album = albumEl.textContent.trim();
      if (album && album !== '—') {
        event.stopPropagation();
        const artist = albumEl.closest('.row')?.querySelector('.r-title .artist')?.textContent?.trim() || '';
        openAlbumDetail(album, artist);
      }
    }
  });
}

initCatalog();
