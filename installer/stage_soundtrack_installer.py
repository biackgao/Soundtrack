from difflib import SequenceMatcher
from hashlib import sha256
from importlib.metadata import distributions
import json
from pathlib import Path
import shutil


workspace = Path(__file__).resolve().parent
source = Path('D:/musical')
installer = workspace / 'soundtrack-installer'
payload = installer / 'payload-share'
runtime = payload / 'runtime'
vendor = runtime / 'Lib' / 'site-packages'
installed = source / '.venv' / 'Lib' / 'site-packages'


def copy(source_file, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source_file, destination)


def stage_dependencies():
    excluded = {'musicdl', 'pip', 'pyqt5', 'pyqt5-qt5', 'pyqt5-sip'}
    count = 0
    for dependency in distributions(path=[str(installed)]):
        name = dependency.metadata['Name'].lower().replace('_', '-')
        if name in excluded:
            continue
        count += 1
        for entry in dependency.files or ():
            relative = Path(entry)
            if ('..' in relative.parts or '__pycache__' in relative.parts or
                    relative.name in {'direct_url.json', 'REQUESTED'} or relative.suffix == '.pyc'):
                continue
            origin = Path(dependency.locate_file(entry))
            if origin.is_file() and origin.resolve().is_relative_to(installed.resolve()):
                copy(origin, vendor / relative)
    for entry in (source / '.venv' / 'lx_engine').rglob('*'):
        if not entry.is_file():
            continue
        relative = entry.relative_to(source / '.venv' / 'lx_engine')
        if ('..' in relative.parts or '__pycache__' in relative.parts or
                relative.name in {'direct_url.json', 'REQUESTED'} or relative.suffix == '.pyc'):
            continue
        copy(entry, vendor / relative)
    # Embedded Python only searches the paths listed here, including the app modules above runtime/.
    (runtime / 'python312._pth').write_text('python312.zip\n.\nLib\\site-packages\n..\nimport site\n', encoding='ascii')
    return count


def stage_player():
    build = workspace / 'soundtrack-desktop-build'
    copy(build / '声轨-release.exe', payload / '声轨.exe')
    for name in ('声轨.exe.config', 'WebView2Loader.dll'):
        copy(source / name, payload / name)
    for name in ('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'LICENSE.txt'):
        copy(source / 'soundtrack-runtime' / name, payload / 'soundtrack-runtime' / name)
    copy(workspace / 'soundtrack_launcher.py', payload / 'soundtrack_launcher.py')
    for name in ('soundtrack_playlist_import.py', 'soundtrack_local_library.py',
                 'soundtrack_backup.py', 'soundtrack_charts.py', 'soundtrack_secrets.py',
                 'soundtrack_fonts.py', 'soundtrack_comments.py', 'soundtrack_hifini.py',
                 'soundtrack_personal.py', 'soundtrack_acoustic.py', 'soundtrack_local_meta.py',
                 'soundtrack_catalog.py', 'soundtrack_webdav.py', 'soundtrack_subsonic.py', 'soundtrack_lx.py', 'lx_sources.json'):
        copy(workspace / name, payload / name)
    for rel in ('ffmpeg.exe', 'FFMPEG-LICENSE.txt', 'node/node.exe', 'node/LICENSE.txt',
                'N_m3u8DL-RE.exe', 'mp4decrypt.exe', 'amdecrypt.exe', 'Bento4-LICENSE.txt'):
        tool_file = source / 'tools' / rel
        if not tool_file.is_file():
            raise FileNotFoundError(f'Missing required media tool asset: {tool_file}')
        copy(tool_file, payload / 'tools' / rel)
    static = workspace / 'soundtrack-expanded-ui'
    for name in ('library.js', 'lyrics.js', 'vinyl-stage.js', 'pv-gpu.js', 'pv-stage.js', 'playlists.js', 'recordings.js', 'local-library.js',
                 'library-backup.js', 'recommendations.js', 'audio-tools.js', 'catalog.js', 'stats.js',
                 'webdav.js', 'fonts.js', 'comments.js',
                 'desktop-lyrics.html', 'desktop-lyrics.js', 'desktop-lyrics.css',
                 'playlist-covers.png', 'vendor/pixi.min.js', 'vendor/PIXI-LICENSE.txt'):
        copy(static / name, payload / 'soundtrack-ui' / name)
    materializer = payload / 'setup'
    copy(workspace / 'materialize_soundtrack_components.py', materializer / 'materialize_soundtrack_components.py')
    commit = 'e204b2e2c3592d577b8e8443a407a2819dc07882'
    upstream = f'https://raw.githubusercontent.com/CharlesPikachu/musicdl/{commit}/examples/claudeai-modern-web-music-player/'
    reference = installer / 'upstream-verified'
    expected = {
        'app.py': 'ca391ebdfc63afbd99c8358e40fa99158e8a7ad554d8760ca1a112f895a69a48',
        'app.js': '2952c610f89498fb09eab50df9bba81874f118b0bffdb860e71f54ba5b96a9be',
        'index.html': '11f603ed8ec199b81690190c5300045766aec7057277bba59b029ae82f23d2f0',
        'style.css': '54d597016c50c716f1ebedc2c0080827077a737ecdc4661348c9ed26052b28f4',
    }
    manifest = {
        'wheel': {
            'url': 'https://files.pythonhosted.org/packages/86/51/6cbbe8969fb6483201983abb9dbe2af8c956718c6107b055330cc151e17e/musicdl-2.14.2-py3-none-any.whl',
            'sha256': 'cc373ca485d03271f0960eeb5ff99102c6008121fd670497e2d87589ac583838',
        },
        'files': [],
    }
    for name, checksum in expected.items():
        data = (reference / name).read_bytes()
        if sha256(data).hexdigest() != checksum:
            raise ValueError(f'Upstream asset changed: {name}')
        asset = dict(sha256=checksum, url=upstream + ('static/' if name != 'app.py' else '') + name)
        if name == 'app.py':
            asset['path'] = 'source/examples/claudeai-modern-web-music-player/app.py'
        else:
            asset['path'] = 'soundtrack-ui/' + name
            original = data.decode('utf-8').splitlines(keepends=True)
            updated = (static / name).read_bytes().decode('utf-8').splitlines(keepends=True)
            indices = {line: index for index, line in enumerate(original)}
            asset['edits'] = [[start, stop, [indices.get(line, line) for line in updated[after_start:after_stop]]]
                              for op, start, stop, after_start, after_stop in
                              SequenceMatcher(None, original, updated, autojunk=False).get_opcodes() if op != 'equal']
            asset['result'] = sha256((static / name).read_bytes()).hexdigest()
        manifest['files'].append(asset)
    (materializer / 'components.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
    copy(source / 'source' / 'LICENSE', payload / 'licenses' / 'musicdl-LICENSE.txt')
    copy(workspace / 'soundtrack_distribution_notices.txt', payload / 'NOTICES.txt')


def verify_clean_payload():
    required = (
        '声轨.exe', 'soundtrack_launcher.py', 'soundtrack_secrets.py',
        'soundtrack_charts.py', 'soundtrack_backup.py', 'soundtrack_local_library.py',
        'soundtrack_playlist_import.py', 'soundtrack_fonts.py', 'soundtrack_comments.py',
        'soundtrack_hifini.py', 'soundtrack_personal.py', 'soundtrack_acoustic.py',
        'soundtrack_local_meta.py', 'soundtrack_catalog.py', 'soundtrack_webdav.py', 'soundtrack_subsonic.py', 'soundtrack_lx.py', 'lx_sources.json',
        'runtime/Lib/site-packages/_quickjs.pyd', 'runtime/Lib/site-packages/quickjs/__init__.py',
        'soundtrack-ui/fonts.js', 'soundtrack-ui/comments.js', 'soundtrack-ui/audio-tools.js',
        'soundtrack-ui/catalog.js', 'soundtrack-ui/stats.js', 'soundtrack-ui/webdav.js', 'soundtrack-ui/vinyl-stage.js', 'soundtrack-ui/pv-gpu.js', 'soundtrack-ui/pv-stage.js', 'soundtrack-ui/vendor/pixi.min.js', 'soundtrack-ui/desktop-lyrics.js',
        'tools/ffmpeg.exe', 'tools/FFMPEG-LICENSE.txt',
        'tools/node/node.exe', 'tools/node/LICENSE.txt',
        'tools/N_m3u8DL-RE.exe', 'tools/mp4decrypt.exe', 'tools/amdecrypt.exe', 'tools/Bento4-LICENSE.txt',
        'setup/components.json', 'setup/materialize_soundtrack_components.py', 'NOTICES.txt',
    )
    for rel in required:
        if not (payload / rel).is_file():
            raise RuntimeError(f'Missing required staged file: {rel}')
    forbidden_anywhere = {
        'quark-auth.json', 'hifini-auth.json', 'webdav-auth.json',
        'acoustic.sqlite3', 'local-meta.sqlite3', 'subsonic-library.json',
        'portable-data.flag', 'netease-imported-ids.json',
        'local-library', 'locallibrary', 'audio-cache', 'audiocache',
        'musicdl_outputs', '三体工作区', '.venv', '__pycache__',
    }
    forbidden_top = {
        'secrets', 'downloads', 'data', 'fonts', 'temp', 'webview2',
    }
    for entry in payload.rglob('*'):
        rel_parts = [p.casefold() for p in entry.relative_to(payload).parts]
        if rel_parts and (rel_parts[0] in forbidden_top or any(part in forbidden_anywhere for part in rel_parts)):
            raise RuntimeError(f'Forbidden user/secret path found in payload: {entry}')


if __name__ == '__main__':
    if not (runtime / 'python.exe').is_file():
        raise SystemExit('Extract the official Python embed archive into payload-share/runtime first')
    dependencies = stage_dependencies()
    stage_player()
    verify_clean_payload()
    size = sum(file.stat().st_size for file in payload.rglob('*') if file.is_file())
    print(f'Staged {dependencies} Python packages; {size / (1024 ** 2):.1f} MiB before compression.')
