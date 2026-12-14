"""Current-user Windows credential storage. Never log input or DPAPI errors."""
import base64
import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import tempfile
import threading


CRYPTPROTECT_UI_FORBIDDEN = 0x1
_lock = threading.RLock()


class _Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.c_void_p)]


def _dpapi(raw, protect):
    crypt = ctypes.WinDLL('crypt32.dll')
    free = ctypes.WinDLL('kernel32.dll').LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    operation = crypt.CryptProtectData if protect else crypt.CryptUnprotectData
    pointer = ctypes.POINTER(_Blob)
    operation.argtypes = [pointer, ctypes.c_void_p, pointer, ctypes.c_void_p,
                          ctypes.c_void_p, wintypes.DWORD, pointer]
    operation.restype = wintypes.BOOL
    buffer = ctypes.create_string_buffer(raw)
    source = _Blob(len(raw), ctypes.addressof(buffer))
    result = _Blob()
    try:
        if not operation(ctypes.byref(source), None, None, None, None,
                         CRYPTPROTECT_UI_FORBIDDEN, ctypes.byref(result)):
            raise OSError('Windows credential protection failed')
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.memset(source.data, 0, source.size)
        if result.data:
            ctypes.memset(result.data, 0, result.size)
            free(result.data)


def _is_local_absolute(path):
    return path.is_absolute() and not str(path).replace('/', '\\').startswith('\\\\')


def resolve_portable_data_dir(app_root):
    override = os.getenv('SOUNDTRACK_DATA_DIR')
    if override:
        candidate = Path(override)
        if _is_local_absolute(candidate):
            try:
                resolved = candidate.resolve()
            except (OSError, RuntimeError, ValueError):
                pass
            else:
                if _is_local_absolute(resolved):
                    return resolved
    data = app_root / 'data'
    if (app_root / 'portable-data.flag').is_file() or data.is_dir():
        return data.resolve()
    return None


def _credential_path(filename='quark-auth.json'):
    if filename not in ('quark-auth.json', 'hifini-auth.json', 'webdav-auth.json'):
        raise OSError('Unsafe credential file')
    app_root = Path(__file__).resolve().parent
    portable_dir = resolve_portable_data_dir(app_root)
    override = os.getenv('SOUNDTRACK_SECRETS_DIR')
    if override:
        folder = Path(override)
    elif portable_dir is not None:
        folder = portable_dir / 'Secrets'
    else:
        folder = Path(os.environ['LOCALAPPDATA']) / 'Soundtrack' / 'Secrets'
    if not _is_local_absolute(folder):
        raise OSError('Invalid credential directory')
    folder = folder.resolve()
    if not _is_local_absolute(folder) or folder == app_root:
        raise OSError('Unsafe credential directory')
    is_portable_secrets = portable_dir is not None and folder == (portable_dir / 'Secrets').resolve()
    if folder.is_relative_to(app_root) and not is_portable_secrets:
        raise OSError('Unsafe credential directory')
    excluded = []
    for key in ('SOUNDTRACK_DOWNLOAD_DIR', 'SOUNDTRACK_LIBRARY_DIR', 'SOUNDTRACK_CACHE_DIR',
                'SOUNDTRACK_FONTS_DIR'):
        if os.getenv(key):
            excluded.append(Path(os.environ[key]).resolve())
    unsafe_names = {'downloads', 'local-library', 'locallibrary', 'audio-cache', 'audiocache',
                    'fonts', 'temp', 'webview2', 'soundtrack-ui', 'runtime', 'tools', 'setup', 'source'}
    checked_parts = folder.relative_to(portable_dir).parts if is_portable_secrets else folder.parts
    if any(folder.is_relative_to(root) for root in excluded) or any(
            part.rstrip(' .').casefold() in unsafe_names for part in checked_parts):
        raise OSError('Unsafe credential directory')
    path = folder / filename
    if path.is_symlink() or path.resolve() != path:
        raise OSError('Unsafe credential file')
    return path


def normalize_cookie(cookie):
    if not isinstance(cookie, str):
        raise ValueError('Invalid account credential')

    def unquote(value):
        value = value.strip(' ')
        if len(value) >= 2 and value[0] in "\"'" and value[-1] == value[0]:
            return value[1:-1].strip(' ')
        return value

    cookie = cookie.strip(' \r\n')
    cookie = re.sub(r'; *[\r\n][ \r\n]*', '; ', cookie)
    # Quotes may surround the whole header or just its value.
    cookie = unquote(cookie.replace('\r', '').replace('\n', ''))
    if cookie[:7].lower() == 'cookie:':
        cookie = unquote(cookie[7:])
    return cookie


def _validate(cookie):
    cookie = normalize_cookie(cookie)
    if not cookie or len(cookie) > 16384 or not cookie.isprintable():
        raise ValueError('Invalid account credential')
    return cookie


class DPAPICredentialStore:
    filename: str

    def _read(self):
        with _lock:
            try:
                record = json.loads(_credential_path(self.filename).read_text(encoding='utf-8'))
                if record['version'] != 1 or record['scheme'] != 'dpapi-current-user':
                    return None, None
                updated = datetime.fromisoformat(record['updated_at'].replace('Z', '+00:00'))
                if updated.utcoffset() != timezone.utc.utcoffset(None):
                    return None, None
                encrypted = base64.b64decode(record['ciphertext'], validate=True)
                cookie = _validate(_dpapi(encrypted, False).decode('utf-8'))
                return cookie, updated.isoformat()
            except Exception:
                return None, None

    def status(self):
        cookie, updated = self._read()
        return dict(bound=cookie is not None, updated_at=updated)

    def get_cookie(self):
        return self._read()[0]

    def save_cookie(self, cookie):
        cookie = _validate(cookie)
        with _lock:
            try:
                path = _credential_path(self.filename)
                encrypted = _dpapi(cookie.encode('utf-8'), True)
                record = dict(version=1, scheme='dpapi-current-user',
                              ciphertext=base64.b64encode(encrypted).decode('ascii'),
                              updated_at=datetime.now(timezone.utc).isoformat())
                path.parent.mkdir(parents=True, exist_ok=True)
                handle = tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent,
                                                     suffix='.tmp', delete=False)
                temporary = Path(handle.name)
                try:
                    with handle:
                        json.dump(record, handle)
                        handle.flush()
                        os.fsync(handle.fileno())
                    temporary.replace(path)
                finally:
                    temporary.unlink(missing_ok=True)
            except Exception:
                raise OSError('Unable to save credential') from None

    def clear(self):
        with _lock:
            try:
                _credential_path(self.filename).unlink(missing_ok=True)
            except Exception:
                raise OSError('Unable to clear credential') from None


class QuarkCredentialStore(DPAPICredentialStore):
    filename = 'quark-auth.json'


class HiFiNiCredentialStore(DPAPICredentialStore):
    filename = 'hifini-auth.json'


class WebDAVCredentialStore(DPAPICredentialStore):
    filename = 'webdav-auth.json'

    def get_config(self):
        raw, updated = self._read()
        if not raw:
            return None, None
        try:
            cfg = json.loads(raw)
            if isinstance(cfg, dict) and isinstance(cfg.get('url'), str):
                return cfg, updated
        except Exception:
            pass
        return None, None

    def save_config(self, cfg):
        if not isinstance(cfg, dict):
            raise ValueError('Invalid WebDAV config')
        self.save_cookie(json.dumps(cfg, ensure_ascii=False, separators=(',', ':')))
