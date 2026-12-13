"""Read-only public NetEase comments for authorized playback entries."""
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit

import requests
from flask import jsonify, request

from soundtrack_playlist_import import BROWSER

ID = re.compile(r'[0-9]{1,20}')
MAX_IDS = 50000


def local_request():
    from soundtrack_local_library import local_request as check_local
    return check_local()


class ImportedSongs:
    def __init__(self, data_dir):
        self.path = Path(data_dir) / 'netease-imported-ids.json'
        self.lock = Lock()
        try:
            data = json.loads(self.path.read_text(encoding='utf-8'))
            ids = data.get('ids') if isinstance(data, dict) else None
        except (OSError, ValueError):
            ids = None
        self.ids = self._merge({}, ids if isinstance(ids, list) else [])

    @staticmethod
    def _merge(existing, ids):
        result = existing.copy()
        for value in ids:
            key = str(value)
            if ID.fullmatch(key):
                result.pop(key, None)
                result[key] = None
        if len(result) > MAX_IDS:
            result = dict.fromkeys(list(result)[-MAX_IDS:])
        return result

    def add_many(self, ids):
        with self.lock:
            updated = self._merge(self.ids, ids)
            if list(updated) == list(self.ids):
                return
            self.path.parent.mkdir(parents=True, exist_ok=True)
            out = NamedTemporaryFile('w', encoding='utf-8', dir=self.path.parent, delete=False)
            temp = Path(out.name)
            try:
                with out:
                    json.dump({'ids': list(updated)}, out)
                os.replace(temp, self.path)
            finally:
                temp.unlink(missing_ok=True)
            self.ids = updated

    def contains(self, netease_id):
        with self.lock:
            return str(netease_id) in self.ids


def _text(value, size=1200):
    if not isinstance(value, str):
        return ''
    return re.sub(r'[\x00-\x1f\x7f-\x9f]', '', value)[:size]


def _number(value):
    try:
        return max(0, int(value))
    except (TypeError, ValueError, OverflowError):
        return 0


def _avatar(value):
    if not isinstance(value, str) or re.search(r'[\s\\\x00-\x1f\x7f]', value):
        return ''
    try:
        url = urlsplit(value)
        if url.scheme in ('http', 'https') and url.hostname and url.username is None:
            return value
    except ValueError:
        pass
    return ''


def _user(row):
    return row['user'] if isinstance(row.get('user'), dict) else {}


def _comment(row, hot):
    user = _user(row)
    replies = row.get('beReplied')
    reply = None
    if isinstance(replies, list) and replies and isinstance(replies[0], dict):
        first = replies[0]
        reply = {'nickname': _text(_user(first).get('nickname'), 100), 'content': _text(first.get('content'))}
    return {
        'id': str(_number(row.get('commentId'))), 'nickname': _text(user.get('nickname'), 100),
        'avatar': _avatar(user.get('avatarUrl')), 'content': _text(row.get('content')),
        'liked': _number(row.get('likedCount')), 'time': _number(row.get('time')),
        'reply': reply, 'hot': hot,
    }


def _fetch(netease_id, offset, limit):
    response = requests.get(
        f'https://music.163.com/api/v1/resource/comments/R_SO_4_{netease_id}',
        params={'limit': limit, 'offset': offset}, timeout=(4, 8), allow_redirects=False,
        headers={'Referer': 'https://music.163.com/', 'User-Agent': BROWSER,
                 'Cookie': 'os=pc; appver=8.9.70'})
    response.raise_for_status()
    data = response.json()
    if (not isinstance(data, dict) or data.get('code') != 200 or
            not isinstance(data.get('comments'), list)):
        raise ValueError('Invalid comments response')
    hot = data.get('hotComments') or []
    if not isinstance(hot, list):
        raise ValueError('Invalid hot comments')
    return {
        'total': _number(data.get('total')), 'more': bool(data.get('more')),
        'offset': offset, 'limit': limit,
        'hot': [_comment(row, True) for row in hot if isinstance(row, dict)],
        'comments': [_comment(row, False) for row in data['comments'] if isinstance(row, dict)],
    }


def configure_comments(app, registry, data_dir):
    imported_songs = ImportedSongs(data_dir)
    cache = {}
    lock = Lock()

    @app.get('/api/comments')
    def comments():
        local_request()
        token = request.args.get('token')
        entry = registry.get(token) if token else None
        if not entry:
            return jsonify(error='曲目已失效。'), 404
        netease_id = request.args.get('netease_id', '')
        offset = request.args.get('offset', '0')
        limit = request.args.get('limit', '20')
        if (not ID.fullmatch(netease_id) or not re.fullmatch(r'0*[0-9]{1,4}', offset)
                or not re.fullmatch(r'0*[0-9]{1,2}', limit)):
            return jsonify(error='评论参数无效。'), 400
        offset, limit = int(offset.lstrip('0') or '0'), int(limit.lstrip('0') or '0')
        if offset > 1000 or not 1 <= limit <= 50:
            return jsonify(error='评论页码无效。'), 400
        offset -= offset % limit
        song = entry.get('song_info')
        native = (entry.get('source') == 'NeteaseMusicClient'
                  and str(getattr(song, 'identifier', '') or '') == netease_id)
        if not native and not imported_songs.contains(netease_id):
            return jsonify(error='该曲目没有可用的网易云评论。'), 403

        key = (netease_id, offset, limit)
        with lock:
            expires, page = cache.get(key, (0, None))
        if page is None or expires <= monotonic():
            try:
                page = _fetch(*key)
            except (requests.RequestException, ValueError, OSError, RuntimeError):
                return jsonify(error='网易云评论暂时不可用，请稍后重试。'), 502
            with lock:
                cache.pop(key, None)
                if len(cache) >= 160:
                    cache.pop(next(iter(cache)))
                cache[key] = (monotonic() + 300, page)
        return jsonify(song={'name': _text(getattr(song, 'song_name', '')),
                             'singers': _text(getattr(song, 'singers', ''))}, **page)

    return imported_songs
