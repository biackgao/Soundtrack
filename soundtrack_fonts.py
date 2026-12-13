"""User fonts live alongside the local library, outside its backup tree."""

import json
import re
import threading
import time
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

from flask import Blueprint, Response, abort, jsonify, request

try:
    from soundtrack_local_library import local_request
except ModuleNotFoundError as exc:
    if exc.name != 'soundtrack_local_library':
        raise

    # Standalone Flask deployments without the player library.
    def local_request():
        local = ('127.0.0.1', '::1', 'localhost')
        if request.remote_addr not in local or urlsplit(request.host_url).hostname not in local:
            abort(403)


SLOTS = ('en', 'zh')
MAX_SIZE = 30 * 1024 * 1024
FORMATS = {
    '.ttf': ('font/ttf', (b'\x00\x01\x00\x00', b'true')),
    '.otf': ('font/otf', (b'OTTO',)),
    '.woff': ('font/woff', (b'wOFF',)),
    '.woff2': ('font/woff2', (b'wOF2',)),
    '.ttc': ('font/collection', (b'ttcf',)),
}


def clean_name(value):
    name = PureWindowsPath(value).name
    return re.sub(r'[\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]', '', name).strip()[-255:]


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(data)
            stream.close()
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


def configure_fonts(app, fonts_dir):
    directory = Path(fonts_dir)
    manifest = directory / 'fonts.json'
    lock = threading.Lock()
    api = Blueprint('soundtrack_fonts', __name__, url_prefix='/api/fonts')

    @api.before_request
    def check_request():
        local_request()
        if request.method in ('POST', 'DELETE') and request.headers.get('Origin') != request.host_url.rstrip('/'):
            abort(403)
        if request.view_args.get('slot', 'en') not in SLOTS:
            abort(400)

    @api.after_request
    def no_cache(response):
        response.headers['Cache-Control'] = 'no-store'
        return response

    def read_config():
        try:
            raw = json.loads(manifest.read_text(encoding='utf-8'))
        except (FileNotFoundError, ValueError):
            return {}
        config = {}
        for slot in SLOTS:
            item = raw.get(slot) if isinstance(raw, dict) else None
            if not isinstance(item, dict):
                continue
            ext = item.get('ext')
            if not isinstance(ext, str) or ext not in FORMATS:
                continue
            path = directory / (slot + ext)
            if path.is_symlink() or not path.is_file():
                continue
            updated = item.get('updated_at')
            if not isinstance(updated, int):
                continue
            config[slot] = dict(file=path.name, name=clean_name(str(item.get('name') or path.name)),
                                ext=ext, mime=FORMATS[ext][0], updated_at=updated)
        return config

    def listing(config):
        result = dict.fromkeys(SLOTS)
        for slot, item in config.items():
            result[slot] = dict(item, url=f"/api/fonts/{slot}/file?v={item['updated_at']}")
        return jsonify(result)

    def save(config, slots):
        atomic_write(manifest, json.dumps(config, ensure_ascii=False).encode('utf-8'))
        for slot in slots:
            keep = config.get(slot, {}).get('file')
            for ext in FORMATS:
                if slot + ext != keep:
                    (directory / (slot + ext)).unlink(missing_ok=True)
        return listing(config)

    @api.get('')
    def list_fonts():
        with lock:
            return listing(read_config())

    @api.post('/<slot>')
    def upload_font(slot):
        upload = request.files.get('file')
        if not upload or not upload.filename:
            return jsonify(error='请选择字体文件'), 400
        name = clean_name(upload.filename)
        ext = Path(name).suffix.lower()
        if ext not in FORMATS or ext != PureWindowsPath(upload.filename).suffix.lower():
            return jsonify(error='不支持此字体格式'), 400
        mime, signatures = FORMATS[ext]
        data = upload.stream.read(MAX_SIZE + 1)
        if len(data) > MAX_SIZE:
            return jsonify(error='字体文件不能超过 30 MB'), 413
        if data[:4] not in signatures:
            return jsonify(error='文件内容与字体格式不符'), 400
        with lock:
            config = read_config()
            filename = slot + ext
            atomic_write(directory / filename, data)
            config[slot] = dict(file=filename, name=name, ext=ext, mime=mime,
                                updated_at=time.time_ns() // 1000)
            return save(config, (slot,))

    @api.get('/<slot>/file')
    def font_file(slot):
        with lock:
            item = read_config().get(slot)
            if not item:
                abort(404)
            data = (directory / item['file']).read_bytes()
        return Response(data, mimetype=item['mime'], headers={'X-Content-Type-Options': 'nosniff'})

    @api.delete('/<slot>')
    def delete_font(slot):
        with lock:
            config = read_config()
            config.pop(slot, None)
            return save(config, (slot,))

    @api.post('/reset')
    def reset_fonts():
        with lock:
            return save({}, SLOTS)

    app.register_blueprint(api)
