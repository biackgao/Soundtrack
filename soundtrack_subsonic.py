"""Loopback Subsonic adapter for Soundtrack."""
import base64
import hashlib
import http.client
import ipaddress
import json
import mimetypes
import os
import random
import re
import socket
import threading
import time
from pathlib import Path
from queue import Queue, Empty
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit, quote
from xml.etree import ElementTree as ET

from flask import Response, abort, jsonify, request, send_file


def _hash(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:24]


def _seconds(value):
    try:
        result = 0
        for part in str(value).split(':'):
            result = result * 60 + float(part)
        return max(0, int(result))
    except (ValueError, OverflowError):
        return 0


def _cover(value):
    if isinstance(value, str) and len(value) <= 2048:
        try:
            url = urlsplit(value)
            if (url.scheme in ('http', 'https') and url.hostname and url.username is None
                    and url.port in (None, 80, 443)):
                return url._replace(query='', fragment='').geturl()
        except ValueError:
            pass
    return ''


def _proxy_image(value):
    # Pin the validated public address while preserving HTTPS hostname checks.
    url = urlsplit(_cover(value))
    if not url.hostname:
        abort(404)
    cls = http.client.HTTPSConnection if url.scheme == 'https' else http.client.HTTPConnection
    conn = cls(url.hostname, url.port, timeout=5)
    try:
        ip = socket.getaddrinfo(url.hostname, conn.port, type=socket.SOCK_STREAM)[0][4][0]
        address = ipaddress.ip_address(ip)
        if not address.is_global or address.is_multicast:
            abort(404)
        conn._create_connection = lambda target, timeout, source: socket.create_connection(
            (ip, target[1]), timeout, source)
        conn.request('GET', quote(url.path or '/', safe='/%:@-_.~'))
        response = conn.getresponse()
        mime = response.headers.get_content_type()
        if response.status == 200 and mime in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'):
            blob = response.read(8_388_609)
            if 0 < len(blob) <= 8_388_608:
                return Response(blob, mimetype=mime, headers={'X-Content-Type-Options': 'nosniff'})
    except (OSError, http.client.HTTPException, ValueError):
        pass
    finally:
        conn.close()
    abort(404)


def _thumbnail(value):
    if isinstance(value, str) and value.startswith('data:image/jpeg;base64,') and len(value) <= 24576:
        try:
            blob = base64.b64decode(value.split(',', 1)[1], validate=True)
            if blob.startswith(b'\xff\xd8\xff') and blob.endswith(b'\xff\xd9'):
                return blob
        except ValueError:
            pass
    return None


def _summary(body):
    def fields(row, keys):
        return {k: v for k in keys if isinstance(v := row.get(k), (str, int, float))
                and len(str(v)) <= 1024 and not str(v).lower().startswith('data:')}

    def tracks(rows):
        if not isinstance(rows, list):
            raise ValueError
        result = []
        for row in rows:
            if not isinstance(row, dict):
                raise ValueError
            item = fields(row, ('song_name', 'title', 'singers', 'artist', 'album', 'duration',
                                'netease_id', 'local_id', 'track_id'))
            item['cover_url'] = _cover(row.get('cover_url') or row.get('cover'))
            if item.get('song_name') or item.get('title') or item.get('local_id'):
                result.append(item)
        return result

    if not isinstance(body, dict) or not isinstance(body.get('playlists', []), list):
        raise ValueError
    playlists = []
    for row in body.get('playlists', []):
        if not isinstance(row, dict):
            raise ValueError
        item = fields(row, ('id', 'title', 'name'))
        if _thumbnail(row.get('thumbnail')):
            item['thumbnail'] = row['thumbnail']
        item['cover_url'] = _cover(row.get('cover_url') or row.get('cover'))
        item['tracks'] = tracks(row.get('tracks', []))
        playlists.append(item)
    return dict(favorites=tracks(body.get('favorites', [])), playlists=playlists)


def _reply(**payload):
    data = dict(status='failed' if 'error' in payload else 'ok', version='1.16.1',
                type='Soundtrack', serverVersion='1.8.0', openSubsonic=True, **payload)
    if request.values.get('f') != 'xml':
        return jsonify({'subsonic-response': data})

    def fill(node, obj):
        for key, value in obj.items():
            if isinstance(value, list):
                for item in value:
                    child = ET.SubElement(node, key)
                    if isinstance(item, dict):
                        fill(child, item)
                    else:
                        child.text = str(item)
            elif isinstance(value, dict):
                fill(ET.SubElement(node, key), value)
            elif key == 'value':
                node.text = str(value)
            else:
                node.set(key, str(value).lower() if isinstance(value, bool) else str(value))

    root = ET.Element('subsonic-response', xmlns='http://subsonic.org/restapi')
    fill(root, data)
    return Response(ET.tostring(root, encoding='utf-8'), mimetype='application/xml')


def _song(sid, row):
    artist = str(row.get('singers') or row.get('artist') or '未知艺人')
    album = str(row.get('album') or '未知专辑')
    ext = str(row.get('ext') or row.get('suffix') or 'mp3').lower().strip('.')
    duration = _seconds(row.get('duration_s') or row.get('duration'))
    size = _seconds(row.get('file_size_bytes') or row.get('size'))
    return dict(id=sid, title=str(row.get('song_name') or row.get('title') or sid),
                artist=artist, album=album, artistId='ar_' + _hash(artist),
                albumId='al_' + _hash(artist, album), duration=duration, coverArt=sid,
                suffix=ext, contentType=mimetypes.guess_type('song.' + ext)[0] or 'audio/' + ext,
                size=size, bitRate=_seconds(row.get('bitRate') or row.get('bitrate')) or
                (size * 8 // duration // 1000 if duration else 0), type='music', isDir=False)


def _structured(raw, song, translated=False):
    stamps = re.compile(r'\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]')
    timed, plain = [], []
    for line in raw.splitlines():
        line = line.strip()
        tags = stamps.findall(line)
        value = stamps.sub('', line).strip()
        if not value:
            continue
        if not tags and not value.startswith('['):
            plain.append(dict(value=value))
        for minute, second, fraction in tags:
            start = (int(minute) * 60 + int(second)) * 1000 + int(fraction.ljust(3, '0'))
            timed.append(dict(start=start, value=value))
    return dict(displayArtist=song['artist'], displayTitle=song['title'],
                lang='zho' if translated else 'und', synced=bool(timed),
                line=sorted(timed, key=lambda x: x['start']) or plain)


def _lyrics(row):
    def extract(obj, names):
        if isinstance(obj, dict):
            for key in names:
                value = obj.get(key)
                if isinstance(value, dict):
                    value = value.get('lyric') or value.get('text')
                if isinstance(value, str) and value.strip():
                    return value
        return ''

    raw = (row.get('raw_data') or {}).get('lyric') or {}
    sources = [row, raw, raw.get('data') if isinstance(raw, dict) else None]
    def first(keys):
        return next((s for obj in sources if (s := extract(obj, keys))), '')
    return (first(('lyric', 'lyrics', 'lrc', 'embedded_lyrics', 'embedded_lyric')),
            first(('translation_lyric', 'tlyric', 'translation', 'trans')))


def _netease_lyrics(identifier):
    if not re.fullmatch(r'[0-9]{1,20}', str(identifier)):
        return '', ''
    conn = http.client.HTTPSConnection('music.163.com', timeout=4)
    try:
        conn.request('GET', f'/api/song/lyric?id={identifier}&lv=-1&kv=-1&tv=-1',
                     headers={'Referer': 'https://music.163.com/'})
        response = conn.getresponse()
        if response.status == 200:
            body = json.loads(response.read(1048576))
            if isinstance(body, dict):
                return _lyrics(body)
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    return '', ''


def _registry_row(entry):
    song = entry.get('song_info', entry) if isinstance(entry, dict) else entry
    if isinstance(song, dict):
        return song
    keys = ('song_name', 'singers', 'album', 'duration', 'duration_s', 'cover_url', 'ext',
            'file_size_bytes', 'lyric', 'raw_data', 'translation_lyric', 'bitrate')
    return {key: getattr(song, key, None) for key in keys}


def _search(player, term, limit, slots):
    """Consume the launcher's registered SSE results within a short deadline."""
    if not hasattr(player, 'search_stream') or not slots.acquire(False):
        return []
    events = Queue()
    stop = threading.Event()
    sources = list(getattr(player, 'SOURCE_ORDER', []))
    preferred = ['MiguMusicClient', 'NeteaseMusicClient', 'KuwoMusicClient',
                 'QQMusicClient', 'KugouMusicClient']
    sources = [s for s in preferred if s in sources] or sources[:5]

    def produce():
        try:
            with player.app.test_request_context('/api/search'):
                stream = player.search_stream(term, sources)
                try:
                    for event in stream:
                        if stop.is_set():
                            break
                        if isinstance(event, bytes):
                            event = event.decode('utf-8', errors='replace')
                        if isinstance(event, str):
                            for line in event.splitlines():
                                if line.startswith('data:'):
                                    try:
                                        events.put(json.loads(line[5:]))
                                    except ValueError:
                                        continue
                        else:
                            events.put(event)
                finally:
                    if hasattr(stream, 'close'):
                        stream.close()
        except Exception:
            player.app.logger.debug('Subsonic search unavailable', exc_info=True)
        finally:
            events.put(None)
            slots.release()

    threading.Thread(target=produce, daemon=True).start()
    deadline = time.monotonic() + 4
    results = []
    try:
        while len(results) < limit:
            event = events.get(timeout=max(0, deadline - time.monotonic()))
            if event is None:
                break
            if not isinstance(event, dict):
                continue
            row = event.get('data', event)
            if not isinstance(row, dict) or row.get('playable') is False or row.get('preview_only'):
                continue
            token = row.get('token') or str(row.get('stream_url') or '').split('/api/stream/')[-1]
            if token and player.REGISTRY.get(token):
                results.append((token, row))
    except Empty:
        pass
    finally:
        stop.set()
    return results


class _Catalog:
    def __init__(self, tracks, snapshot):
        self.rows = {}
        self.songs = {}
        self.lists = {}
        self.covers = {}
        self.add_list('local', '本地音乐', tracks)
        self.add_list('favorites', '我的喜欢', snapshot['favorites'])
        for index, playlist in enumerate(snapshot['playlists']):
            name = playlist.get('title') or playlist.get('name') or '歌单'
            pid = 'list_' + str(playlist.get('id') or _hash(index, name))
            self.add_list(pid, name, playlist['tracks'], playlist.get('thumbnail') or playlist.get('cover_url'))

    def add_list(self, pid, name, tracks, cover=''):
        entries = []
        for row in tracks:
            if row.get('local_id'):
                sid = 'local_' + str(row['local_id'])
            else:
                sid = 'pl_' + _hash(row.get('netease_id'), row.get('track_id'),
                                    row.get('song_name') or row.get('title'),
                                    row.get('singers') or row.get('artist'), row.get('album'))
            if sid not in self.rows:
                self.rows[sid] = row
                self.songs[sid] = _song(sid, row)
            entries.append(self.songs[sid])
        self.covers[pid] = cover
        self.lists[pid] = dict(id=pid, name=name, songCount=len(entries), entry=entries,
                               duration=sum(s['duration'] for s in entries), coverArt=pid,
                               owner='Soundtrack', public=False)

    def groups(self):
        artists, albums = {}, {}
        for song in self.songs.values():
            aid, bid = song['artistId'], song['albumId']
            artist = artists.setdefault(aid, dict(id=aid, name=song['artist'], albumCount=0,
                                                  coverArt=song['id'], album=[]))
            if bid not in albums:
                albums[bid] = dict(id=bid, name=song['album'], title=song['album'],
                                   artistId=aid, artist=song['artist'], coverArt=song['id'],
                                   songCount=0, duration=0, song=[])
                artist['albumCount'] += 1
                artist['album'].append(bid)
            album = albums[bid]
            album['song'].append(song)
            album['songCount'] += 1
            album['duration'] += song['duration']
        for artist in artists.values():
            artist['album'] = [_brief(albums[bid], 'song') for bid in artist['album']]
        return artists, albums


def _brief(item, key):
    return {k: v for k, v in item.items() if k != key}


def _page(items, prefix=''):
    offset, size = (prefix + 'Offset', prefix + 'Count') if prefix else ('offset', 'size')
    start = max(0, request.values.get(offset, 0, type=int))
    count = max(0, min(500, request.values.get(size, 20, type=int)))
    return items[start:start + count]


def configure_subsonic(player, local_library, data_dir):
    app = player.app
    path = Path(data_dir) / 'subsonic-library.json'
    try:
        snapshot = _summary(json.loads(path.read_text(encoding='utf-8')))
    except (OSError, ValueError):
        snapshot = _summary({})
    lock = threading.RLock()
    slots = threading.BoundedSemaphore(4)
    tokens = {}
    cached = None
    expires = 0

    def catalog():
        nonlocal cached, expires
        with lock:
            if cached is None or time.monotonic() >= expires:
                cached = _Catalog(local_library.list_tracks(), snapshot)
                expires = time.monotonic() + 10
            return cached

    local_host = re.compile(r'(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?', re.I | re.ASCII)
    local_origin = re.compile(r'http://(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?', re.I | re.ASCII)
    sync_path = '/api/subsonic/sync-library'

    def allowed_origin(origin):
        if local_origin.fullmatch(origin):
            return True
        return request.path != sync_path and (
            origin == 'file://' or re.fullmatch(r'app://[A-Za-z0-9._-]*(?::[0-9]{1,5})?', origin))

    @app.before_request
    def subsonic_loopback():
        if request.path.startswith('/rest/') or request.path == sync_path:
            origin = request.headers.get('Origin')
            if (request.remote_addr not in ('127.0.0.1', '::1')
                    or not local_host.fullmatch(request.headers.get('Host', ''))
                    or (origin is not None and not allowed_origin(origin))):
                abort(403)

    @app.after_request
    def subsonic_cors(response):
        origin = request.headers.get('Origin')
        if request.path.startswith('/rest/') or request.path == sync_path:
            response.vary.add('Origin')
            if not origin or not allowed_origin(origin) or response.status_code == 403:
                return response
            response.headers.update({
                'Access-Control-Allow-Origin': origin,
                'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
                'Access-Control-Allow-Headers': request.headers.get(
                    'Access-Control-Request-Headers', 'Authorization, Content-Type, Range'),
                'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
            })
        return response

    @app.post('/api/subsonic/sync-library')
    def subsonic_sync():
        nonlocal snapshot, cached
        try:
            incoming = _summary(request.get_json(silent=True))
        except ValueError:
            return jsonify(ok=False), 400
        with lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            out = NamedTemporaryFile(dir=path.parent, delete=False, mode='w', encoding='utf-8')
            temp = Path(out.name)
            try:
                with out:
                    json.dump(incoming, out, ensure_ascii=False)
                os.replace(temp, path)
            finally:
                temp.unlink(missing_ok=True)
            snapshot, cached = incoming, None
        return jsonify(ok=True)

    def remember(sid, token):
        with lock:
            if len(tokens) >= 4096:
                tokens.pop(next(iter(tokens)))
            tokens[sid] = token
        return token

    def online(term, limit=40):
        songs = []
        for token, row in _search(player, term, limit, slots):
            identity = row.get('track_id') or row.get('netease_id')
            sid = 'tok_' + (_hash(row.get('source_id'), identity) if identity else token)
            remember(sid, token)
            songs.append(_song(sid, row))
        return songs

    def resolve(sid, row):
        token = tokens.get(sid) or (sid[4:] if sid.startswith('tok_') else None)
        if token and player.REGISTRY.get(token):
            return token
        direct = app.extensions.get('soundtrack_netease_song') or getattr(player, 'netease_direct_song', None)
        if direct and row.get('netease_id'):
            try:
                song = direct(row['netease_id'])
                if song:
                    return remember(sid, player.REGISTRY.add(song, 'NeteaseMusicClient'))
            except Exception:
                app.logger.debug('Subsonic direct lookup failed', exc_info=True)
        if sid.startswith('pl_'):
            target = _song(sid, row)
            matches = online(target['title'] + ' ' + target['artist'], 8)
            if matches:
                best = max(matches, key=lambda s: (s['title'].casefold() == target['title'].casefold(),
                                                   s['artist'].casefold() == target['artist'].casefold()))
                return remember(sid, tokens[best['id']])
        return None

    def local_file(sid):
        entry = local_library.get(sid[6:])
        return local_library.file_for(*entry) if entry else None

    def stream(sid, row):
        if sid.startswith('local_'):
            audio = local_file(sid)
            if not audio:
                abort(404)
            return send_file(audio, mimetype=_song(sid, row)['contentType'], conditional=True)
        token = resolve(sid, row)
        if not token or not re.fullmatch(r'[\w.~-]+', token):
            abort(404)
        headers = {k: request.headers[k] for k in ('Range', 'If-Range') if k in request.headers}
        # Re-enter Flask so the existing audio cache and source hooks also run.
        with app.test_request_context('/api/stream/' + token, headers=headers,
                                      base_url='http://127.0.0.1:8765',
                                      environ_base={'REMOTE_ADDR': '127.0.0.1'}):
            return app.full_dispatch_request()

    def cover(sid, row):
        if sid.startswith('local_') and hasattr(local_library, 'meta_cache'):
            cache = local_library.meta_cache
            mime, blob = cache.get_cover(sid[6:])
            if not blob:
                cache.resolve(sid[6:], local_library)
                mime, blob = cache.get_cover(sid[6:])
            if mime and blob:
                return Response(blob, mimetype=mime)
        return _proxy_image(row.get('cover_url'))


    def lyrics(method, sid, row, song):
        original, translation = _lyrics(row)
        if sid.startswith('local_') and hasattr(local_library, 'meta_cache'):
            meta = local_library.meta_cache.resolve(sid[6:], local_library) or {}
            text, translated = _lyrics(meta)
            original, translation = text or original, translated or translation
        elif sid.startswith('pl_') and not original:
            token = tokens.get(sid)
            entry = player.REGISTRY.get(token) if token else None
            if entry:
                original, translation = _lyrics(_registry_row(entry))
            if not original and row.get('netease_id'):
                original, translation = _netease_lyrics(row['netease_id'])
        if method == 'getLyrics':
            return _reply(lyrics=dict(artist=song['artist'], title=song['title'], value=original))
        blocks = [_structured(text, song, index == 1)
                  for index, text in enumerate((original, translation)) if text]
        return _reply(lyricsList=dict(structuredLyrics=blocks))

    def missing():
        return _reply(error=dict(code=70, message='Data not found'))

    @app.route('/rest/<method>', methods=['GET', 'POST', 'OPTIONS'])
    def subsonic_rest(method):
        if request.method == 'OPTIONS':
            return '', 204
        method = method.removesuffix('.view')
        args = request.values
        sid = args.get('id', '')
        if method == 'ping':
            return _reply()
        if method == 'getLicense':
            return _reply(license=dict(valid=True))
        if method == 'getOpenSubsonicExtensions':
            return _reply(openSubsonicExtensions=[dict(name='songLyrics', versions=[1])])
        if method == 'getMusicFolders':
            return _reply(musicFolders=dict(musicFolder=[dict(id=1, name='声轨')]))

        if method in ('getSong', 'getCoverArt', 'stream', 'download', 'getLyrics', 'getLyricsBySongId'):
            row = None
            if sid.startswith('tok_'):
                token = tokens.get(sid, sid[4:])
                entry = player.REGISTRY.get(token)
                if entry:
                    row = _registry_row(entry)
            else:
                library = catalog()
                if method == 'getCoverArt' and sid in library.lists:
                    if library.covers[sid]:
                        thumbnail = _thumbnail(library.covers[sid])
                        if thumbnail:
                            return Response(thumbnail, mimetype='image/jpeg')
                        return _proxy_image(library.covers[sid])
                    entries = library.lists[sid]['entry']
                    if entries:
                        sid = entries[0]['id']
                if method == 'getLyrics' and not sid:
                    title, artist = args.get('title', '').casefold(), args.get('artist', '').casefold()
                    sid = next((s['id'] for s in library.songs.values()
                                if s['title'].casefold() == title and
                                (not artist or s['artist'].casefold() == artist)), '')
                row = library.rows.get(sid)
            if row is None:
                if method in ('stream', 'download', 'getCoverArt'):
                    abort(404)
                return missing()
            if method in ('stream', 'download'):
                return stream(sid, row)
            if method == 'getCoverArt':
                return cover(sid, row)
            song = _song(sid, row)
            if method == 'getSong':
                if sid.startswith('local_') and hasattr(local_library, 'file_for'):
                    audio = local_file(sid)
                    if audio:
                        song = _song(sid, dict(row, file_size_bytes=Path(audio).stat().st_size))
                return _reply(song=song)
            return lyrics(method, sid, row, song)

        library = catalog()
        if method == 'getPlaylists':
            lists = [_brief(library.lists[k], 'entry') for k in ('favorites', 'local')]
            lists.extend(_brief(v, 'entry') for k, v in library.lists.items() if k.startswith('list_'))
            return _reply(playlists=dict(playlist=lists))
        if method == 'getPlaylist':
            playlist = library.lists.get(sid)
            return _reply(playlist=playlist) if playlist else missing()
        if method in ('getStarred', 'getStarred2'):
            key = 'starred2' if method.endswith('2') else 'starred'
            return _reply(**{key: dict(artist=[], album=[], song=library.lists['favorites']['entry'])})
        if method == 'getRandomSongs':
            songs = list(library.songs.values())
            random.shuffle(songs)
            return _reply(randomSongs=dict(song=_page(songs)))

        artists, albums = library.groups()
        if method == 'getArtists':
            indexes = {}
            for artist in sorted(artists.values(), key=lambda a: a['name'].casefold()):
                letter = artist['name'][0].upper()
                indexes.setdefault(letter, []).append(_brief(artist, 'album'))
            return _reply(artists=dict(ignoredArticles='', index=[
                dict(name=k, artist=v) for k, v in indexes.items()]))
        if method == 'getArtist':
            return _reply(artist=artists[sid]) if sid in artists else missing()
        if method == 'getAlbum':
            return _reply(album=albums[sid]) if sid in albums else missing()
        if method in ('getAlbumList', 'getAlbumList2'):
            items = [_brief(a, 'song') for a in albums.values()]
            order = args.get('type')
            if order == 'random':
                random.shuffle(items)
            elif order in ('alphabeticalByName', 'alphabeticalByArtist'):
                items.sort(key=lambda a: a['artist' if order.endswith('Artist') else 'name'].casefold())
            key = 'albumList2' if method.endswith('2') else 'albumList'
            return _reply(**{key: dict(album=_page(items))})
        if method in ('search2', 'search3'):
            query = args.get('query', '').strip().strip('"').strip()
            terms = query.casefold().split()

            def matches(*values):
                text = ' '.join(values).casefold()
                return all(word in text for word in terms)

            songs = [s for s in library.songs.values() if matches(s['title'], s['artist'], s['album'])]
            if query:
                seen = {(s['title'], s['artist']) for s in songs}
                for song in online(query):
                    key = song['title'], song['artist']
                    if key not in seen:
                        songs.append(song)
                        seen.add(key)
            result = dict(song=_page(songs, 'song'),
                          artist=_page([_brief(a, 'album') for a in artists.values()
                                        if matches(a['name'])], 'artist'),
                          album=_page([_brief(a, 'song') for a in albums.values()
                                       if matches(a['name'], a['artist'])], 'album'))
            return _reply(**{'searchResult' + method[-1]: result})
        return _reply(error=dict(code=0, message='Unknown method'))

