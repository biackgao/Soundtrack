from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
from tempfile import NamedTemporaryFile

from flask import abort, jsonify, request, send_file
from tinytag import TinyTag, TinyTagException


AUDIO_TYPES = {'.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
               '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
               '.webm': 'audio/webm', '.mp4': 'audio/mp4'}
LOCAL_ID = re.compile(r'[md]-[0-9a-f]{64}')
BLOCK = 1024 * 1024


def local_request():
    host = request.host.split(':', 1)[0]
    origin = request.headers.get('Origin')
    if host not in ('127.0.0.1', 'localhost') or (origin and origin != request.host_url.rstrip('/')):
        abort(403)
    if request.headers.get('Sec-Fetch-Site') == 'cross-site':
        abort(403)


def copy_audio(source, destination):
    digest = sha256()
    with destination.open('wb') as output:
        while chunk := source.read(BLOCK):
            digest.update(chunk)
            output.write(chunk)
    return digest.hexdigest()


class LocalLibrary:
    def __init__(self, directory, download_dir):
        self.directory = directory
        self.downloads = download_dir.resolve()
        self.media = directory / 'audio'
        self.media.mkdir(parents=True, exist_ok=True)
        self.database = directory / 'library.sqlite3'
        with closing(self.connect()) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS tracks (id TEXT PRIMARY KEY, payload TEXT NOT NULL, download_path TEXT)')

    def connect(self):
        return sqlite3.connect(self.database, timeout=15)

    def get(self, track_id):
        if not LOCAL_ID.fullmatch(track_id):
            return None
        with closing(self.connect()) as db:
            row = db.execute('SELECT payload, download_path FROM tracks WHERE id = ?', (track_id,)).fetchone()
        return (json.loads(row[0]), row[1]) if row else None

    def file_for(self, track, download_path):
        if download_path is None:
            path = self.media / track['local_id']
            if not path.is_symlink() and path.is_file():
                return path
            return None
        try:
            path = (self.downloads / download_path).resolve(strict=True)
            if path.is_relative_to(self.downloads) and path.is_file() and path.suffix.lower() in AUDIO_TYPES:
                return path
        except (OSError, RuntimeError):
            pass
        return None

    def put(self, track, download_path=None, replace=False):
        query = 'INSERT OR REPLACE' if replace else 'INSERT OR IGNORE'
        with closing(self.connect()) as db, db:
            db.execute(f'{query} INTO tracks (id, payload, download_path) VALUES (?, ?, ?)',
                       (track['local_id'], json.dumps(track, ensure_ascii=False), download_path))
        return self.get(track['local_id'])[0]

    def metadata(self, path, name, track_id, downloaded):
        extension = Path(name).suffix.lower()
        stem = Path(name).stem
        title, separator, artist = stem.partition(' - ')
        if not separator or not artist.strip():
            title, artist = stem, ''
        fields = {'song_name': title.strip() or stem, 'singers': artist.strip() or '未知艺人', 'album': '', 'duration': ''}
        try:
            with path.open('rb') as source:
                tag = TinyTag.get(filename=name, file_obj=source)
            if tag.title and tag.title.strip():
                fields['song_name'] = tag.title.strip()
            if tag.artist and tag.artist.strip():
                fields['singers'] = tag.artist.strip()
            if tag.album:
                fields['album'] = tag.album.strip()
            if tag.duration:
                seconds = int(tag.duration)
                fields['duration'] = f'{seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d}'
        except (TinyTagException, OSError, ValueError, OverflowError, EOFError):
            pass
        return {**fields, 'local_id': track_id, 'track_id': track_id, 'source_id': 'LocalMusic',
                'source_label': '已下载' if downloaded else '本地文件', 'file_name': name, 'ext': extension[1:]}

    def import_file(self, upload):
        name = upload.filename.replace('\\', '/').rsplit('/', 1)[-1].replace('\r', '').replace('\n', '')
        if Path(name).suffix.lower() not in AUDIO_TYPES:
            raise ValueError('请选择 MP3、FLAC、WAV、M4A、AAC、OGG、Opus 或 WebM 等音频文件。')
        with NamedTemporaryFile(dir=self.media, delete=False) as handle:
            pending = Path(handle.name)
        try:
            digest = copy_audio(upload.stream, pending)
            if not pending.stat().st_size:
                raise ValueError('这个音频文件是空的。')
            track_id = f'm-{digest}'
            track = self.get(track_id)
            if track and self.file_for(*track):
                return track[0]
            track = self.metadata(pending, name, track_id, False)
            os.replace(pending, self.media / track_id)
            return self.put(track)
        finally:
            pending.unlink(missing_ok=True)

    def index_download(self, path):
        try:
            path = Path(path).resolve(strict=True)
            if not path.is_relative_to(self.downloads) or not path.is_file() or path.suffix.lower() not in AUDIO_TYPES:
                return None
        except (OSError, RuntimeError):
            return None
        relative = path.relative_to(self.downloads).as_posix()
        track_id = 'd-' + sha256(relative.casefold().encode()).hexdigest()
        existing = self.get(track_id)
        return existing[0] if existing else self.put(self.metadata(path, path.name, track_id, True), relative)

    def list_tracks(self):
        for base, folders, files in os.walk(self.downloads, followlinks=False):
            folders[:] = [name for name in folders if not ((Path(base) / name).is_symlink() or (Path(base) / name).is_junction())]
            for name in files:
                if Path(name).suffix.lower() in AUDIO_TYPES:
                    self.index_download(Path(base) / name)
        tracks = []
        with closing(self.connect()) as db:
            for payload, download_path in db.execute('SELECT payload, download_path FROM tracks'):
                track = json.loads(payload)
                if self.file_for(track, download_path):
                    tracks.append(track)
        return sorted(tracks, key=lambda track: (track['song_name'].casefold(), track['singers'].casefold()))


def configure_local_library(player, directory):
    library = LocalLibrary(directory, Path(player.DOWNLOAD_DIR))

    @player.app.get('/api/local/tracks')
    def local_tracks():
        local_request()
        return jsonify(library.list_tracks())

    @player.app.post('/api/local/import')
    def local_import():
        local_request()
        upload = request.files.get('audio')
        if not upload or not upload.filename:
            return jsonify(error='请选择要导入的音频。'), 400
        try:
            return jsonify(library.import_file(upload))
        except ValueError as error:
            return jsonify(error=str(error)), 422
        except OSError:
            return jsonify(error='本地音频保存失败，请检查磁盘空间。'), 500

    @player.app.post('/api/local/download/<download_id>')
    def local_download(download_id):
        local_request()
        completed = player._get_dl(download_id)
        track = library.index_download(completed['path']) if completed.get('status') == 'done' and completed.get('path') else None
        return jsonify(track) if track else (jsonify(error='下载文件暂不可用。'), 404)

    @player.app.get('/api/local/audio/<track_id>')
    def local_audio(track_id):
        local_request()
        entry = library.get(track_id)
        path = library.file_for(*entry) if entry else None
        if not path:
            abort(404)
        track = entry[0]
        return send_file(path, mimetype=AUDIO_TYPES['.' + track['ext']], download_name=track['file_name'], conditional=True)

    return library
