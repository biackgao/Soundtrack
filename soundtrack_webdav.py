"""WebDAV and Subsonic/Navidrome private cloud music library with DPAPI credentials."""
from hashlib import md5, sha256
import json
from pathlib import Path
import re
import secrets
import threading
import time
from urllib.parse import unquote, urljoin, urlsplit
import xml.etree.ElementTree as ET

from flask import Response, abort, jsonify, request
import requests

from soundtrack_local_library import AUDIO_TYPES, local_request
from soundtrack_secrets import WebDAVCredentialStore

WEBDAV_ID = re.compile(r'wd-[0-9a-f]{24}')
MAX_TRACKS = 500
MAX_DEPTH = 3
MAX_DIRS = 120
MAX_DAV_BYTES = 4 * 1024 * 1024
DAV_HEADERS = {'User-Agent': 'Soundtrack/1.8.0'}


def _normalize_config(body):
    if not isinstance(body, dict):
        raise ValueError('配置格式无效')
    mode = str(body.get('mode') or 'webdav').strip().lower()
    if mode not in ('webdav', 'subsonic'):
        raise ValueError('仅支持 WebDAV 或 Subsonic/Navidrome')
    raw_url = str(body.get('url') or '').strip()
    if not raw_url or len(raw_url) > 512:
        raise ValueError('请填写有效的服务器地址')
    parts = urlsplit(raw_url)
    if parts.scheme not in ('http', 'https') or not parts.hostname or parts.username or parts.password:
        raise ValueError('服务器地址必须为 http:// 或 https:// 且不含内嵌凭据')
    clean_url = f'{parts.scheme}://{parts.netloc}{parts.path}'.rstrip('/')
    root_path = '/' + str(body.get('root_path') or '').strip().lstrip('/')
    if '..' in root_path or len(root_path) > 256:
        raise ValueError('音乐目录路径无效')
    if mode == 'webdav':
        _dav_segments(parts.path)
        _dav_segments(root_path)
        if '?' in root_path or '#' in root_path:
            raise ValueError('音乐目录路径无效')
    username = str(body.get('username') or '').strip()
    password = str(body.get('password') or '')
    if len(username) > 200 or len(password) > 500:
        raise ValueError('用户名或密码过长')
    if mode == 'subsonic' and (not username or not password):
        raise ValueError('Subsonic / Navidrome 需要填写用户名和密码')
    return {
        'mode': mode,
        'url': clean_url,
        'root_path': '' if root_path == '/' else root_path.rstrip('/'),
        'username': username,
        'password': password,
    }


def _subsonic_params(cfg, extra=None):
    salt = secrets.token_hex(6)
    token = md5((cfg['password'] + salt).encode('utf-8')).hexdigest()
    params = {
        'u': cfg['username'],
        't': token,
        's': salt,
        'v': '1.16.1',
        'c': 'Soundtrack',
        'f': 'json',
    }
    if extra:
        params.update(extra)
    return params


def _parse_filename(name):
    stem = Path(name).stem
    title, sep, artist = stem.partition(' - ')
    if not sep or not artist.strip():
        return stem.strip() or name, '私人云曲库'
    # Common format is "Artist - Title" or "Title - Artist"; keep readable without guessing wrong
    return artist.strip(), title.strip()


def _same_origin(base_url, target_url):
    a = urlsplit(base_url)
    b = urlsplit(target_url)
    return (a.scheme, a.hostname, a.port) == (b.scheme, b.hostname, b.port)


def _dav_segments(path):
    segments = []
    for raw in path.split('/'):
        if raw in ('', '.'):
            continue
        name = unquote(raw, errors='strict')
        if (name in ('.', '..') or '/' in name or '\\' in name or '\x00' in name
                or re.search(r'%[0-9a-fA-F]{2}', name)):
            raise ValueError('音乐目录路径无效')
        segments.append(name)
    return tuple(segments)


def _dav_target(base, current, href):
    # Check before urljoin can remove literal parent segments.
    _dav_segments(urlsplit(href).path)
    target = urljoin(current, href)
    parts = urlsplit(target)
    root = _dav_segments(urlsplit(base).path)
    path = _dav_segments(parts.path)
    if (parts.username is not None or '\\' in target or not _same_origin(base, target)
            or path[:len(root)] != root):
        raise ValueError('音乐目录路径无效')
    return target, path


def _dav_auth(cfg):
    return (cfg['username'], cfg['password']) if cfg.get('username') else None


def test_connection(cfg):
    if not cfg:
        return 'unbound', '尚未绑定私人曲库'
    try:
        if cfg['mode'] == 'subsonic':
            r = requests.get(
                cfg['url'] + '/rest/ping.view',
                params=_subsonic_params(cfg),
                headers=DAV_HEADERS, timeout=(4, 8), allow_redirects=False
            )
            if r.status_code != 200:
                return 'invalid', f'服务器返回 HTTP {r.status_code}'
            sub = (r.json().get('subsonic-response') or {})
            if sub.get('status') == 'ok':
                return 'valid', f"连通正常 · {sub.get('type') or 'Subsonic'} {sub.get('serverVersion') or ''}".strip()
            msg = (sub.get('error') or {}).get('message') or '账号或密码无效'
            return 'invalid', msg
        target = cfg['url'] + cfg.get('root_path', '') + '/'
        with requests.request(
            'PROPFIND', target, headers={**DAV_HEADERS, 'Depth': '0'},
            auth=_dav_auth(cfg), timeout=(4, 8), allow_redirects=False, stream=True
        ) as r:
            status = r.status_code
        if status in (200, 207):
            return 'valid', 'WebDAV 连通正常'
        if status in (401, 403):
            return 'invalid', '认证失败，请检查用户名与密码'
        return 'error', f'WebDAV 返回状态码 {status}'
    except requests.Timeout:
        return 'timeout', '连接超时，请检查地址或网络'
    except requests.RequestException:
        return 'offline', '无法连接到服务器，请确认地址和端口'


def _webdav_list_tracks(cfg):
    base_url = cfg['url'] + cfg.get('root_path', '') + '/'
    queue = [(base_url, 0)]
    visited = {_dav_segments(urlsplit(base_url).path)}
    succeeded = False
    tracks = []
    auth = _dav_auth(cfg)
    while queue and len(tracks) < MAX_TRACKS:
        current_url, depth = queue.pop(0)
        try:
            with requests.request(
                'PROPFIND', current_url, headers={**DAV_HEADERS, 'Depth': '1'},
                auth=auth, timeout=(4, 10), allow_redirects=False, stream=True
            ) as resp:
                if resp.status_code not in (200, 207):
                    continue
                body = bytearray()
                for chunk in resp.iter_content(chunk_size=65536):
                    if len(body) + len(chunk) > MAX_DAV_BYTES:
                        raise ValueError('目录响应过大')
                    body.extend(chunk)
                root = ET.fromstring(body)
                if root.tag.split('}')[-1].lower() != 'multistatus':
                    continue
                succeeded = True
        except Exception:
            continue
        for node in root.iter():
            if not node.tag.lower().endswith('response'):
                continue
            href_el = next((c for c in node if c.tag.lower().endswith('href')), None)
            if href_el is None or not href_el.text:
                continue
            try:
                full_url, segments = _dav_target(base_url, current_url, href_el.text.strip())
            except ValueError:
                continue
            if segments in visited:
                continue
            parts = urlsplit(full_url)
            is_dir = parts.path.endswith('/') or any(
                el.tag.lower().endswith('collection') for el in node.iter()
            )
            if is_dir:
                if depth < MAX_DEPTH and len(visited) < MAX_DIRS:
                    visited.add(segments)
                    directory = parts._replace(path=parts.path.rstrip('/') + '/', query='', fragment='')
                    queue.append((directory.geturl(), depth + 1))
                continue
            decoded_name = unquote(urlsplit(full_url).path.rsplit('/', 1)[-1])
            ext = Path(decoded_name).suffix.lower()
            if ext not in AUDIO_TYPES:
                continue
            size_bytes = 0
            for el in node.iter():
                if el.tag.lower().endswith('getcontentlength') and (el.text or '').strip().isdigit():
                    size_bytes = int(el.text.strip())
                    break
            item_id = 'wd-' + sha256(full_url.encode('utf-8')).hexdigest()[:24]
            title, artist = _parse_filename(decoded_name)
            tracks.append({
                'webdav_id': item_id,
                'track_id': item_id,
                'song_name': title,
                'singers': artist,
                'album': unquote(urlsplit(full_url).path.rsplit('/', 2)[-2]) if '/' in urlsplit(full_url).path.strip('/') else '',
                'duration': '',
                'ext': ext[1:],
                'file_size_bytes': size_bytes,
                'file_size': f'{size_bytes / 1048576:.2f} MB' if size_bytes > 0 else '',
                'source_id': 'WebDAVMusic',
                'source_label': 'WebDAV',
                '_target_url': full_url,
            })
            if len(tracks) >= MAX_TRACKS:
                break
    if not succeeded:
        raise ValueError('无法读取 WebDAV 目录')
    return tracks


def _subsonic_list_tracks(cfg, query=''):
    tracks = []
    if query:
        r = requests.get(
            cfg['url'] + '/rest/search3.view',
            params=_subsonic_params(cfg, {'query': query, 'songCount': 80, 'artistCount': 0, 'albumCount': 0}),
            headers=DAV_HEADERS, timeout=(4, 10), allow_redirects=False
        )
        r.raise_for_status()
        songs = (((r.json().get('subsonic-response') or {}).get('searchResult3') or {}).get('song') or [])
    else:
        r = requests.get(
            cfg['url'] + '/rest/getRandomSongs.view',
            params=_subsonic_params(cfg, {'size': 100}),
            headers=DAV_HEADERS, timeout=(4, 10), allow_redirects=False
        )
        r.raise_for_status()
        songs = (((r.json().get('subsonic-response') or {}).get('randomSongs') or {}).get('song') or [])
    for s in songs[:MAX_TRACKS]:
        sid = str(s.get('id') or '').strip()
        if not sid:
            continue
        item_id = 'wd-' + sha256(('sub:' + sid).encode('utf-8')).hexdigest()[:24]
        secs = int(s.get('duration') or 0)
        ext = (s.get('suffix') or 'mp3').lower().lstrip('.')
        if '.' + ext not in AUDIO_TYPES:
            ext = 'mp3'
        size_bytes = int(s.get('size') or 0)
        tracks.append({
            'webdav_id': item_id,
            'track_id': item_id,
            'song_name': (s.get('title') or '未知曲目').strip(),
            'singers': (s.get('artist') or '未知艺人').strip(),
            'album': (s.get('album') or '').strip(),
            'duration': f'{secs // 3600:02d}:{secs // 60 % 60:02d}:{secs % 60:02d}' if secs > 0 else '',
            'ext': ext,
            'file_size_bytes': size_bytes,
            'file_size': f'{size_bytes / 1048576:.2f} MB' if size_bytes > 0 else '',
            'source_id': 'SubsonicMusic',
            'source_label': 'Subsonic',
            '_subsonic_id': sid,
        })
    return tracks


def configure_webdav(app):
    store = WebDAVCredentialStore()
    lock = threading.RLock()
    _config_version = 0
    cache = {'tracks': [], 'by_id': {}, 'fetched_at': 0.0, 'sig': ''}

    def public_state():
        cfg, updated = store.get_config()
        if not cfg:
            return {'bound': False, 'updated_at': None, 'mode': 'webdav', 'url': '', 'root_path': '', 'username': ''}
        return {
            'bound': True,
            'updated_at': updated,
            'mode': cfg.get('mode', 'webdav'),
            'url': cfg.get('url', ''),
            'root_path': cfg.get('root_path', ''),
            'username': cfg.get('username', ''),
        }

    def clear_cache():
        nonlocal _config_version
        _config_version += 1
        cache['tracks'] = []
        cache['by_id'] = {}
        cache['fetched_at'] = 0.0
        cache['sig'] = ''

    def check_post_origin():
        local_request()
        if request.headers.get('Origin') != request.host_url.rstrip('/'):
            abort(403)

    @app.after_request
    def protect_webdav_headers(response):
        if request.path.startswith(('/api/account/webdav', '/api/webdav/')):
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.get('/api/account/webdav')
    def webdav_get():
        local_request()
        return jsonify(public_state())

    @app.post('/api/account/webdav')
    def webdav_save():
        check_post_origin()
        body = request.get_json(silent=True, cache=False)
        with lock:
            existing, _ = store.get_config()
            if isinstance(body, dict) and not body.get('password') and existing and existing.get('url') == str(body.get('url') or '').strip().rstrip('/'):
                body = {**body, 'password': existing.get('password', '')}
            try:
                cfg = _normalize_config(body)
                store.save_config(cfg)
                clear_cache()
            except ValueError as err:
                return jsonify(error=str(err)), 400
            except OSError:
                return jsonify(error='无法保存本机加密凭据'), 500
            return jsonify(public_state())

    @app.post('/api/account/webdav/test')
    def webdav_test():
        check_post_origin()
        cfg, _ = store.get_config()
        status, message = test_connection(cfg)
        return jsonify(ok=status == 'valid', status=status, message=message)

    @app.post('/api/account/webdav/unbind')
    def webdav_unbind():
        check_post_origin()
        with lock:
            store.clear()
            clear_cache()
        return jsonify(public_state())

    @app.get('/api/webdav/tracks')
    def webdav_tracks():
        local_request()
        query = (request.args.get('q') or '').strip()[:120]
        force = request.args.get('refresh') == '1'
        with lock:
            cfg, _ = store.get_config()
            if not cfg:
                return jsonify(error='尚未绑定私人云曲库'), 404
            version = _config_version
            sig = (cfg['mode'], cfg['url'], cfg.get('root_path', ''), cfg.get('username', ''), query)
            if not force and cache['sig'] == sig and time.monotonic() - cache['fetched_at'] < 300:
                return jsonify(tracks=cache['tracks'])
        try:
            rows = _subsonic_list_tracks(cfg, query) if cfg['mode'] == 'subsonic' else _webdav_list_tracks(cfg)
        except Exception:
            return jsonify(error='无法读取私人云曲库列表，请检查连接或权限'), 502
        public_rows = []
        by_id = {}
        for r in rows:
            by_id[r['webdav_id']] = r
            public_rows.append({k: v for k, v in r.items() if not k.startswith('_')})
        if query and cfg['mode'] == 'webdav':
            low = query.lower()
            public_rows = [t for t in public_rows if low in f"{t['song_name']} {t['singers']} {t['album']}".lower()]
        with lock:
            if version != _config_version:
                return jsonify(error='私人云曲库配置已更新，请刷新'), 409
            cache['tracks'] = public_rows
            cache['by_id'].update(by_id)
            cache['fetched_at'] = time.monotonic()
            cache['sig'] = sig
        return jsonify(tracks=public_rows)

    @app.get('/api/webdav/audio/<item_id>')
    def webdav_audio(item_id):
        local_request()
        if not WEBDAV_ID.fullmatch(item_id):
            abort(400)
        with lock:
            cfg, _ = store.get_config()
            if not cfg:
                abort(404)
            entry = cache['by_id'].get(item_id)
        if not entry:
            abort(404)
        byte_range = request.headers.get('Range', '')
        headers = dict(DAV_HEADERS)
        if byte_range and re.fullmatch(r'bytes=(?:[0-9]+-[0-9]*|-[0-9]+)', byte_range):
            headers['Range'] = byte_range
        try:
            if cfg['mode'] == 'subsonic' and entry.get('_subsonic_id'):
                upstream = requests.get(
                    cfg['url'] + '/rest/stream.view',
                    params=_subsonic_params(cfg, {'id': entry['_subsonic_id']}),
                    headers=headers, stream=True, timeout=(5, 15), allow_redirects=False
                )
            else:
                target = entry.get('_target_url') or ''
                if not target or not _same_origin(cfg['url'], target):
                    abort(403)
                upstream = requests.get(
                    target, headers=headers, auth=_dav_auth(cfg),
                    stream=True, timeout=(5, 15), allow_redirects=False
                )
        except requests.RequestException:
            return '', 502
        if upstream.status_code not in (200, 206):
            upstream.close()
            return '', 502
        resp_headers = {'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff'}
        for key in ('Content-Length', 'Content-Range'):
            val = upstream.headers.get(key)
            if val:
                resp_headers[key] = val
        mime = AUDIO_TYPES.get('.' + entry.get('ext', 'mp3'), 'audio/mpeg')
        response = Response(
            upstream.iter_content(chunk_size=65536),
            status=upstream.status_code, headers=resp_headers, mimetype=mime
        )
        response.call_on_close(upstream.close)
        return response
