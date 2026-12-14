"""Local track cover and synced lyrics lookup with portable SQLite caching.

Never modifies user audio files. Checks embedded tags and sidecar files first,
then falls back to public lrclib.net (lyrics) and existing chart metadata (cover).
"""
import base64
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
import threading
import time
import unicodedata
from urllib.parse import urlsplit

import requests

COVER_HOSTS = {'y.gtimg.cn', 'cdn-images.dzcdn.net', 'img3.kuwo.cn', 'img2.kuwo.cn', 'img1.kuwo.cn'}
MAX_COVER_BYTES = 4 * 1024 * 1024
LRCLIB_HEADERS = {'User-Agent': 'Soundtrack/1.8.0 (https://github.com/biackgao/Soundtrack)'}
CACHE_TTL_NEGATIVE = 7 * 24 * 3600


def _norm(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', str(text or '')).casefold())


def _duration_seconds(value):
    seconds = 0
    try:
        for part in str(value or '').split(':'):
            if part.strip():
                seconds = seconds * 60 + int(float(part))
    except ValueError:
        return 0
    return max(0, seconds)


def _image_mime(data):
    if not data or len(data) > MAX_COVER_BYTES:
        return ''
    if data.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        return 'image/webp'
    return ''


def _read_embedded(path):
    cover_bytes = b''
    cover_mime = ''
    lyric = ''
    try:
        import mutagen
        from mutagen.flac import Picture
        audio = mutagen.File(str(path))
        if audio is None:
            return cover_bytes, cover_mime, lyric
        # Cover extraction
        if hasattr(audio, 'pictures') and audio.pictures:
            raw = audio.pictures[0].data
            mime = _image_mime(raw)
            if mime:
                cover_bytes, cover_mime = raw, mime
        tags = getattr(audio, 'tags', None)
        if not cover_bytes and tags:
            for key in list(tags.keys()):
                low = str(key).lower()
                if low.startswith('apic'):
                    frame = tags[key]
                    raw = getattr(frame, 'data', b'')
                    mime = _image_mime(raw)
                    if mime:
                        cover_bytes, cover_mime = raw, mime
                        break
                elif low == 'covr' and tags[key]:
                    raw = bytes(tags[key][0])
                    mime = _image_mime(raw)
                    if mime:
                        cover_bytes, cover_mime = raw, mime
                        break
                elif low == 'metadata_block_picture' and tags[key]:
                    try:
                        pic = Picture(base64.b64decode(tags[key][0]))
                        mime = _image_mime(pic.data)
                        if mime:
                            cover_bytes, cover_mime = pic.data, mime
                            break
                    except Exception:
                        pass
        # Lyrics extraction
        if tags:
            for key in list(tags.keys()):
                low = str(key).lower()
                if low.startswith('uslt') or low in ('lyrics', 'unsyncedlyrics', '\xa9lyr'):
                    val = tags[key]
                    text = getattr(val, 'text', val)
                    if isinstance(text, list):
                        text = '\n'.join(str(x) for x in text if x)
                    text = str(text or '').strip()
                    if text:
                        lyric = text
                        break
    except Exception:
        pass
    return cover_bytes, cover_mime, lyric


def _read_sidecar(path):
    cover_bytes = b''
    cover_mime = ''
    lyric = ''
    try:
        lrc_path = path.with_suffix('.lrc')
        if lrc_path.is_file() and not lrc_path.is_symlink() and lrc_path.stat().st_size <= 512 * 1024:
            raw = lrc_path.read_bytes()
            for enc in ('utf-8-sig', 'gb18030', 'utf-16'):
                try:
                    lyric = raw.decode(enc).strip()
                    if lyric:
                        break
                except UnicodeError:
                    pass
    except OSError:
        pass
    try:
        for name in ('cover.jpg', 'cover.png', 'cover.webp', 'folder.jpg', 'folder.png'):
            img_path = path.parent / name
            if img_path.is_file() and not img_path.is_symlink() and img_path.stat().st_size <= MAX_COVER_BYTES:
                raw = img_path.read_bytes()
                mime = _image_mime(raw)
                if mime:
                    cover_bytes, cover_mime = raw, mime
                    break
    except OSError:
        pass
    return cover_bytes, cover_mime, lyric


def _fetch_lrclib(title, artist, album, seconds):
    if not title or not artist or artist == '未知艺人':
        return ''
    main_artist = re.split(r'[,，、/&]|\s+(?:feat\.?|featuring|with)\s+', artist, maxsplit=1, flags=re.I)[0].strip()
    try:
        params = {'track_name': title, 'artist_name': main_artist}
        if album:
            params['album_name'] = album
        if seconds > 0:
            params['duration'] = seconds
        r = requests.get('https://lrclib.net/api/get', params=params,
                         headers=LRCLIB_HEADERS, timeout=(3, 5), allow_redirects=False)
        if r.status_code == 200:
            data = r.json()
            text = (data.get('syncedLyrics') or data.get('plainLyrics') or '').strip()
            if text:
                return text
    except Exception:
        pass
    try:
        r = requests.get('https://lrclib.net/api/search',
                         params={'q': f'{title} {main_artist}'},
                         headers=LRCLIB_HEADERS, timeout=(3, 5), allow_redirects=False)
        if r.status_code == 200:
            t_key = _norm(title)
            a_key = _norm(main_artist)
            candidates = []
            for item in (r.json() or [])[:10]:
                if _norm(item.get('trackName')) != t_key:
                    continue
                if a_key and a_key not in _norm(item.get('artistName')):
                    continue
                synced = (item.get('syncedLyrics') or '').strip()
                plain = (item.get('plainLyrics') or '').strip()
                if not synced and not plain:
                    continue
                dur = int(item.get('duration') or 0)
                dur_diff = abs(dur - seconds) if (seconds > 10 and dur > 0) else 0
                if dur_diff > 12:
                    continue
                candidates.append((bool(synced), -dur_diff, synced or plain))
            if candidates:
                candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
                return candidates[0][2]
    except Exception:
        pass
    return ''


def _fetch_remote_cover(title, artist, album, seconds):
    if not title or not artist or artist == '未知艺人':
        return b'', '', ''
    try:
        from soundtrack_charts import track_metadata
        info = track_metadata(title, artist, album or '', seconds, '') if seconds > 10 else {}
        if not info.get('cover_url'):
            info = track_metadata(title, artist, album or '', 0, '')
        url = info.get('cover_url') or ''
        found_album = info.get('album') or ''
        if not url:
            return b'', '', found_album
        parts = urlsplit(url)
        if parts.scheme != 'https' or (parts.hostname or '').lower() not in COVER_HOSTS:
            return b'', '', found_album
        with requests.get(url, headers={'User-Agent': 'Soundtrack/1.8.0'}, timeout=(3, 6),
                          allow_redirects=False, stream=True) as r:
            if r.status_code == 200:
                data = bytearray()
                for chunk in r.iter_content(chunk_size=65536):
                    if len(data) + len(chunk) > MAX_COVER_BYTES:
                        return b'', '', found_album
                    data.extend(chunk)
                image = bytes(data)
                mime = _image_mime(image)
                if mime:
                    return image, mime, found_album
        return b'', '', found_album
    except Exception:
        return b'', '', ''


class LocalMetaCache:
    def __init__(self, directory):
        self.database = Path(directory) / 'local-meta.sqlite3'
        self._lock = threading.Lock()
        with closing(sqlite3.connect(self.database, timeout=15)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS meta_cache (
                track_id TEXT PRIMARY KEY,
                file_size INTEGER,
                mtime_ns INTEGER,
                lyric TEXT,
                album TEXT,
                source TEXT,
                cover_mime TEXT,
                cover_blob BLOB,
                updated_at REAL
            )""")

    def _connect(self):
        return sqlite3.connect(self.database, timeout=15)

    def get_cover(self, track_id):
        with closing(self._connect()) as db:
            row = db.execute('SELECT cover_mime, cover_blob FROM meta_cache WHERE track_id = ?', (track_id,)).fetchone()
        if row and row[0] and row[1]:
            return row[0], bytes(row[1])
        return '', b''

    def resolve(self, track_id, local_library):
        entry = local_library.get(track_id)
        if not entry:
            return None
        track, download_path = entry
        path = local_library.file_for(track, download_path)
        if not path:
            return None
        try:
            stat = path.stat()
        except OSError:
            return None
        now = time.time()
        with closing(self._connect()) as db:
            row = db.execute(
                'SELECT file_size, mtime_ns, lyric, album, source, cover_mime, updated_at FROM meta_cache WHERE track_id = ?',
                (track_id,)
            ).fetchone()
        if row and row[0] == stat.st_size and row[1] == stat.st_mtime_ns:
            has_data = bool(row[2] or row[5])
            if has_data or (now - (row[6] or 0) < CACHE_TTL_NEGATIVE):
                return {
                    'lyric': row[2] or '',
                    'album': row[3] or track.get('album') or '',
                    'source': row[4] or '',
                    'has_cover': bool(row[5]),
                    'cover_url': f'/api/local/cover/{track_id}' if row[5] else '',
                }

        with self._lock:
            cover_bytes, cover_mime, lyric = _read_embedded(path)
            source_tags = []
            if cover_bytes or lyric:
                source_tags.append('embedded')
            if not cover_bytes or not lyric:
                s_bytes, s_mime, s_lyric = _read_sidecar(path)
                if not cover_bytes and s_bytes:
                    cover_bytes, cover_mime = s_bytes, s_mime
                    source_tags.append('sidecar')
                if not lyric and s_lyric:
                    lyric = s_lyric
                    source_tags.append('sidecar')

            title = (track.get('song_name') or '').strip()
            artist = (track.get('singers') or '').strip()
            album = (track.get('album') or '').strip()
            seconds = _duration_seconds(track.get('duration'))

            if not lyric:
                online_lyric = _fetch_lrclib(title, artist, album, seconds)
                if online_lyric:
                    lyric = online_lyric
                    source_tags.append('lrclib')
            if not cover_bytes:
                r_bytes, r_mime, r_album = _fetch_remote_cover(title, artist, album, seconds)
                if r_bytes:
                    cover_bytes, cover_mime = r_bytes, r_mime
                    source_tags.append('catalog')
                if not album and r_album:
                    album = r_album

            source_label = '+'.join(dict.fromkeys(source_tags))
            with closing(self._connect()) as db, db:
                db.execute(
                    'INSERT OR REPLACE INTO meta_cache VALUES (?,?,?,?,?,?,?,?,?)',
                    (track_id, stat.st_size, stat.st_mtime_ns, lyric, album, source_label,
                     cover_mime, cover_bytes if cover_bytes else None, now)
                )
            return {
                'lyric': lyric,
                'album': album,
                'source': source_label,
                'has_cover': bool(cover_mime),
                'cover_url': f'/api/local/cover/{track_id}' if cover_mime else '',
            }
