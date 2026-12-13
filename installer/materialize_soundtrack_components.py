from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import ssl
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, getproxies, urlopen
from zipfile import ZipFile

import certifi


def _host_label(url):
    host = (urlsplit(url).hostname or '').lower()
    if 'github' in host:
        return f'GitHub ({host})'
    if 'pythonhosted' in host or 'pypi' in host:
        return f'PyPI ({host})'
    return host or 'upstream'


def download(asset):
    tls = ssl.create_default_context(cafile=certifi.where())
    req = Request(asset['url'], headers={'User-Agent': 'Soundtrack-Setup/1.5.0'})
    last_error = None
    for attempt in range(4):
        try:
            with urlopen(req, context=tls, timeout=25) as response:
                data = response.read(30_000_001)
            if len(data) > 30_000_000 or sha256(data).hexdigest() != asset['sha256']:
                raise ValueError('Upstream component checksum mismatch')
            return data
        except (HTTPError, URLError, OSError, TimeoutError, ValueError) as error:
            last_error = error
            if isinstance(error, HTTPError) and error.code in (400, 401, 403, 404):
                break
            if attempt < 3:
                time.sleep(2 ** attempt)
    proxy_state = '已检测到系统代理' if getproxies() else '未检测到系统代理（直连）'
    raise RuntimeError(
        f'无法从 {_host_label(asset["url"])} 下载组件（已重试 4 次，{proxy_state}）：{type(last_error).__name__}'
    ) from None


def write(root, relative, data):
    target = root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)


def apply_changes(asset, data):
    if 'edits' not in asset:
        return data
    source = data.decode('utf-8').splitlines(keepends=True)
    composed = []
    cursor = 0
    for start, stop, replacement in asset['edits']:
        composed.extend(source[cursor:start])
        composed.extend(source[line] if isinstance(line, int) else line for line in replacement)
        cursor = stop
    composed.extend(source[cursor:])
    output = ''.join(composed).encode('utf-8')
    if sha256(output).hexdigest() != asset['result']:
        raise ValueError('Generated player asset checksum mismatch')
    return output


def install(root):
    manifest = json.loads((Path(__file__).resolve().parent / 'components.json').read_text(encoding='utf-8'))
    items = [manifest['wheel'], *manifest['files']]
    with ThreadPoolExecutor(max_workers=5) as pool:
        wheel, *files = pool.map(download, items)
    assets = [(asset['path'], apply_changes(asset, data)) for asset, data in zip(manifest['files'], files)]
    vendor = root / 'runtime' / 'Lib' / 'site-packages'
    with ZipFile(BytesIO(wheel)) as archive:
        for item in archive.infolist():
            if item.is_dir():
                continue
            relative = PurePosixPath(item.filename)
            if relative.is_absolute() or '..' in relative.parts or '\\' in item.filename or relative.parts[0] not in {
                'musicdl', 'musicdl-2.14.2.dist-info'
            }:
                raise ValueError('Unexpected path in upstream musicdl archive')
            write(vendor, Path(*relative.parts), archive.read(item))
    for path, data in assets:
        write(root, path, data)


if __name__ == '__main__':
    try:
        install(Path(sys.argv[1]).resolve())
    except Exception as error:
        Path(sys.argv[2]).write_text(f'{type(error).__name__}: {error}', encoding='utf-8')
        sys.exit(1)
