import hashlib
import ipaddress
import json
import re
import unicodedata
import webbrowser
from datetime import datetime, timezone
from time import monotonic
from functools import lru_cache
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit

from bs4 import BeautifulSoup
from flask import abort, after_this_request, jsonify, request
from threading import BoundedSemaphore
import requests

from soundtrack_local_library import local_request


QQ_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
UNI_URL = 'https://yobang.tencentmusic.com/unichartsapi/yobang/daily/chart'
BILLBOARD_URL = 'https://www.billboard.com/charts/billboard-global-200/'
CATALOG_URL = 'https://api.deezer.com/search'
HEADERS = {'User-Agent': 'Mozilla/5.0'}
QQ_HEADERS = {**HEADERS, 'Referer': 'https://y.qq.com/'}
TIMEOUT = (4, 12)
METADATA_TIMEOUT = (2, 4)


def track_duration(seconds):
    seconds = int(seconds or 0)
    return f'{seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d}' if seconds > 0 else ''


def cover_url(url, hosts):
    if isinstance(url, str):
        try:
            parsed = urlsplit(url)
        except ValueError:
            return ''
        if parsed.scheme == 'https' and parsed.netloc in hosts:
            return url
    return ''


def qq_cover(album):
    mid = album.get('pmid') or album.get('mid')
    if isinstance(mid, str) and re.fullmatch(r'[0-9A-Za-z]{14}(?:_\d+)?', mid) and not mid.startswith('00000000000000'):
        return f'https://y.gtimg.cn/music/photo_new/T002R150x150M000{mid}.jpg'
    return ''


def chart_track(rank, title, artist, *, mid='', album='', seconds=0, qq=False, image='', qq_song_id=''):
    rank = int(rank)
    title = title.strip()
    artist = artist.strip()
    if rank < 1 or not title or not artist:
        raise ValueError('Invalid chart entry')
    return {
        'rank': rank, 'song_name': title, 'singers': artist, 'album': album or '',
        'duration': track_duration(seconds), 'cover_url': image, 'qq_song_id': str(qq_song_id or ''),
        'source_id': 'QQMusicClient' if qq else '',
        'track_id': hashlib.sha256(mid.encode()).hexdigest() if mid else '',
    }


def western_params(count):
    query = {'comm': {'ct': 24, 'cv': 0}, 'top': {
        'module': 'musicToplist.ToplistInfoServer', 'method': 'GetDetail',
        'param': {'topId': 3, 'offset': 0, 'num': count},
    }}
    return {'format': 'json', 'data': json.dumps(query, separators=(',', ':'))}


def western_chart(*, timeout=TIMEOUT, allow_redirects=True):
    response = requests.get(QQ_URL, params=western_params(100),
                            headers=QQ_HEADERS, timeout=timeout, allow_redirects=allow_redirects)
    response.raise_for_status()
    data = response.json()['top']['data']
    chart = data['data']
    songs = data['songInfoList']
    if chart['topId'] != 3 or len(songs) != int(chart['totalNum']):
        raise ValueError('Incomplete QQ chart')
    ranks = {str(entry['songId']): entry['rank'] for entry in chart.get('song', [])
             if entry.get('songId') and entry.get('rank')}
    return 'QQ 音乐欧美榜', chart['updateTime'], [
        chart_track(ranks.get(str(song.get('id')), index), song['name'],
                    ', '.join(artist['name'] for artist in song['singer']),
                    mid=song['mid'], album=(song.get('album') or {}).get('name'),
                    seconds=song.get('interval'), qq=True, image=qq_cover(song.get('album') or {}),
                    qq_song_id=song.get('id'))
        for index, song in enumerate(songs, 1)
    ]


def chinese_chart(*, timeout=TIMEOUT, allow_redirects=True):
    response = requests.get(UNI_URL, params={'pageNo': 1, 'pageSize': 200, 'issue': ''},
                            headers=HEADERS, timeout=timeout, allow_redirects=allow_redirects)
    response.raise_for_status()
    data = response.json()['data']
    songs = data['data']
    if len(songs) != int(data['page']['totalCount']) or any(
            song.get('chartCode') != 'yobang_daily_chart' for song in songs):
        raise ValueError('Incomplete TME daily chart')
    return '腾讯音乐由你榜日榜', data['chartIssueVo']['updateTime'], [
        chart_track(song['rank'], song['info']['trackNameShow'], song['info']['singerName'],
                    mid=song['info'].get('qyTrackMid') or '', album=song['info'].get('albumName'), qq=True,
                    image=cover_url(song['info'].get('coverImages'), {'y.gtimg.cn'}) or
                    qq_cover({'mid': song['info'].get('qyAlbumMid')}), qq_song_id=song['info'].get('qyTrackId'))
        for song in songs
    ]


def global_chart():
    with requests.get(BILLBOARD_URL, headers=HEADERS, timeout=TIMEOUT, stream=True) as response:
        response.raise_for_status()
        page = bytearray()
        for chunk in response.iter_content(128 * 1024):
            page.extend(chunk)
            if len(page) > 12 * 1024 * 1024:
                raise ValueError('Chart page exceeds the size limit')
    soup = BeautifulSoup(bytes(page), 'html.parser', from_encoding='utf-8')
    date = soup.select_one('#chart-date-picker')['data-date']
    tracks = []
    for row in soup.select('.o-chart-results-list-row-container'):
        rank = row.select_one('span.c-label')
        title = row.select_one('h3[id="title-of-a-story"]')
        artist = title.find_next_sibling('span') if title else None
        if rank and title and artist:
            tracks.append(chart_track(rank.get_text(strip=True), title.get_text(' ', strip=True),
                                      artist.get_text(' ', strip=True)))
    if len(tracks) != 200:
        raise ValueError('Incomplete Billboard Global 200')
    return 'Billboard Global 200', date, tracks


CHARTS = {'western': western_chart, 'chinese': chinese_chart, 'global': global_chart}


def probe_result(status='unchecked', error_category='', started=None):
    return dict(status=status, error_category=error_category,
                checked_at=datetime.now(timezone.utc).isoformat(),
                duration_ms=round((monotonic() - started) * 1000) if started is not None else 0)


def _redirect_target(url, location):
    if not location or not location.strip() or '%' in location or '\\' in location:
        return None
    try:
        location = location.strip()
        ref = urlsplit(location)
        if (ref.scheme or location.startswith('//')) and not ref.hostname:
            return None
        target = urljoin(url, location)
        parts = urlsplit(target)
        if (parts.scheme not in ('http', 'https') or '%' in target
                or parts.username is not None or parts.password is not None
                or parts.port == 0):
            return None
        host = (parts.hostname or '').rstrip('.')
    except ValueError:
        return None
    if not host or host == 'localhost' or host.endswith(('.localhost', '.local', '.localdomain')):
        return None
    # Keep DNS, proxy selection and TLS hostname handling with requests.
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return target
    if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast
            or ip.is_reserved or ip.is_unspecified):
        return None
    return target


def probe_endpoint(url, timeout, *, params=None, headers=HEADERS, validate=None, max_redirects=0):
    started = monotonic()
    try:
        budget = sum(timeout) if isinstance(timeout, tuple) else timeout
        deadline = started + budget
        hop_timeout = timeout
        redirects = 0
        while True:
            with requests.get(url, params=params, headers=headers, timeout=hop_timeout,
                              stream=True, allow_redirects=False) as response:
                code = response.status_code
                if code == 403:
                    return probe_result('upstream_error', 'waf_blocked', started)
                if code == 429:
                    return probe_result('upstream_error', 'rate_limited', started)
                if code in (408, 504):
                    return probe_result('timeout', 'timeout', started)
                if 200 <= code < 300:
                    if max_redirects > 0 and monotonic() >= deadline:
                        return probe_result('timeout', 'timeout', started)
                    # Source checks stop at the headers. Charts need only the first entry.
                    if validate and not validate(response, deadline):
                        return probe_result('upstream_error', 'parse_error', started)
                    return probe_result('available', '', started)
                if code not in (301, 302, 303, 307, 308) or redirects >= max_redirects:
                    return probe_result('upstream_error', 'http_status', started)
                url = _redirect_target(url, response.headers.get('Location'))
                if not url:
                    return probe_result('upstream_error', 'http_status', started)
            params = None
            redirects += 1
            remaining = deadline - monotonic()
            if remaining <= 0:
                return probe_result('timeout', 'timeout', started)
            if isinstance(timeout, tuple):
                hop_timeout = tuple(t * remaining / budget for t in timeout)
            else:
                hop_timeout = remaining
    except (requests.Timeout, TimeoutError):
        return probe_result('timeout', 'timeout', started)
    except requests.ConnectionError:
        return probe_result('offline', 'network_offline', started)
    except (KeyError, ValueError, IndexError, TypeError):
        return probe_result('upstream_error', 'parse_error', started)
    except Exception:
        return probe_result('upstream_error', 'unknown', started)


def probe_chart(category, timeout=(3, 6)):
    if category not in CHARTS:
        return probe_result()

    def validate(response, deadline):
        page = bytearray()
        limit = 3 * 1024 * 1024 if category == 'global' else 256 * 1024
        for chunk in response.iter_content(32768):
            if monotonic() > deadline:
                raise TimeoutError
            page.extend(chunk)
            if len(page) > limit:
                return False
            if category == 'global' and b'o-chart-results-list-row-container' in page:
                soup = BeautifulSoup(bytes(page), 'html.parser', from_encoding='utf-8')
                if soup.select_one('.o-chart-results-list-row-container h3[id="title-of-a-story"]'):
                    return True
                if len(page) - page.index(b'o-chart-results-list-row-container') > 65536:
                    return False
        if category == 'global':
            return False
        payload = json.loads(page)
        if category == 'western':
            data = payload['top']['data']
            return data['data']['topId'] == 3 and bool(data['songInfoList'][0]['name'])
        song = payload['data']['data'][0]
        return song['chartCode'] == 'yobang_daily_chart' and bool(song['info']['trackNameShow'])

    if category == 'western':
        return probe_endpoint(QQ_URL, timeout, params=western_params(1), headers=QQ_HEADERS, validate=validate)
    if category == 'chinese':
        return probe_endpoint(UNI_URL, timeout, params={'pageNo': 1, 'pageSize': 1, 'issue': ''}, validate=validate)
    return probe_endpoint(BILLBOARD_URL, timeout, validate=validate)


def normalized(text):
    return ''.join(char for char in unicodedata.normalize('NFKD', text.casefold()) if char.isalnum())


def recording_title(title):
    return normalized(re.sub(r'\s*[\[(](?:feat\.?|featuring)\s+[^)\]]+[)\]]$', '', title, flags=re.I))


def qq_track_metadata(song_id):
    query = {'detail': {'module': 'music.pf_song_detail_svr', 'method': 'get_song_detail_yqq',
                        'param': {'song_id': int(song_id)}}}
    response = requests.get(QQ_URL, params={'format': 'json', 'data': json.dumps(query, separators=(',', ':'))},
                            headers=QQ_HEADERS, timeout=METADATA_TIMEOUT)
    response.raise_for_status()
    song = response.json().get('detail', {}).get('data', {}).get('track_info') or {}
    if str(song.get('id', '')) != song_id:
        return {}
    album = song.get('album') or {}
    return {'album': album.get('name') or '', 'duration': track_duration(song.get('interval')),
            'cover_url': qq_cover(album)}


@lru_cache(maxsize=256)
def track_metadata(title, artist, known_album, seconds, song_id):
    if song_id:
        try:
            details = qq_track_metadata(song_id)
        except (requests.RequestException, AttributeError, TypeError, ValueError):
            details = {}
        if details:
            return details

    main_artist = re.split(r'[,，、]|\s+(?:&|x|feat\.?|featuring)\s+', artist, maxsplit=1, flags=re.I)[0].strip()
    response = requests.get(CATALOG_URL, params={'q': f'{title} {main_artist}', 'limit': 12},
                            headers=HEADERS, timeout=METADATA_TIMEOUT)
    response.raise_for_status()
    body = response.json()
    if body.get('error'):
        raise ValueError('Music catalog unavailable')
    artist_keys = {normalized(artist), normalized(main_artist)} - {''}
    title_key = recording_title(title)
    album_key = normalized(known_album)
    best = {}
    best_score = None
    for song in body.get('data', []):
        name = song.get('title') or ''
        album = song.get('album') or {}
        album_name = album.get('title') or ''
        duration = int(song.get('duration') or 0)
        if (not title_key or title_key != recording_title(name) or
                normalized((song.get('artist') or {}).get('name') or '') not in artist_keys or
                (seconds and duration and abs(duration - seconds) > 3)):
            continue
        same_album = not album_key or album_key == normalized(album_name)
        score = (same_album, normalized(name) == normalized(title))
        if best_score is None or score > best_score:
            best_score = score
            best = {'album': album_name, 'duration': track_duration(duration),
                    'cover_url': cover_url(album.get('cover_medium'), {'cdn-images.dzcdn.net'}) if same_album else ''}
    return best


class _CatalogSession(requests.Session):
    def request(self, *args, **kwargs):
        kwargs['timeout'] = (2, 4)
        return super().request(*args, **kwargs)


@lru_cache(maxsize=256)
def youtube_metadata(title, artist, seconds, hour):
    """Metadata only. Never treat a search result as a playable URL."""
    from ytmusicapi import YTMusic
    main = re.split(r'[,，、]|\\s+(?:&|x|feat\\.?|featuring)\\s+', artist, maxsplit=1, flags=re.I)[0]
    with _CatalogSession() as session:
        results = YTMusic(requests_session=session).search(f'{title} {main}', filter='songs', limit=6)
    for song in results[:6]:
        artists = [a.get('name') or '' for a in song.get('artists') or []]
        duration = int(song.get('duration_seconds') or 0)
        if (not main.strip() or normalized(main) not in map(normalized, artists)
                or recording_title(title) != recording_title(song.get('title') or '')
                or not duration or (seconds and abs(seconds - duration) > 6)):
            continue
        thumbs = song.get('thumbnails') or [{}]
        return dict(album=(song.get('album') or {}).get('name') or '', duration=track_duration(duration),
                    cover_url=cover_url(thumbs[-1].get('url'), {'lh3.googleusercontent.com', 'yt3.googleusercontent.com', 'i.ytimg.com'}),
                    provider='ytmusicapi')
    return {}


def configure_charts(app):
    personal_slots = BoundedSemaphore(2)

    @app.post('/api/recommendations/personal')
    def recommendations_personal():
        @after_this_request
        def prevent_storage(response):
            response.headers['Cache-Control'] = 'no-store'
            return response

        local_request()
        if (request.headers.get('Origin') != request.host_url.rstrip('/') or
                request.headers.get('Sec-Fetch-Site', '').strip().lower() == 'cross-site'):
            abort(403)
        if request.content_length is None or request.content_length > 2_000_000:
            abort(413)
        from soundtrack_personal import personal_chart, validate_payload
        payload = request.get_json(silent=True)
        if not validate_payload(payload):
            abort(400)
        if not personal_slots.acquire(blocking=False):
            return jsonify(error='推荐生成中，请稍后再试'), 429
        try:
            chart = personal_chart(payload)
            if not chart['tracks']:
                return jsonify(error='暂时无法生成推荐'), 502
            return jsonify(chart)
        finally:
            personal_slots.release()

    @app.post('/api/recommendations/open-youtube')
    def open_recommendation_youtube():
        local_request()
        if request.headers.get('Origin') != request.host_url.rstrip('/'):
            abort(403)
        payload = request.get_json(silent=True)
        url = payload.get('url') if isinstance(payload, dict) else None
        if not isinstance(url, str) or len(url) > 4096:
            abort(400)
        try:
            target = urlsplit(url)
            params = parse_qsl(target.query, strict_parsing=True, max_num_fields=1, errors='strict')
        except ValueError:
            abort(400)
        if (target.scheme, target.netloc) != ('https', 'www.youtube.com') or target.fragment or len(params) != 1:
            abort(400)
        key, value = params[0]
        if target.path == '/watch' and key == 'v' and re.fullmatch(r'[A-Za-z0-9_-]{11}', value):
            pass
        elif target.path != '/results' or key != 'search_query' or not 0 < len(value.strip()) <= 500:
            abort(400)
        destination = f'https://www.youtube.com{target.path}?{urlencode(params)}'
        try:
            if webbrowser.open(destination, new=2):
                return '', 204
        except (OSError, webbrowser.Error):
            pass
        return jsonify(error='无法打开默认浏览器。'), 503

    @app.get('/api/recommendations/chart/<category>')
    def recommendations_chart(category):
        local_request()
        read_chart = CHARTS.get(category)
        if read_chart is None:
            abort(404)
        try:
            title, date, tracks = read_chart()
            ranks = sorted(track['rank'] for track in tracks)
            if not ranks or ranks != list(range(1, len(tracks) + 1)):
                raise ValueError('Chart ranks are missing or duplicated')
        except (requests.RequestException, AttributeError, IndexError, KeyError, TypeError, ValueError) as error:
            app.logger.info('Could not load %s chart: %s', category, error)
            return jsonify(error='暂时无法读取榜单'), 502
        return jsonify(title=title, date=date, metadata_version=1, tracks=sorted(tracks, key=lambda track: track['rank']))

    @app.post('/api/recommendations/metadata')
    def recommendation_metadata():
        local_request()
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            abort(400)
        title, artist, album, song_id = (payload.get(field, '') for field in ('song_name', 'singers', 'album', 'qq_song_id'))
        seconds = payload.get('seconds', 0)
        if (any(not isinstance(value, str) or len(value) > 300 for value in (title, artist, album, song_id)) or
                not title.strip() or not artist.strip() or (song_id and not re.fullmatch(r'[1-9][0-9]{0,11}', song_id)) or
                type(seconds) is not int or not 0 <= seconds <= 86400):
            abort(400)
        try:
            details = track_metadata(title, artist, album, seconds, song_id)
        except (requests.RequestException, AttributeError, TypeError, ValueError) as error:
            app.logger.debug('Could not load recommendation metadata: %s', error)
            details = {}
        if payload.get('youtube_fallback') is True and not all(details.get(k) for k in ('duration','cover_url','album')):
            try:
                extra = youtube_metadata(title, artist, seconds, int(monotonic() // 3600))
                details = {**extra, **{k:v for k,v in details.items() if v}}
            except Exception:
                app.logger.debug('YouTube metadata unavailable')
        return jsonify(details)

    @app.get('/api/catalog/artist')
    def catalog_artist():
        local_request()
        name = (request.args.get('name') or '').strip()
        if not name or len(name) > 160:
            return jsonify(error='请提供有效的歌手名称'), 400
        from soundtrack_catalog import fetch_artist_detail
        data = fetch_artist_detail(name)
        if not data:
            return jsonify(error='暂未找到该歌手信息'), 404
        resp = jsonify(data)
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    @app.get('/api/catalog/album')
    def catalog_album():
        local_request()
        name = (request.args.get('name') or '').strip()[:160]
        artist = (request.args.get('artist') or '').strip()[:160]
        album_id = (request.args.get('id') or '').strip()[:40]
        provider = (request.args.get('provider') or '').strip().lower()
        if provider not in ('', 'qq', 'deezer'):
            return jsonify(error='参数无效'), 400
        if not name and not album_id:
            return jsonify(error='请提供专辑名称或标识'), 400
        from soundtrack_catalog import fetch_album_detail
        data = fetch_album_detail(name=name, artist=artist, album_id=album_id, provider=provider)
        if not data:
            return jsonify(error='暂未找到该专辑信息'), 404
        resp = jsonify(data)
        resp.headers['Cache-Control'] = 'no-store'
        return resp
