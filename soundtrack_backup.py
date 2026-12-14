from base64 import b64encode
from contextlib import closing
from datetime import date
import json
import os
from pathlib import Path
import re
import shutil
from sys import float_info
from tempfile import TemporaryDirectory
from threading import Lock
from time import monotonic
from uuid import uuid4
from zipfile import ZIP_STORED, BadZipFile, ZipFile

from flask import Response, abort, jsonify, request

from soundtrack_local_library import AUDIO_TYPES, BLOCK, LOCAL_ID, copy_audio, local_request


FORMAT = 'soundtrack-library'
COVER_SIZE = 20 * 1024 * 1024
MANIFEST_SIZE = 64 * 1024 * 1024
TRACK_FIELDS = ('song_name', 'singers', 'album', 'duration', 'source_id', 'source_label', 'track_id', 'local_id', 'file_name', 'ext')


def track_record(record):
    if not isinstance(record, dict) or not all(isinstance(record.get(key), str) for key in ('song_name', 'singers')):
        raise ValueError('备份里的歌曲记录格式不正确。')
    track = {key: record[key] for key in TRACK_FIELDS if isinstance(record.get(key), str)}
    if 'file_name' in track:
        track['file_name'] = re.split(r'[/\\]', track['file_name'])[-1].replace('\r', '').replace('\n', '')
    if 'local_id' in track and not LOCAL_ID.fullmatch(track['local_id']):
        raise ValueError('备份里的本地歌曲标识不正确。')
    return track


def preference_text(value):
    return (isinstance(value, str) and 0 < len(value) <= 256 and value.strip()
            and not re.search(r'(?i)(?:[a-z]:[/\\]|\\|^/|(?:^|\s)~?/\S|(?:^|/)\.\./|file:|'
                              r'(?:cookie|authorization|password|token|secret|sessionid|api[_-]?key)\s*[:=]|'
                              r'bearer\s+|(?:^|[;\s])[\w.-]+=.+)', value))


def platform_id(value):
    return isinstance(value, str) and value.strip() and re.fullmatch(r'[\w. -]{1,64}', value)


def clean_preferences(raw):
    def items(key):
        value = raw.get(key)
        return value if isinstance(value, list) else ()

    priority, preferred, blocked = [], [], []
    for value in items('sourcePriority'):
        if platform_id(value) and value not in priority:
            priority.append(value)
            if len(priority) == 100:
                break
    for item in items('preferredSources'):
        if not isinstance(item, dict):
            continue
        seconds = item.get('seconds')
        if (preference_text(item.get('key')) and platform_id(item.get('id'))
                and type(seconds) in (int, float) and 0 < seconds <= float_info.max):
            preferred.append({key: item[key] for key in ('key', 'seconds', 'id')})
            if len(preferred) == 2000:
                break
    for item in items('dailyBlocked'):
        if not isinstance(item, dict):
            continue
        record = {key: item[key] for key in ('key', 'song_name', 'singers', 'track_id', 'qq_song_id', 'blockedAt')
                  if preference_text(item.get(key))}
        if 'song_name' in record and 'singers' in record:
            blocked.append(record)
            if len(blocked) == 1000:
                break
    return {'sourcePriority': priority, 'preferredSources': preferred, 'dailyBlocked': blocked}


def library_manifest(document):
    if not isinstance(document, dict) or document.get('format') != FORMAT or document.get('version') != 1:
        raise ValueError('请选择声轨导出的 ZIP 备份。')
    if not isinstance(document.get('playlists'), list) or not isinstance(document.get('likes'), list):
        raise ValueError('备份缺少歌单或喜欢记录。')
    playlists = []
    seen = set()
    for index, record in enumerate(document['playlists']):
        if not isinstance(record, dict) or not isinstance(record.get('title'), str) or not record['title'].strip():
            raise ValueError('备份中的歌单名称不正确。')
        identity = record.get('id')
        if not isinstance(identity, str) or not identity or identity in seen or not isinstance(record.get('tracks'), list):
            raise ValueError('备份中的歌单记录不完整。')
        seen.add(identity)
        playlist = {'id': identity, 'title': record['title'], 'tracks': [track_record(track) for track in record['tracks']]}
        if isinstance(record.get('genre'), str):
            playlist['genre'] = record['genre']
        if record.get('coverPosition') in ('0 0', '50% 0', '100% 0', '0 100%', '50% 100%', '100% 100%'):
            playlist['coverPosition'] = record['coverPosition']
        if isinstance(record.get('coverColor'), str) and re.fullmatch(r'#[a-fA-F0-9]{6}', record['coverColor']):
            playlist['coverColor'] = record['coverColor']
        if type(record.get('importMissing')) is int and record['importMissing'] > 0:
            playlist['importMissing'] = record['importMissing']
        if isinstance(record.get('coverType'), str) and re.fullmatch(r'image/[a-z0-9.+-]+', record['coverType'], re.I):
            playlist['coverType'] = record['coverType']
            playlist['coverIndex'] = index
        playlists.append(playlist)
    result = {'format': FORMAT, 'version': 1, 'playlists': playlists, 'likes': [track_record(track) for track in document['likes']]}
    if isinstance(document.get('preferences'), dict):
        result['preferences'] = clean_preferences(document['preferences'])
    return result


def local_references(document):
    songs = [*document['likes']]
    for playlist in document['playlists']:
        songs.extend(playlist['tracks'])
    return {song['local_id'] for song in songs if song.get('local_id')}


def make_backup(archive_path, document, covers, library):
    media = []
    missing = 0
    with ZipFile(archive_path, 'w', compression=ZIP_STORED) as archive:
        for playlist in document['playlists']:
            if 'coverIndex' not in playlist:
                continue
            index = playlist['coverIndex']
            cover = covers.get(f'cover-{index}')
            data = cover.stream.read(COVER_SIZE + 1) if cover else b''
            if not data or len(data) > COVER_SIZE:
                raise ValueError(f'无法读取「{playlist["title"]}」的封面。')
            archive.writestr(f'covers/{index}', data)
        for track_id in sorted(local_references(document)):
            entry = library.get(track_id)
            path = library.file_for(*entry) if entry else None
            if not path:
                missing += 1
                continue
            with path.open('rb') as source, archive.open(f'audio/{track_id}', 'w', force_zip64=True) as destination:
                shutil.copyfileobj(source, destination, BLOCK)
            media.append(track_record(entry[0]))
        document['media'] = media
        archive.writestr('library.json', json.dumps(document, ensure_ascii=False))
    return missing


def checked_entry(archive, name, limit=None):
    entry = archive.getinfo(name)
    if entry.is_dir() or (limit is not None and entry.file_size > limit):
        raise ValueError('备份中有无法读取的项目。')
    return entry


def backup_index(archive):
    if len(archive.namelist()) != len(set(archive.namelist())):
        raise ValueError('备份中有重复的项目。')
    manifest = checked_entry(archive, 'library.json', MANIFEST_SIZE)
    raw = json.loads(archive.read(manifest))
    document = library_manifest(raw)
    media = raw.get('media')
    if not isinstance(media, list):
        raise ValueError('备份缺少本地音频清单。')
    for playlist in document['playlists']:
        if 'coverIndex' in playlist:
            checked_entry(archive, f'covers/{playlist["coverIndex"]}', COVER_SIZE)
    expected = local_references(document)
    audio = {}
    for record in media:
        track = track_record(record)
        track_id = track.get('local_id')
        if track_id not in expected or track_id in audio or '.' + track.get('ext', '') not in AUDIO_TYPES:
            raise ValueError('备份里的本地音频清单不正确。')
        entry = checked_entry(archive, f'audio/{track_id}')
        if entry.compress_type != ZIP_STORED or not entry.file_size:
            raise ValueError('备份里的音频文件无法读取。')
        audio[track_id] = (track, entry)
    document['missingLocal'] = len(expected - audio.keys())
    return document, audio


def inspect_backup(archive):
    document, audio = backup_index(archive)
    playlists = document['playlists']
    preferences = document.get('preferences', {})
    return {
        'playlistCount': len(playlists), 'playlistIds': [p['id'] for p in playlists],
        'playlistNames': [p['title'] for p in playlists[:10]],
        'playlistTrackCount': sum(len(p['tracks']) for p in playlists),
        'coverCount': sum('coverIndex' in p for p in playlists),
        'likeCount': len(document['likes']), 'localAudioCount': len(audio),
        'missingLocalCount': document['missingLocal'],
        'preferences': {key: len(preferences.get(key, ())) for key in ('sourcePriority', 'preferredSources', 'dailyBlocked')}
    }


def restore_backup(archive, library):
    document, audio = backup_index(archive)
    for playlist in document['playlists']:
        if 'coverIndex' in playlist:
            cover = archive.getinfo(f'covers/{playlist.pop("coverIndex")}')
            playlist['coverData'] = b64encode(archive.read(cover)).decode('ascii')
    with TemporaryDirectory(dir=library.directory) as staging:
        pending = []
        for track_id, (track, entry) in audio.items():
            saved = library.get(track_id)
            if saved and library.file_for(*saved):
                continue
            path = Path(staging) / track_id
            with archive.open(entry) as source:
                digest = copy_audio(source, path)
            if track_id.startswith('m-') and 'm-' + digest != track_id:
                raise ValueError('备份里有损坏的本地歌曲。')
            track.update(source_id='LocalMusic', track_id=track_id, source_label='本地文件')
            name = track.get('file_name', track['song_name'] + '.' + track['ext'])
            track['file_name'] = re.split(r'[/\\]', name)[-1].replace('\r', '').replace('\n', '') or ('音频.' + track['ext'])
            pending.append((track_id, track, path))
        with closing(library.connect()) as db, db:
            for track_id, track, temporary in pending:
                os.replace(temporary, library.media / track_id)
                db.execute('INSERT OR REPLACE INTO tracks (id, payload, download_path) VALUES (?, ?, NULL)',
                           (track_id, json.dumps(track, ensure_ascii=False)))
    return document


BACKUP_TTL = 15 * 60
MAX_PENDING_BACKUPS = 3


def configure_backup(app, library):
    output_dir = TemporaryDirectory(prefix='soundtrack-backup-')
    pending = {}
    ticket_lock = Lock()

    def prune():
        now = monotonic()
        for ticket, created in list(pending.items()):
            if now - created < BACKUP_TTL and len(pending) <= MAX_PENDING_BACKUPS:
                break
            try:
                (Path(output_dir.name) / (ticket + '.zip')).unlink(missing_ok=True)
            except OSError:
                continue  # Retry on the next request.
            del pending[ticket]

    @app.post('/api/library/backup')
    def export_library():
        local_request()
        with ticket_lock:
            prune()
        request.max_form_parts = None
        ticket = uuid4().hex
        path = Path(output_dir.name) / (ticket + '.zip')
        try:
            manifest = request.files.get('library')
            data = manifest.stream.read(MANIFEST_SIZE + 1) if manifest else b''
            if len(data) > MANIFEST_SIZE:
                raise ValueError('歌单和喜欢记录过多，无法生成这个备份。')
            document = library_manifest(json.loads(data))
            missing = make_backup(path, document, request.files, library)
            with ticket_lock:
                pending[ticket] = monotonic()
                prune()
            return jsonify(url=f'/api/library/backup/{ticket}', missingLocal=missing)
        except (ValueError, OSError, KeyError) as error:
            path.unlink(missing_ok=True)
            return jsonify(error=str(error) if isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError)
                           else '生成备份失败，请检查磁盘空间后重试。'), 422

    @app.get('/api/library/backup/<ticket>')
    def download_library(ticket):
        local_request()
        with ticket_lock:
            prune()
            if ticket not in pending or monotonic() - pending[ticket] >= BACKUP_TTL:
                abort(404)
            path = Path(output_dir.name) / (ticket + '.zip')
            if not path.is_file():
                pending.pop(ticket)
                abort(404)
            size = path.stat().st_size
            # Claimed files belong exclusively to the streaming response.
            if request.method != 'HEAD':
                pending.pop(ticket)

        def stream():
            try:
                with path.open('rb') as handle:
                    while data := handle.read(BLOCK):
                        yield data
            finally:
                path.unlink(missing_ok=True)

        filename = f'Soundtrack-Backup-{date.today().isoformat()}.zip'
        response = Response(None if request.method == 'HEAD' else stream(), mimetype='application/zip',
                            headers={'Content-Length': str(size),
                                     'Content-Disposition': f'attachment; filename="{filename}"',
                                     'Cache-Control': 'no-store'})
        if request.method != 'HEAD':
            response.call_on_close(lambda: path.unlink(missing_ok=True))
        return response

    def read_upload(preview):
        with ticket_lock:
            prune()
        upload = request.files.get('backup')
        if not upload:
            return jsonify(error='请选择声轨备份 ZIP 文件。'), 400
        try:
            with ZipFile(upload.stream) as archive:
                return jsonify(inspect_backup(archive) if preview else restore_backup(archive, library))
        except (BadZipFile, KeyError, OSError, RuntimeError, ValueError) as error:
            return jsonify(error=str(error) if isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError)
                           else '无法读取这个备份，文件可能不完整。'), 422

    @app.post('/api/library/backup/inspect')
    def inspect_library():
        local_request()
        return read_upload(preview=True)

    @app.post('/api/library/restore')
    def import_library():
        local_request()
        return read_upload(preview=False)
