from base64 import b64encode
from hashlib import md5, sha256
from html import unescape
import json
import re
from time import time
from urllib.parse import parse_qs, urlsplit

import requests


NETEASE = 'https://music.163.com'
KUGOU_MOBILE = 'https://m.kugou.com'
KUGOU_WEB = 'https://www.kugou.com'
QQ_MUSIC = 'https://y.qq.com'
QISHUI_PLAYLIST = 'https://music.douyin.com/qishui/share/playlist'
MIGU_API = 'https://app.c.nf.migu.cn/MIGUM2.0/v1.0'
MAX_PLAYLIST_PAGES = 100
BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0.0.0 Safari/537.36'
MOBILE_BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1'
TIMEOUT = (5, 10)


class PlaylistImportError(ValueError):
    pass


def numeric_param(query, keys, limit=20):
    params = parse_qs(query, keep_blank_values=True)
    for key in keys:
        if key in params:
            values = params[key]
            if len(values) == 1 and re.fullmatch(r'[0-9]{1,%d}' % limit, values[0]):
                return values[0]
            return None


def public_playlist_link(url):
    if url.hostname == 'qishui.douyin.com':
        code = re.fullmatch(r'/s/([A-Za-z0-9_-]{1,64})/?', url.path)
        if code:
            return 'qishui-share', code[1]
    elif url.hostname == 'music.douyin.com' and url.path == '/qishui/share/playlist':
        playlist_id = numeric_param(url.query, ('playlist_id',), 24)
        if playlist_id:
            return 'qishui', playlist_id
    elif url.hostname in ('kuwo.cn', 'www.kuwo.cn', 'm.kuwo.cn', 'h5app.kuwo.cn'):
        path = re.fullmatch(r'/(?:newh5app/playlist_detail|playlist_detail|h5app/playlist)/([0-9]{1,20})/?', url.path)
        if path:
            return 'kuwo', path[1]
        for query in (url.query, url.fragment.split('?', 1)[-1]):
            playlist_id = numeric_param(query, ('pid',))
            if playlist_id:
                return 'kuwo', playlist_id
    elif url.hostname in ('music.migu.cn', 'm.music.migu.cn', 'c.musicapp.migu.cn'):
        if url.hostname == 'c.musicapp.migu.cn' and url.path.startswith('/l/'):
            code = re.fullmatch(r'/l/([A-Za-z0-9_-]{1,64})/?', url.path)
            return ('migu-share', code[1]) if code else None
        path = re.fullmatch(r'/(?:v3/music/)?playlist/([0-9]{1,20})/?', url.path)
        playlist_id = path[1] if path else numeric_param(url.query, ('playListId', 'musicListId', 'id'))
        if playlist_id:
            return 'migu', playlist_id


def identify_playlist(text):
    for match in re.finditer(r'https?://[^\s<>「」【】，。]+', text.replace(r'\&', '&'), re.I):
        try:
            url = urlsplit(match[0].rstrip(')）]'))
            if url.username is not None or url.password is not None or url.port not in (None, 80, 443):
                continue
        except ValueError:
            continue
        if url.hostname in ('y.qq.com', 'i.y.qq.com', 'i2.y.qq.com'):
            page = urlsplit(url.fragment) if url.fragment.startswith('/') else url
            path = re.fullmatch(r'/(?:n/(?:ryqq(?:_v2)?|yqq)/|a/)?(?:playlist|playsquare)/(\d{1,20})(?:\.html)?/?',
                                page.path, re.ASCII)
            if path:
                return 'qq', str(int(path[1]))
            if page.path == '/n2/m/share/details/taoge.html':
                playlist_id = parse_qs(page.query).get('id', [''])[0]
                if re.fullmatch(r'[0-9]{1,20}', playlist_id):
                    return 'qq', str(int(playlist_id))
        if url.hostname in ('c.y.qq.com', 'c6.y.qq.com') and url.path == '/base/fcgi-bin/u':
            share_code = parse_qs(url.query).get('__', [''])[0]
            if re.fullmatch(r'[A-Za-z0-9_-]{1,80}', share_code):
                return 'qq-share', (url.hostname, share_code)
        if url.hostname in ('music.163.com', 'y.music.163.com', 'm.music.163.com'):
            page = urlsplit(url.fragment) if url.fragment.startswith('/') else url
            path = re.fullmatch(r'/(?:m/)?playlist(?:/(\d+))?/?', page.path)
            if path:
                playlist_id = path[1] or parse_qs(page.query).get('id', [''])[0]
                if re.fullmatch(r'\d{1,20}', playlist_id, re.ASCII):
                    return 'netease', playlist_id
        if url.hostname in ('kugou.com', 'm.kugou.com', 'www.kugou.com'):
            path = re.fullmatch(r'/songlist/(gcid_[a-z0-9]{1,40})/?', url.path)
            if path:
                return 'kugou', path[1]
            path = re.fullmatch(r'/yy/special/single/(\d{1,20})\.html?', url.path, re.ASCII)
            if path:
                return 'kugou', path[1]
        link = public_playlist_link(url)
        if link:
            return link
    raise PlaylistImportError('请输入网易云、QQ、酷狗、汽水、酷我或咪咕音乐的公开歌单链接。')


def resolve_playlist_share(session, platform, code):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', code):
        raise PlaylistImportError('歌单短链无效。')
    share_url = {'qishui': f'https://qishui.douyin.com/s/{code}/',
                 'migu': f'https://c.musicapp.migu.cn/l/{code}'}[platform]
    response = session.get(share_url, headers={'User-Agent': MOBILE_BROWSER},
                           timeout=TIMEOUT, allow_redirects=False)
    response.raise_for_status()
    location = response.headers.get('Location', '')
    # Validate the entire redirect. Only the numeric ID is used for subsequent requests.
    if response.is_redirect and not re.search(r'[\s\\]', location):
        try:
            target = urlsplit(location)
            if target.scheme == 'https' and target.username is None and target.port in (None, 443):
                link = public_playlist_link(target)
                if link and link[0] == platform:
                    return link[1]
        except ValueError:
            pass
    raise PlaylistImportError('无法解析分享链接，请确认分享的是公开歌单。')


def read(session, url, method='GET', **options):
    response = session.request(method, url, timeout=TIMEOUT, allow_redirects=False, **options)
    response.raise_for_status()
    if response.is_redirect:
        raise PlaylistImportError('平台未返回歌单信息，请确认链接能公开访问。')
    return response


def embedded_json(html, assignment, provider='酷狗'):
    match = re.search(assignment + r'\s*=\s*(?=[\[{])', html)
    if not match:
        raise PlaylistImportError(f'{provider}未返回歌单信息，请确认歌单能公开访问。')
    return json.JSONDecoder().raw_decode(html, match.end())[0]


def track_info(provider, track_id, title, artists, album, milliseconds):
    seconds = milliseconds // 1000 if isinstance(milliseconds, (int, float)) and milliseconds > 0 else 0
    duration = f'{int(seconds // 3600):02d}:{int(seconds // 60 % 60):02d}:{int(seconds % 60):02d}' if seconds else ''
    track = {
        'song_name': title.strip(), 'singers': ', '.join(artists) or '未知艺人', 'album': album or '',
        'duration': duration, 'source_id': f'{provider}MusicClient',
        'source_label': {'Netease': '网易云音乐', 'Kugou': '酷狗音乐', 'QQ': 'QQ音乐',
                         'Soda': '汽水音乐', 'Kuwo': '酷我音乐', 'Migu': '咪咕音乐'}[provider],
        'track_id': sha256(str(track_id).encode()).hexdigest() if track_id else '',
    }
    if provider == 'Netease' and re.fullmatch(r'[0-9]+', str(track_id)):
        track['netease_id'] = str(int(track_id))
    return track


def netease_playlist_tracks(playlist_id):
    if not re.fullmatch(r'[0-9]{1,20}', str(playlist_id)):
        raise PlaylistImportError('网易云歌单 ID 无效。')
    with requests.Session() as session:
        tracks = netease_playlist(session, str(playlist_id))[-1]
    return [{key: track[key] for key in ('song_name', 'singers', 'netease_id', 'track_id')}
            for track in tracks if 'netease_id' in track]


def netease_playlist(session, playlist_id):
    headers = {'User-Agent': BROWSER, 'Referer': f'{NETEASE}/'}
    result = read(session, f'{NETEASE}/api/v6/playlist/detail', params={'id': playlist_id}, headers=headers).json()
    playlist = result.get('playlist')
    if result.get('code') != 200 or not playlist or not playlist.get('name'):
        raise PlaylistImportError('网易云未返回歌单信息，请确认歌单能公开访问。')
    known = {row['id']: row for row in playlist.get('tracks', [])}
    ordered = [row['id'] for row in playlist.get('trackIds', [])] or list(known)
    remaining = list(dict.fromkeys(song_id for song_id in ordered if song_id not in known))
    for start in range(0, len(remaining), 200):
        batch = [{'id': song_id} for song_id in remaining[start:start + 200]]
        result = read(session, f'{NETEASE}/api/v3/song/detail', 'POST', data={'c': json.dumps(batch)}, headers=headers).json()
        if result.get('code') not in (None, 200) or 'songs' not in result:
            raise PlaylistImportError('读取网易云曲目失败，请重试。')
        known.update((row['id'], row) for row in result['songs'])
    tracks = []
    for song_id in ordered:
        row = known.get(song_id)
        if row and row.get('name'):
            tracks.append(track_info('Netease', song_id, row['name'], artist_names(row.get('ar')),
                                     (row.get('al') or {}).get('name'), row.get('dt')))
    return playlist_id, playlist['name'], playlist.get('coverImgUrl'), playlist.get('trackCount', len(ordered)), tracks


def artist_names(artists):
    return [item['name'].strip() for item in artists or []
            if isinstance(item, dict) and isinstance(item.get('name'), str) and item['name'].strip()]


def resolve_qq_share(session, host, code):
    response = session.get(f'https://{host}/base/fcgi-bin/u', params={'__': code},
                           headers={'User-Agent': MOBILE_BROWSER}, timeout=TIMEOUT, allow_redirects=False)
    response.raise_for_status()
    if response.is_redirect:
        try:
            platform, identifier = identify_playlist(response.headers.get('Location', ''))
        except PlaylistImportError:
            pass
        else:
            if platform == 'qq':
                return identifier
    raise PlaylistImportError('无法解析 QQ 音乐分享链接，请确认分享的是公开歌单。')


def qq_playlist(session, playlist_id):
    headers = {'User-Agent': BROWSER, 'Referer': f'{QQ_MUSIC}/'}
    begin = 0
    playlist = None
    total = 0
    tracks = []
    seen = set()
    while True:
        params = {'comm': {'ct': 24, 'cv': 0}, 'playlist': {
            'module': 'music.srfDissInfo.aiDissInfo', 'method': 'uniform_get_Dissinfo',
            'param': {'disstid': int(playlist_id), 'song_begin': begin, 'song_num': 30},
        }}
        result = read(session, 'https://u.y.qq.com/cgi-bin/musicu.fcg', headers=headers,
                      params={'format': 'json', 'data': json.dumps(params, separators=(',', ':'))}).json()
        service = result.get('playlist') or {}
        data = service.get('data') or {}
        if result.get('code') != 0 or service.get('code') != 0 or data.get('code') not in (None, 0):
            raise PlaylistImportError('QQ 音乐未返回歌单信息，请确认歌单能公开访问。')
        if playlist is None:
            playlist = data.get('dirinfo') or {}
            if not playlist.get('title'):
                raise PlaylistImportError('QQ 音乐未返回可导入的歌单信息。')
        total = max(total, int(data.get('total_song_num') or playlist.get('songnum') or 0))
        rows = data.get('songlist') or []
        if not rows:
            break
        signature = tuple(row.get('mid') or row.get('id') for row in rows)
        if signature in seen:
            raise PlaylistImportError('QQ 音乐返回了重复的歌单分页，请稍后重试。')
        seen.add(signature)
        for row in rows:
            title = row.get('title') or row.get('name') or ''
            interval = row.get('interval')
            if title.strip():
                tracks.append(track_info('QQ', row.get('mid'), title, artist_names(row.get('singer')),
                                         (row.get('album') or {}).get('name'),
                                         interval * 1000 if isinstance(interval, (int, float)) else None))
        begin += len(rows)
        if data.get('hasmore') == 0 or ('hasmore' not in data and begin >= total):
            break
    return playlist_id, playlist['title'], playlist.get('picurl'), total, tracks


def kugou_page(session, special_id, page):
    # This is the public playlist metadata request used by musicdl's Kugou client.
    params = {'specialid': special_id, 'need_sort': 1, 'module': 'CloudMusic', 'clientver': 11239,
              'pagesize': 300, 'specalidpgc': special_id, 'userid': 0, 'page': page, 'type': 0,
              'area_code': 1, 'appid': 1005}
    salt = 'OIlwieks28dk2k092lksi2UIkp'
    query = ''.join(f'{key}={params[key]}' for key in sorted(params))
    params['signature'] = md5(f'{salt}{query}{salt}'.encode()).hexdigest()
    headers = {'User-Agent': 'Android9-AndroidPhone-11239-18-0-playlist-wifi', 'x-router': 'pubsongscdn.kugou.com',
               'mid': '239526275778893399526700786998289824956', 'dfid': '-', 'clienttime': str(int(time()))}
    result = read(session, 'https://gatewayretry.kugou.com/v2/get_other_list_file', params=params, headers=headers).json()
    data = result.get('data')
    if result.get('status') != 1 or not data or int(data['page']) != page:
        raise PlaylistImportError(f'酷狗未返回第 {page} 页曲目，请重试。')
    return data


def kugou_playlist(session, playlist_id):
    if playlist_id.startswith('gcid_'):
        headers = {'User-Agent': MOBILE_BROWSER, 'Referer': f'{KUGOU_MOBILE}/'}
        response = read(session, f'{KUGOU_MOBILE}/songlist/{playlist_id}/', headers=headers)
        info = embedded_json(response.content.decode('utf-8'), r'window\.\$output')['info']['listinfo']
        special_id = str(info['specialid'])
        expected = int(info['count'])
        cover = info.get('pic')
    else:
        headers = {'User-Agent': BROWSER, 'Referer': f'{KUGOU_WEB}/'}
        response = read(session, f'{KUGOU_WEB}/yy/special/single/{playlist_id}.html', headers=headers)
        info = embedded_json(response.content.decode('utf-8'), r'var\s+specialInfo')
        special_id = playlist_id
        expected = 0
        cover = info.get('image')
    if not re.fullmatch(r'[0-9]{1,20}', special_id) or not info.get('name'):
        raise PlaylistImportError('酷狗未返回可导入的歌单信息。')

    first = kugou_page(session, special_id, 1)
    total = int(first['count'])
    page_size = int(first['pagesize'])
    rows = list(first.get('info') or [])
    for page in range(2, (total + page_size - 1) // page_size + 1):
        rows.extend(kugou_page(session, special_id, page).get('info') or [])
    tracks = []
    for row in rows:
        lead, separator, tail = (row.get('name') or '').partition(' - ')
        title = row.get('songname') or (tail if separator else lead)
        artists = artist_names(row.get('singerinfo')) or ([lead] if separator else [])
        if title.strip():
            tracks.append(track_info('Kugou', row.get('hash'), title, artists,
                                     (row.get('albuminfo') or {}).get('name'), row.get('timelen')))
    return special_id, info['name'], cover, max(total, expected), tracks


def qishui_playlist(session, playlist_id):
    response = read(session, QISHUI_PLAYLIST, params={'playlist_id': playlist_id},
                    headers={'User-Agent': MOBILE_BROWSER})
    router = embedded_json(response.content.decode('utf-8'), r'\b_ROUTER_DATA', '汽水音乐')
    page = (router.get('loaderData') or {}).get('playlist_page') or {}
    info = page.get('playlistInfo') or {}
    if not info.get('title'):
        raise PlaylistImportError('汽水音乐未返回可导入的歌单信息。')
    image = info.get('url_cover') or {}
    urls, uri = image.get('urls'), image.get('uri')
    cover = None
    if urls and uri:
        cover = urls[0].rstrip('/') + '/' + uri.lstrip('/') + '~c5_480x480.jpeg'
    rows = page.get('medias') or info.get('medias') or []
    tracks = []
    for media in rows:
        row = (media.get('entity') or {}).get('track') or {}
        if (row.get('name') or '').strip():
            tracks.append(track_info('Soda', row.get('id'), row['name'], artist_names(row.get('artists')),
                                     (row.get('album') or {}).get('name'), int(row.get('duration') or 0)))
    return playlist_id, info['title'], cover, int(info.get('count_tracks') or len(rows)), tracks


def playlist_pages(provider, fetch, page_size):
    seen = set()
    received = total = 0
    for index in range(MAX_PLAYLIST_PAGES):
        data, rows, count = fetch(index, page_size)
        total = max(total, int(count or 0))
        signature = tuple(row.get('id') or row.get('rid') or row.get('copyrightId') or row.get('songId')
                          or row.get('name') or row.get('songName') for row in rows)
        if signature in seen:
            raise PlaylistImportError(f'{provider}返回了重复的歌单分页，请稍后重试。')
        seen.add(signature)
        received += len(rows)
        yield data, rows, max(total, received)
        if not rows or (received >= total if total else len(rows) < page_size):
            return
    raise PlaylistImportError(f'{provider}歌单分页过多，已停止导入。')


def kuwo_playlist(session, playlist_id):
    def fetch(index, size):
        params = {'op': 'getlistinfo', 'pid': playlist_id, 'pn': index, 'rn': size, 'encode': 'utf8',
                  'keyset': 'pl2012', 'identity': 'kuwo', 'pcmp4': 1, 'vipver': 'MUSIC_9.0.5.0_W1'}
        data = read(session, 'https://nplserver.kuwo.cn/pl.svc', params=params,
                    headers={'User-Agent': BROWSER, 'Referer': 'https://www.kuwo.cn/'}).json()
        return data, data.get('musiclist') or [], data.get('total') or data.get('musicnum')

    tracks = []
    title = None
    for data, rows, total in playlist_pages('酷我音乐', fetch, 200):
        if title is None:
            title = unescape(data.get('title') or data.get('name') or '')
            if not title:
                raise PlaylistImportError('酷我音乐未返回可导入的歌单信息。')
            cover = data.get('pic') or data.get('img') or data.get('picurl')
        for row in rows:
            name = unescape(row.get('name') or row.get('title') or '')
            artists = unescape(row.get('artist') or '').split('&')
            if name.strip():
                tracks.append(track_info('Kuwo', row.get('id') or row.get('rid'), name,
                                         [part.strip() for part in artists if part.strip()],
                                         unescape(row.get('album') or ''), float(row.get('duration') or 0) * 1000))
    return playlist_id, title, cover, total, tracks


def migu_duration(value):
    match = re.fullmatch(r'(?:([0-9]+):)?([0-9]{1,2}):([0-5][0-9])', str(value).strip())
    if not match:
        return 0
    hours, minutes, seconds = map(int, match.groups('0'))
    return (hours * 3600 + minutes * 60 + seconds) * 1000


def migu_playlist(session, playlist_id):
    headers = {'User-Agent': MOBILE_BROWSER, 'Referer': 'https://music.migu.cn/'}
    result = read(session, f'{MIGU_API}/content/resourceinfo.do', headers=headers,
                  params={'resourceId': playlist_id, 'resourceType': 2021}).json()
    data = result.get('data') or result
    info = data.get('resource') or data
    if isinstance(info, list):
        info = info[0]
    if not info.get('title'):
        raise PlaylistImportError('咪咕音乐未返回可导入的歌单信息。')
    image = info.get('imgItem') or {}
    if isinstance(image, list):
        image = image[0]
    cover = image.get('img') or image.get('originalImgUrl') or info.get('originalImgUrl')

    def fetch(index, size):
        params = {'musicListId': playlist_id, 'pageNo': index + 1, 'pageSize': size}
        result = read(session, f'{MIGU_API}/user/queryMusicListSongs.do', params=params, headers=headers).json()
        data = result.get('data') or result
        rows = data.get('list') or data.get('songList') or data.get('musicList') or []
        count = data.get('totalCount') or data.get('total') or info.get('songCount') or info.get('musicNum')
        return data, rows, count

    tracks = []
    for _, rows, total in playlist_pages('咪咕音乐', fetch, 50):
        for row in rows:
            if not (row.get('songName') or '').strip():
                continue
            singers = re.split(r'[/,]', row.get('singer') or '')
            artists = [part.strip() for part in singers if part.strip()] or artist_names(row.get('artists'))
            album = row.get('album') or row.get('albumName')
            tracks.append(track_info('Migu', row.get('copyrightId') or row.get('songId'), row['songName'],
                                     artists, album.get('name') if isinstance(album, dict) else album,
                                     migu_duration(row.get('length'))))
    return playlist_id, info['title'], cover, total, tracks


def read_cover(session, url):
    if not url:
        return None
    try:
        url = urlsplit(url.replace('{size}', '480'))
        host = url.hostname or ''
        if not (host.endswith(('.music.126.net', '.douyinpic.com', '.kwcdn.kuwo.cn', '.kuwo.cn', '.migu.cn'))
                or host in ('imge.kugou.com', 'imgessl.kugou.com', 'y.gtimg.cn', 'qpic.y.qq.com')):
            return None
        with read(session, url._replace(scheme='https', netloc=host).geturl(), stream=True) as response:
            if not response.headers.get('Content-Type', '').lower().startswith('image/'):
                return None
            data = bytearray()
            for chunk in response.iter_content(chunk_size=32768):
                data.extend(chunk)
                if len(data) > 2 * 1024 * 1024:
                    return None
            if data.startswith(b'\x89PNG\r\n\x1a\n'):
                mime = 'image/png'
            elif data.startswith(b'\xff\xd8\xff'):
                mime = 'image/jpeg'
            elif data.startswith((b'GIF87a', b'GIF89a')):
                mime = 'image/gif'
            elif data.startswith(b'RIFF') and data[8:12] == b'WEBP':
                mime = 'image/webp'
            else:
                return None
            return {'type': mime, 'data': b64encode(data).decode('ascii')}
    except (ValueError, requests.RequestException):
        return None


def import_playlist(text):
    platform, identifier = identify_playlist(text)
    with requests.Session() as session:
        if platform == 'qq-share':
            identifier = resolve_qq_share(session, *identifier)
            platform = 'qq'
        elif platform in ('qishui-share', 'migu-share'):
            platform = platform.split('-')[0]
            identifier = resolve_playlist_share(session, platform, identifier)
        loaders = {'netease': netease_playlist, 'kugou': kugou_playlist, 'qq': qq_playlist,
                   'qishui': qishui_playlist, 'kuwo': kuwo_playlist, 'migu': migu_playlist}
        identifier, title, cover, expected, tracks = loaders[platform](session, identifier)
        if expected > 0 and not tracks:
            raise PlaylistImportError('平台没有返回可导入的曲目，请稍后再试。')
        return {'id': f'import-{platform}-{identifier}', 'title': title, 'tracks': tracks,
                'missing': max(0, expected - len(tracks)), 'cover': read_cover(session, cover)}
