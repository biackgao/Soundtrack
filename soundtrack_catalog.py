"""Public read-only artist and album catalog aggregation (QQ + Deezer)."""
from concurrent.futures import ThreadPoolExecutor
import re
import unicodedata
import requests

from soundtrack_charts import HEADERS, QQ_HEADERS, QQ_URL, chart_track, cover_url, qq_cover

DEEZER_BASE = 'https://api.deezer.com'
DEEZER_COVER_HOSTS = {'cdn-images.dzcdn.net', 'e-cdns-images.dzcdn.net', 'api.deezer.com'}
CATALOG_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix='catalog')


def _norm(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', str(text or '')).casefold())


def _split_primary_artist(value):
    return re.split(r'[,，、/&;；]|\s+(?:feat\.?|featuring|with)\s+', str(value or ''), maxsplit=1, flags=re.I)[0].strip()


def _qq_mobile_search(query, limit=25):
    from musicdl.modules.sources.qq import QQMusicClient
    req = QQMusicClient(disable_print=True)._constructsearchurls(query)[0]
    req.pop('page_no', None)
    resp = requests.post(req['url'], data=req['data'], headers=QQ_HEADERS, timeout=(3, 6), allow_redirects=False)
    resp.raise_for_status()
    payload = resp.json()
    block = payload.get('music.search.SearchCgiService.DoSearchForQQMusicMobile') or {}
    body = (block.get('data') or {}).get('body') or {}
    return (body.get('item_song') or (body.get('song') or {}).get('list') or [])[:limit]


def _qq_artist_data(artist_name):
    tracks = []
    albums = {}
    artist_cover = ''
    target_key = _norm(artist_name)
    try:
        items = _qq_mobile_search(artist_name, limit=25)
    except Exception:
        return dict(cover_url='', tracks=[], albums=[])
    rank = 1
    for song in items:
        singers = song.get('singer') or []
        singer_names = [s.get('name', '').strip() for s in singers if s.get('name')]
        if not singer_names:
            continue
        if target_key and not any(target_key in _norm(n) or _norm(n) in target_key for n in singer_names):
            continue
        if not artist_cover:
            for s in singers:
                smid = s.get('mid') or ''
                if smid and _norm(s.get('name', '')) == target_key:
                    artist_cover = f'https://y.gtimg.cn/music/photo_new/T001R300x300M000{smid}.jpg'
                    break
        album = song.get('album') or {}
        alb_name = (album.get('title') or album.get('name') or '').strip()
        alb_mid = (album.get('mid') or album.get('pmid') or '').strip()
        img = qq_cover({'mid': alb_mid, 'pmid': album.get('pmid')})
        try:
            tr = chart_track(
                rank, song.get('title') or song.get('name') or '', ', '.join(singer_names),
                mid=song.get('mid') or '', album=alb_name, seconds=song.get('interval') or 0,
                qq=True, image=img, qq_song_id=song.get('id') or ''
            )
            tracks.append(tr)
            rank += 1
        except ValueError:
            continue
        if alb_name and alb_mid and alb_mid not in albums:
            albums[alb_mid] = {
                'id': alb_mid,
                'provider': 'qq',
                'title': alb_name,
                'artist': singer_names[0],
                'cover_url': img,
                'release_date': str(song.get('time_public') or '')[:10],
            }
    return dict(cover_url=artist_cover, tracks=tracks[:20], albums=list(albums.values())[:10])


def _deezer_artist_data(artist_name):
    try:
        r = requests.get(f'{DEEZER_BASE}/search/artist', params={'q': artist_name, 'limit': 3},
                         headers=HEADERS, timeout=(3, 5), allow_redirects=False)
        r.raise_for_status()
        candidates = r.json().get('data') or []
        if not candidates:
            return dict(cover_url='', tracks=[], albums=[])
        target_key = _norm(artist_name)
        chosen = next((a for a in candidates if _norm(a.get('name')) == target_key), candidates[0])
        aid = int(chosen['id'])
        avatar = cover_url(chosen.get('picture_medium') or chosen.get('picture_big') or '', DEEZER_COVER_HOSTS)
        top_r = requests.get(f'{DEEZER_BASE}/artist/{aid}/top', params={'limit': 15},
                             headers=HEADERS, timeout=(3, 5), allow_redirects=False)
        alb_r = requests.get(f'{DEEZER_BASE}/artist/{aid}/albums', params={'limit': 12},
                             headers=HEADERS, timeout=(3, 5), allow_redirects=False)
        tracks = []
        if top_r.status_code == 200:
            for idx, item in enumerate(top_r.json().get('data') or [], 1):
                alb = item.get('album') or {}
                try:
                    tracks.append(chart_track(
                        idx, item.get('title') or '', (item.get('artist') or {}).get('name') or artist_name,
                        album=alb.get('title') or '', seconds=item.get('duration') or 0,
                        image=cover_url(alb.get('cover_medium') or '', DEEZER_COVER_HOSTS)
                    ))
                except ValueError:
                    continue
        albums = []
        if alb_r.status_code == 200:
            for item in alb_r.json().get('data') or []:
                title = (item.get('title') or '').strip()
                if not title:
                    continue
                albums.append({
                    'id': str(item.get('id') or ''),
                    'provider': 'deezer',
                    'title': title,
                    'artist': chosen.get('name') or artist_name,
                    'cover_url': cover_url(item.get('cover_medium') or '', DEEZER_COVER_HOSTS),
                    'release_date': str(item.get('release_date') or '')[:10],
                })
        return dict(cover_url=avatar, tracks=tracks, albums=albums)
    except Exception:
        return dict(cover_url='', tracks=[], albums=[])


def fetch_artist_detail(name):
    artist = _split_primary_artist(name)
    if not artist:
        return None
    f_qq = CATALOG_POOL.submit(_qq_artist_data, artist)
    f_dz = CATALOG_POOL.submit(_deezer_artist_data, artist)
    qq_data = f_qq.result()
    dz_data = f_dz.result()

    has_han = bool(re.search(r'[\u3400-\u9fff]', artist))
    ordered = (qq_data, dz_data) if has_han else (dz_data, qq_data)
    cover = ordered[0]['cover_url'] or ordered[1]['cover_url']

    seen_tracks = set()
    hot_tracks = []
    for block in ordered:
        for tr in block['tracks']:
            key = (_norm(tr['song_name']), _norm(_split_primary_artist(tr['singers'])))
            if not key[0] or key in seen_tracks:
                continue
            seen_tracks.add(key)
            hot_tracks.append(dict(tr, rank=len(hot_tracks) + 1))
            if len(hot_tracks) >= 25:
                break
        if len(hot_tracks) >= 25:
            break

    seen_albums = set()
    albums = []
    for block in ordered:
        for alb in block['albums']:
            akey = _norm(alb['title'])
            if not akey or akey in seen_albums:
                continue
            seen_albums.add(akey)
            albums.append(alb)
            if len(albums) >= 12:
                break
        if len(albums) >= 12:
            break

    return {
        'artist': artist,
        'cover_url': cover,
        'hot_tracks': hot_tracks,
        'albums': albums,
    }


def _qq_album_tracks(album_mid):
    query = {
        'comm': {'ct': 24, 'cv': 0},
        'albumSonglist': {
            'module': 'music.musichallAlbum.AlbumSongList',
            'method': 'GetAlbumSongList',
            'param': {'albumMid': album_mid, 'begin': 0, 'num': 60, 'order': 2},
        },
    }
    resp = requests.post(QQ_URL, json=query, headers=QQ_HEADERS, timeout=(3, 6), allow_redirects=False)
    resp.raise_for_status()
    data = (resp.json().get('albumSonglist') or {}).get('data') or {}
    song_list = data.get('songList') or []
    tracks = []
    title = ''
    artist = ''
    cover = qq_cover({'mid': album_mid})
    release_date = ''
    for idx, entry in enumerate(song_list, 1):
        info = entry.get('songInfo') or entry
        singers = [s.get('name', '').strip() for s in info.get('singer') or [] if s.get('name')]
        alb = info.get('album') or {}
        if not title:
            title = (alb.get('title') or alb.get('name') or '').strip()
        if not artist and singers:
            artist = singers[0]
        if not release_date and info.get('time_public'):
            release_date = str(info.get('time_public'))[:10]
        try:
            tracks.append(chart_track(
                idx, info.get('title') or info.get('name') or '', ', '.join(singers) or artist or '未知艺人',
                mid=info.get('mid') or '', album=title, seconds=info.get('interval') or 0,
                qq=True, image=cover, qq_song_id=info.get('id') or ''
            ))
        except ValueError:
            continue
    return dict(title=title, artist=artist, cover_url=cover, release_date=release_date, tracks=tracks)


def _deezer_album_tracks(album_id):
    resp = requests.get(f'{DEEZER_BASE}/album/{int(album_id)}', headers=HEADERS, timeout=(3, 6), allow_redirects=False)
    resp.raise_for_status()
    data = resp.json()
    if data.get('error'):
        return None
    title = (data.get('title') or '').strip()
    artist = ((data.get('artist') or {}).get('name') or '').strip()
    cover = cover_url(data.get('cover_medium') or data.get('cover_big') or '', DEEZER_COVER_HOSTS)
    release_date = str(data.get('release_date') or '')[:10]
    tracks = []
    for idx, item in enumerate(((data.get('tracks') or {}).get('data') or [])[:60], 1):
        try:
            tracks.append(chart_track(
                idx, item.get('title') or '', (item.get('artist') or {}).get('name') or artist or '未知艺人',
                album=title, seconds=item.get('duration') or 0, image=cover
            ))
        except ValueError:
            continue
    return dict(title=title, artist=artist, cover_url=cover, release_date=release_date, tracks=tracks)


def fetch_album_detail(name='', artist='', album_id='', provider=''):
    if provider == 'qq' and re.fullmatch(r'[0-9A-Za-z]{10,24}', str(album_id or '')):
        try:
            res = _qq_album_tracks(album_id)
            if res and res['tracks']:
                if not res['title']:
                    res['title'] = name
                if not res['artist']:
                    res['artist'] = artist
                return res
        except Exception:
            pass
    if provider == 'deezer' and re.fullmatch(r'[0-9]{1,15}', str(album_id or '')):
        try:
            res = _deezer_album_tracks(album_id)
            if res and res['tracks']:
                return res
        except Exception:
            pass

    # Fallback by album name (+ artist)
    q = f'{name} {_split_primary_artist(artist)}'.strip()
    if not q:
        return None
    try:
        items = _qq_mobile_search(q, limit=25)
        alb_key = _norm(name)
        for song in items:
            alb = song.get('album') or {}
            amid = alb.get('mid') or ''
            aname = alb.get('title') or alb.get('name') or ''
            if amid and (not alb_key or alb_key in _norm(aname) or _norm(aname) in alb_key):
                res = _qq_album_tracks(amid)
                if res and res['tracks']:
                    return res
                break
    except Exception:
        pass
    try:
        r = requests.get(f'{DEEZER_BASE}/search/album', params={'q': q, 'limit': 3},
                         headers=HEADERS, timeout=(3, 5), allow_redirects=False)
        if r.status_code == 200:
            rows = r.json().get('data') or []
            if rows and rows[0].get('id'):
                res = _deezer_album_tracks(rows[0]['id'])
                if res and res['tracks']:
                    return res
    except Exception:
        pass
    return dict(title=name, artist=artist, cover_url='', release_date='', tracks=[])
