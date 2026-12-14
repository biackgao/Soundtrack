import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import copy
from datetime import datetime, timezone
from hashlib import sha256
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter
from contextlib import suppress
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from types import FunctionType
from urllib.parse import urljoin, urlsplit
import logging
import webbrowser

from flask import Response, jsonify, request, send_file
from musicdl.musicdl import MusicClient, MusicClientBuilder
from requests import get as fetch_audio, RequestException
from requests.exceptions import Timeout, ConnectionError as NetworkError
from werkzeug.serving import make_server

from soundtrack_backup import configure_backup
from soundtrack_secrets import QuarkCredentialStore, HiFiNiCredentialStore, resolve_portable_data_dir
from soundtrack_hifini import (HIFINI_SOURCE_ID, HiFiNiClient, hifini_connection_status,
                              valid_thread_url, open_media, refresh_public_audio)
from soundtrack_charts import configure_charts, probe_chart, probe_endpoint, probe_result
from soundtrack_local_library import configure_local_library, local_request
from soundtrack_comments import configure_comments
from soundtrack_webdav import configure_webdav
from soundtrack_subsonic import configure_subsonic
from soundtrack_playlist_import import PlaylistImportError, import_playlist, netease_playlist_tracks


SOURCE_GROUPS = {
    '华语平台': {
        'Migu': '咪咕音乐', 'Netease': '网易云音乐', 'Kuwo': '酷我音乐', 'QQ': 'QQ音乐',
        'Bilibili': 'Bilibili', 'Bodian': '波点音乐', 'FiveSing': '5SING', 'Kugou': '酷狗音乐',
        'MOOV': '摩音符', 'Qianqian': '千千音乐', 'Soda': '汽水音乐', 'StreetVoice': '街声',
    },
    '全球与独立音乐': {
        'Apple': 'Apple Music', 'Audius': 'Audius', 'CCMixter': 'ccMixter', 'Deezer': 'Deezer',
        'FMA': '自由音乐网', 'Jamendo': 'Jamendo', 'Joox': 'JOOX', 'JioSaavn': 'JioSaavn',
        'OpenGameArt': 'OpenGameArt', 'Qobuz': 'Qobuz', 'SoundCloud': 'SoundCloud',
        'Spotify': 'Spotify', 'Suno': 'Suno', 'TIDAL': 'TIDAL', 'WikimediaCommons': '维基共享音频',
        'YouTube': 'YouTube Music',
    },
    '播客与有声内容': {
        'ITunes': '苹果播客', 'Lizhi': '荔枝 FM', 'LRTS': '懒人听书',
        'Qingting': '蜻蜓 FM', 'Ximalaya': '喜马拉雅',
    },
    '聚合音源': {
        'GDStudio': 'GD 音乐台', 'JBSou': '煎饼搜', 'MP3Juice': 'MP3 Juice',
        'MyFreeMP3': 'MyFreeMP3', 'TuneHub': 'TuneHub', 'XiaoBai': '小白音乐',
    },
    '第三方站点': {
        'Buguyy': '布谷音乐', 'Fangpi': '放屁音乐', 'FiveSong': '5Song', 'Gequbao': '歌曲宝',
        'Gequhai': '歌曲海', 'Gequke': '歌曲客', 'HTQYY': '好听轻音乐', 'Heishan': '黑山音乐',
        'KKWS': '开开无损音乐', 'Leedodo': '乐多多轻音乐', 'Mitu': '米兔音乐', 'MGMP3': '木瓜音乐',
        'Sgogo': '搜歌网', 'TwoT58': '爱听音乐网', 'Xiageba': '下歌吧', 'XMFWAV': '小蜜蜂音乐网',
        'Yinyuedao': '音乐岛', 'Yinyueku': '音乐库',
    },
}
SOURCE_NOTES = {
    'AppleMusicClient': '仅使用平台提供的公开试听。',
    'DeezerMusicClient': '上游搜索可能弹出第三方授权页，当前未启用。',
    'QobuzMusicClient': '上游搜索会尝试内置的共享账户，当前未启用。',
    'MOOVMusicClient': '部分结果需要平台授权或额外的流媒体处理。',
    'TIDALMusicClient': '上游连接器需要已授权的 TIDAL 会话，当前未启用。',
}
QUARK_SOURCES = {'FiveSongMusicClient', 'HeishanMusicClient', 'XiagebaMusicClient'}
QUARK_PARSER_SOURCES = QUARK_SOURCES | {
    name + 'MusicClient' for name in ('Buguyy', 'Fangpi', 'Gequbao', 'Gequhai', 'Gequke',
                                      'MGMP3', 'Mitu', 'MyFreeMP3', 'Sgogo', 'XMFWAV', 'Yinyuedao')
}
DISABLED_SOURCES = {
    'DeezerMusicClient', 'QobuzMusicClient', 'TIDALMusicClient',
    'MOOVMusicClient', 'XiaoBaiMusicClient', 'MGMP3MusicClient',
    'BuguyyMusicClient', 'KKWSMusicClient', 'SgogoMusicClient',
    'XMFWAVMusicClient', 'YinyuedaoMusicClient', 'CCMixterMusicClient',
}

# Fixed public endpoints only. Never initialize a search client or use playback credentials.
PROBE_HOSTS = {
    'HiFiNi': 'www.hifini.com.cn',
    'Migu': 'music.migu.cn', 'QQ': 'y.qq.com', 'Netease': 'music.163.com',
    'Kuwo': 'www.kuwo.cn', 'Kugou': 'www.kugou.com', 'Bilibili': 'www.bilibili.com',
    'Bodian': 'http://mlyric.kuwo.cn/mobi.s', 'FiveSing': '5sing.kugou.com', 'MOOV': 'moov.hk',
    'Qianqian': 'music.91q.com', 'Soda': 'www.douyin.com/qishui', 'StreetVoice': 'streetvoice.com',
    'Apple': 'music.apple.com', 'Audius': 'audius.co', 'CCMixter': 'ccmixter.org',
    'FMA': 'freemusicarchive.org', 'Jamendo': 'www.jamendo.com', 'Joox': 'www.joox.com',
    'JioSaavn': 'www.jiosaavn.com', 'SoundCloud': 'soundcloud.com', 'Spotify': 'open.spotify.com',
    'Suno': 'suno.com', 'WikimediaCommons': 'https://commons.wikimedia.org/wiki/Main_Page',
    'YouTube': 'music.youtube.com', 'ITunes': 'podcasts.apple.com', 'Lizhi': 'www.lizhi.fm',
    'LRTS': 'www.lrts.me', 'Qingting': 'www.qingting.fm', 'Ximalaya': 'www.ximalaya.com',
    'OpenGameArt': 'opengameart.org', 'GDStudio': 'music.gdstudio.xyz',
    'Buguyy': 'buguyy.top', 'Fangpi': 'www.fangpiw.com', 'FiveSong': 'www.5song.xyz',
    'Gequbao': 'www.gequbao.com', 'Gequhai': 'www.gequhai.com', 'Gequke': 'www.gequke.com',
    'HTQYY': 'http://www.htqyy.com/', 'Heishan': 'www.163cn.cc', 'JBSou': 'www.jbsou.cn',
    'KKWS': 'www.kkws.cc', 'Leedodo': 'music.leedodo.com', 'MGMP3': 'www.mgmp3.top',
    'MP3Juice': 'mp3juice.sc', 'Mitu': 'www.qqmp3.vip', 'MyFreeMP3': 'www.myfreemp3.com.cn',
    'Sgogo': 'www.sgogo.com', 'TuneHub': 'tunehub.sayqz.com', 'TwoT58': 'www.2t58.com',
    'XMFWAV': 'www.xmfwav.com', 'Xiageba': 'xiageba.liumingye.cn', 'XiaoBai': 'music.90svip.cn',
    'Yinyuedao': '1mp3.top', 'Yinyueku': 'yinyueku.cn',
}
CHART_LABELS = {'western': 'QQ 音乐欧美榜', 'chinese': '腾讯音乐由你榜日榜', 'global': 'Billboard Global 200'}
MAX_PROBE_SOURCES = 8


CREATE_NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


MEDIA_TOOLS = {'m3u8dl': 'N_m3u8DL-RE', 'mp4decrypt': 'mp4decrypt', 'amdecrypt': 'amdecrypt'}


def configure_media_tools(root):
    folder = Path(root).resolve() / 'tools'
    if folder.is_dir():
        parts = os.environ.get('PATH', '').split(os.pathsep)
        os.environ['PATH'] = os.pathsep.join([str(folder)] + [p for p in parts if p and Path(p) != folder])


def configure_node(root):
    # Restrict PATH changes to this process and its children.
    folder = Path(root).resolve() / 'tools' / 'node'
    if (folder / 'node.exe').is_file():
        parts = os.environ.get('PATH', '').split(os.pathsep)
        os.environ['PATH'] = os.pathsep.join([str(folder)] + [p for p in parts if p and Path(p) != folder])


def node_status(root):
    path = shutil.which('node') or shutil.which('nodejs')
    version = None
    bundled = False
    if path:
        try:
            bundled = Path(path).resolve() == (root / 'tools' / 'node' / 'node.exe').resolve()
            result = subprocess.run([path, '--version'], stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    encoding='ascii', errors='replace', timeout=2,
                                    creationflags=CREATE_NO_WINDOW, check=True)
            match = re.fullmatch(r'v(\d{1,4}\.\d{1,4}\.\d{1,4})', result.stdout.strip())
            if match:
                version = match[1]
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return dict(node_available=bool(version and int(version.split('.')[0]) >= 20),
                node_version=version, node_bundled=bundled)


def locate_ffmpeg(root):
    tools = Path(root).absolute() / 'tools'
    for candidate in (os.environ.get('SOUNDTRACK_FFMPEG_PATH', ''), tools / 'ffmpeg.exe', None):
        try:
            if candidate is None:
                candidate = shutil.which('ffmpeg')
            if not candidate:
                continue
            path = Path(candidate).absolute()
            if not path.is_file():
                continue
            if path.parent == tools and os.pathsep not in str(tools):
                parts = os.environ.get('PATH', '').split(os.pathsep)
                os.environ['PATH'] = os.pathsep.join(
                    [str(tools)] + [p for p in parts if p and Path(p) != tools])
            return str(path)
        except (OSError, ValueError):
            continue
    return None


def _probe_ffmpeg(path):
    version = None
    if path:
        try:
            result = subprocess.run([path, '-version'], stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    encoding='utf-8', errors='replace', timeout=3,
                                    creationflags=CREATE_NO_WINDOW, check=True)
            match = re.match(r'ffmpeg version [nN]?([0-9]+(?:\.[0-9]+){0,5})(?=[\s+-]|$)', result.stdout)
            if match and len(match[1]) <= 48:
                version = match[1]
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return dict(ffmpeg_available=version is not None, ffmpeg_version=version)


def ffmpeg_status(root):
    return _probe_ffmpeg(locate_ffmpeg(root))


def component_versions(*, diagnostics=False, ffmpeg=None):
    root = Path(__file__).resolve().parent
    if ffmpeg is None:
        ffmpeg = ffmpeg_status(root)
    try:
        from importlib.metadata import version
        musicdl_version = version('musicdl')
    except Exception:
        musicdl_version = getattr(sys.modules.get('musicdl'), '__version__', None)
    if not isinstance(musicdl_version, str) or '/' in musicdl_version or '\\' in musicdl_version:
        musicdl_version = None
    elif diagnostics and not (len(musicdl_version) <= 48 and
                            re.fullmatch(r'\d+(?:\.\d+){0,5}(?:(?:a|b|rc|\.post|\.dev)\d+)?', musicdl_version)):
        musicdl_version = None
    return dict(**node_status(root),
                **{key + '_available': bool(shutil.which(name)) for key, name in MEDIA_TOOLS.items()},
                core_version='1.8.0', expected_ui_version='1.8.0',
                data_mode='portable' if resolve_portable_data_dir(root) is not None else 'standard',
                expected_shell_versions=['1.7.0.0', '1.8.0.0'],
                python_version=sys.version.split()[0], musicdl_version=musicdl_version,
                ffmpeg_available=ffmpeg['ffmpeg_available'], ffmpeg_version=ffmpeg['ffmpeg_version'])


def configure_diagnostics(player, catalog, featured):
    busy = threading.Lock()

    def check_one(job):
        key, label, host = job
        try:
            if key in CHART_LABELS:
                result = probe_chart(key, timeout=(3, 6))
            elif host:
                target = host if host.lower().startswith(('http://', 'https://')) else f'https://{host}/'
                result = probe_endpoint(target, timeout=(3, 6), max_redirects=3)
            else:
                result = probe_result()
            status, error = result['status'], result['error_category']
            duration = result['duration_ms']
            if (status not in {'available', 'timeout', 'upstream_error', 'offline', 'unchecked'}
                    or error not in {'', 'timeout', 'network_offline', 'http_status', 'rate_limited',
                                     'waf_blocked', 'parse_error', 'unknown'}
                    or type(duration) is not int or duration < 0):
                raise ValueError
            checked = datetime.fromisoformat(result['checked_at'].replace('Z', '+00:00'))
            if checked.tzinfo is None:
                raise ValueError
            return dict(id=key, label=label, status=status, checked_at=checked.astimezone(timezone.utc).isoformat(),
                        duration_ms=duration, error_category=error)
        except Exception:
            return dict(id=key, label=label, **probe_result('upstream_error', 'unknown'))

    @player.app.post('/api/diagnostics/check')
    def diagnostics_check():
        local_request()
        if request.headers.get('Origin') != request.host_url.rstrip('/'):
            return jsonify(error='forbidden'), 403
        if (request.content_length or 0) > 16384:
            return jsonify(error='invalid_request'), 413
        data = request.get_json(silent=True) if request.get_data() else {}
        if not isinstance(data, dict) or data.keys() - {'sources', 'charts'} or any(
                not isinstance(items, list) or any(not isinstance(key, str) for key in items)
                for items in data.values()):
            return jsonify(error='invalid_request'), 400
        jobs = []
        count = 0
        supported = player.SUPPORTED_SOURCES
        defaults = [key for key, info in supported.items() if info['default'] or key in featured]
        for key in dict.fromkeys(data.get('sources', defaults)):
            if key not in supported or not re.fullmatch(r'[A-Za-z0-9_]{1,48}MusicClient', key):
                continue
            info = supported[key]
            host = None
            if count < MAX_PROBE_SOURCES:
                host = PROBE_HOSTS.get(info['short'])
                count += bool(host)
            jobs.append((key, info['label'], host))
        split = len(jobs)
        jobs.extend((key, CHART_LABELS[key], None) for key in dict.fromkeys(data.get('charts', list(CHART_LABELS)))
                    if key in CHART_LABELS)
        if not busy.acquire(blocking=False):
            return jsonify(error='busy'), 429
        try:
            with ThreadPoolExecutor(max_workers=3) as pool:
                results = list(pool.map(check_one, jobs))
            return jsonify(components=component_versions(diagnostics=True, ffmpeg=player.ffmpeg_status()),
                           sources=results[:split], charts=results[split:])
        finally:
            busy.release()


def quark_connection_status(cookie):
    if not cookie:
        return 'unbound'
    try:
        response = fetch_audio('https://pan.quark.cn/account/info', headers={'Cookie': cookie},
                               timeout=(4, 8), allow_redirects=False)
        if response.status_code in (401, 403):
            return 'invalid'
        if response.status_code != 200:
            return 'upstream_error'
        payload = response.json()
        if not isinstance(payload, dict):
            return 'upstream_error'
        code = payload.get('code')
        if str(code) in ('401', '403', '41001') or payload.get('status') in (401, 403):
            return 'invalid'
        if str(code) not in ('0', '200', 'None') or 'data' not in payload:
            return 'upstream_error'
        account = payload['data']
        if isinstance(account, dict) and (account.get('user_id') or account.get('uid')):
            return 'valid'
        return 'invalid'
    except Timeout:
        return 'timeout'
    except NetworkError:
        return 'offline'
    except Exception:
        return 'upstream_error'


def configure_sources(player):
    registered = MusicClientBuilder.REGISTERED_MODULES
    featured = set(player.SOURCE_ORDER)
    catalog = {}
    for category, sources in SOURCE_GROUPS.items():
        for short, label in sources.items():
            source = f'{short}MusicClient'
            if source in registered:
                catalog[source] = dict(id=source, short=short, label=label, category=category)
    for source in sorted(registered.keys() - catalog.keys()):
        short = source.removesuffix('MusicClient')
        catalog[source] = dict(id=source, short=short, label=short, category='其他音源')

    try:
        from soundtrack_lx import CATALOG, LXClient
    except (ImportError, OSError, ValueError):
        player.app.logger.warning("LX module unavailable")
        CATALOG = {}
    catalog.update(CATALOG)
    catalog[HIFINI_SOURCE_ID] = dict(id=HIFINI_SOURCE_ID, short='HiFiNi',
                                     label='HiFiNi 音乐磁场', category='华语平台')
    hifini_store = HiFiNiCredentialStore()
    store = QuarkCredentialStore()
    account_lock = threading.RLock()

    class ClientManager:
        def __init__(self):
            self.clients = {}
            self.locks = {source: account_lock if source in QUARK_PARSER_SOURCES else threading.Lock()
                          for source in catalog}
            self.reload_quark()

        def reload_quark(self):
            with account_lock:
                for source in QUARK_PARSER_SOURCES:
                    client = self.clients.pop(source, None)
                    if client is None:
                        continue
                    for name in ('audio_link_tester', 'quark_audio_link_tester', 'quark_parser', None):
                        with suppress(Exception):
                            resource = getattr(client, name, None) if name else client
                            if resource is None:
                                continue
                            with suppress(Exception):
                                resource.session.close()
                            if callable(getattr(resource, 'close', None)):
                                resource.close()
                state = store.status()
                self._publish(state, hifini_store.status())
                return state

        def reload_hifini(self):
            with account_lock:
                state = hifini_store.status()
                self._publish(store.status(), state)
                return state

        def _publish(self, state, hifini):
            player.SUPPORTED_SOURCES = {
                source: {**info, 'default': source == 'MiguMusicClient'}
                for source, info in catalog.items() if source not in DISABLED_SOURCES
                and (state['bound'] or source not in QUARK_SOURCES)
                and (hifini['bound'] or source != HIFINI_SOURCE_ID)
            }
            player.SOURCE_ORDER = list(player.SUPPORTED_SOURCES)

        def client(self, source):
            with self.locks[source]:
                if source not in player.SUPPORTED_SOURCES:
                    raise KeyError(source)
                if source == HIFINI_SOURCE_ID:
                    return HiFiNiClient(hifini_store.get_cookie)
                if source in CATALOG:
                    return LXClient(source)
                if source not in self.clients:
                    limit = player.SEARCH_SIZE_PER_SOURCE
                    page_size = (limit + 1) // 2 if source == 'MiguMusicClient' else limit
                    config = {source: {'search_size_per_source': limit, 'search_size_per_page': page_size,
                                       'disable_print': True}}
                    if source in QUARK_PARSER_SOURCES:
                        cookie = store.get_cookie()
                        if cookie:
                            config[source]['quark_parser_config'] = {'cookies': cookie}
                        elif source in QUARK_SOURCES:
                            raise KeyError(source)
                    try:
                        client = MusicClient(music_sources=[source], init_music_clients_cfg=config)
                    except Exception:
                        raise RuntimeError('Music client initialization failed') from None
                    self.clients[source] = client.music_clients[source]
                return self.clients[source]

    player.MANAGER = ClientManager()
    configure_diagnostics(player, catalog, featured)

    def api_sources():
        supported = player.SUPPORTED_SOURCES
        notes = dict(SOURCE_NOTES, SoundCloudMusicClient=(
            '支持直连音频与公开 HLS 流播放' if player.ffmpeg_status()['ffmpeg_available']
            else '未检测到 FFmpeg，当前仅播放直连音频'))
        return jsonify([
            {**info, 'default': source == 'MiguMusicClient', 'featured': source in featured,
             'available': True, 'note': notes.get(source, '')}
            for source, info in supported.items() if source not in CATALOG or request.args.get("lx") == "1"
        ])

    player.app.view_functions['api_sources'] = api_sources

    @player.app.after_request
    def protect_hifini_response(response):
        if request.path.startswith('/api/account/hifini'):
            response.headers['Cache-Control'] = 'no-store'
        return response

    @player.app.get('/api/account/hifini')
    @player.app.post('/api/account/hifini')
    @player.app.post('/api/account/hifini/test')
    @player.app.post('/api/account/hifini/unbind')
    def hifini_account():
        local_request()
        origin = request.headers.get('Origin')
        if ((request.method == 'POST' or origin is not None) and origin != request.host_url.rstrip('/')
                or request.headers.get('Sec-Fetch-Site') == 'cross-site'):
            return jsonify(error='请求来源无效'), 403
        if request.path.endswith('/test'):
            status = hifini_connection_status(hifini_store.get_cookie())
            return jsonify(ok=status == 'valid', status=status)
        with account_lock:
            if request.method != 'POST':
                state = hifini_store.status()
            else:
                clear = request.path.endswith('/unbind')
                try:
                    if clear:
                        hifini_store.clear()
                    else:
                        body = request.get_json(silent=True, cache=False)
                        hifini_store.save_cookie(body.get('cookie') if isinstance(body, dict) else None)
                    state = player.MANAGER.reload_hifini()
                    if state['bound'] == clear:
                        raise OSError
                except ValueError:
                    return jsonify(error='凭据格式无效'), 400
                except OSError:
                    return jsonify(error='无法更新本机凭据'), 500
            return jsonify(**state, hifini_sources=[HIFINI_SOURCE_ID])

    @player.app.get('/api/account/quark')
    @player.app.post('/api/account/quark')
    @player.app.post('/api/account/quark/test')
    @player.app.post('/api/account/quark/unbind')
    def quark_account():
        local_request()
        origin = request.headers.get('Origin')
        if (request.method == 'POST' or origin is not None) and origin != request.host_url.rstrip('/'):
            return jsonify(error='请求来源无效'), 403
        if request.path.endswith('/test'):
            status = quark_connection_status(store.get_cookie())
            return jsonify(ok=status == 'valid', status=status)
        with account_lock:
            if request.method == 'POST':
                try:
                    if request.path.endswith('/unbind'):
                        store.clear()
                    else:
                        body = request.get_json(silent=True, cache=False)
                        store.save_cookie(body.get('cookie') if isinstance(body, dict) else None)
                except ValueError:
                    return jsonify(error='凭据格式无效'), 400
                except OSError:
                    return jsonify(error='无法更新本机凭据'), 500
                state = player.MANAGER.reload_quark()
                if state['bound'] == request.path.endswith('/unbind'):
                    return jsonify(error='无法确认本机凭据状态'), 500
            else:
                state = store.status()
            result = jsonify(**state, quark_sources=sorted(QUARK_SOURCES))
            result.headers['Cache-Control'] = 'no-store'
            return result


def has_direct_audio(song):
    url = getattr(song, 'download_url', None)
    if not isinstance(url, str) or not url.startswith(('https://', 'http://')):
        return False
    path = urlsplit(url).path.lower()
    return (not path.endswith(('.m3u8', '.mpd')) and (song.protocol or 'HTTP').upper() == 'HTTP'
            and not (song.download_url_status or {}).get('decrypt_keys')
            and not (song.raw_data or {}).get('decryption'))


def _protected_audio(song):
    keys = ('decrypt_keys', 'decryption', 'drm')
    for field in ('download_url_status', 'raw_data'):
        data = getattr(song, field, None) or {}
        if not isinstance(data, dict) or any(data.get(key) for key in keys):
            return True
    return any(getattr(song, key, None) for key in keys)


def has_public_hls_audio(song):
    url = getattr(song, 'download_url', None)
    if (not isinstance(url, str) or not url.lower().startswith(('http://', 'https://'))
            or not url.isprintable() or _protected_audio(song)):
        return False
    try:
        parsed = urlsplit(url)
        return bool(parsed.scheme in ('http', 'https') and parsed.hostname and parsed.username is None
                    and not parsed.path.lower().endswith('.mpd')
                    and (parsed.path.lower().endswith('.m3u8')
                         or str(getattr(song, 'protocol', '')).upper() in ('HLS', 'M3U8')))
    except ValueError:
        return False


def has_playable_audio(song, ffmpeg_ready):
    if _protected_audio(song):
        return False
    try:
        return has_direct_audio(song) or (ffmpeg_ready and has_public_hls_audio(song))
    except ValueError:
        return False


def stream_public_hls(path, entry):
    args = [path, '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'http,https,tcp,tls',
            '-rw_timeout', '10000000']
    for name, value in (entry.get('headers') or {}).items():
        option = {'user-agent': '-user_agent', 'referer': '-referer'}.get(str(name).lower())
        if option and isinstance(value, str):
            value = re.split(r'[\r\n]', value, maxsplit=1)[0].strip()
            if value and value.isprintable():
                args.extend([option, value])
    args.extend(['-f', 'hls', '-i', entry['song_info'].download_url, '-map', '0:a:0',
                 '-vn', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1'])
    try:
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, creationflags=CREATE_NO_WINDOW, bufsize=0)
    except (OSError, ValueError):
        return jsonify(error='无法启动 FFmpeg。'), 502

    def close():
        if process.stdout.closed:
            return
        try:
            if process.poll() is None:
                with suppress(OSError):
                    process.terminate()
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                with suppress(OSError):
                    process.kill()
                process.wait()
        finally:
            process.stdout.close()

    def chunks():
        try:
            yield from iter(lambda: process.stdout.read(32768), b'')
        finally:
            close()

    response = Response(chunks(), mimetype='audio/mpeg', headers={'Cache-Control': 'no-store'})
    response.call_on_close(close)
    return response


def search_recording_metadata(song):
    data = (song.raw_data or {}).get('search')
    if not isinstance(data, dict):
        return {}
    metadata = {}
    for fields in (data, data.get('attributes'), data.get('external_ids'), data.get('externalIds')):
        if not isinstance(fields, dict):
            continue
        isrc = str(fields.get('isrc') or fields.get('ISRC') or '').upper().replace('-', '')
        if re.fullmatch(r'[A-Z]{2}[A-Z0-9]{3}[0-9]{7}', isrc):
            metadata['isrc'] = isrc
            break
    if getattr(song, 'source', '') == 'QQMusicClient':
        song_id = str(data.get('id') or data.get('songid') or '')
        if song_id.isdecimal():
            metadata['qq_song_id'] = song_id
    note = data.get('subtitle')
    if isinstance(note, str) and note.strip():
        metadata['recording_note'] = note[:240]
    published = data.get('time_public') or data.get('publishTime') or data.get('releaseDate')
    if isinstance(published, str) and re.fullmatch(r'(?:19|20)\d{2}(?:[-/]\d{1,2}(?:[-/]\d{1,2})?)?', published):
        metadata['release_year'] = int(published[:4])
    elif isinstance(published, int) and 0 < published < 4_200_000_000_000:
        try:
            timestamp = published / 1000 if published >= 100_000_000_000 else published
            year = datetime.fromtimestamp(timestamp, timezone.utc).year
            if 1900 <= year <= 2100:
                metadata['release_year'] = year
        except (OSError, ValueError):
            pass
    return metadata


CACHE_LIMITS = (256, 512, 1024, 2048)
MIB = 1024 * 1024


def persistent_cache_dir(root):
    override = os.environ.get('SOUNDTRACK_CACHE_DIR')
    if override:
        return Path(override)
    portable_dir = resolve_portable_data_dir(root)
    if portable_dir is not None:
        return portable_dir / 'AudioCache'
    if (root / 'runtime' / 'python.exe').is_file():
        return Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'Soundtrack' / 'AudioCache'
    return root / 'audio-cache'


def _cache_origin(url):
    parts = urlsplit(url)
    if (parts.scheme not in ('http', 'https') or not parts.hostname
            or parts.username is not None or '\\' in url):
        raise ValueError('Invalid audio URL')
    return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == 'https' else 80)


def _fetch_cached_audio(url, headers, cookies):
    origin = _cache_origin(url)
    for hop in range(6):
        response = fetch_audio(url, headers=headers, cookies=cookies, stream=True,
                               timeout=(5, 10), allow_redirects=False)
        if response.status_code not in (301, 302, 303, 307, 308):
            return response
        with response:
            location = response.headers.get('Location')
            if not location or hop == 5:
                raise ValueError('Invalid audio redirect')
            url = urljoin(url, location)
            target = _cache_origin(url)
            if target != origin:
                cookies = {}
                headers = {k: v for k, v in headers.items()
                           if k.lower() in ('accept', 'accept-encoding', 'accept-language', 'user-agent')}
            origin = target


class SessionAudioCache:
    """Serialize publication, reader acquisition and eviction across both stores."""

    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.lock = threading.RLock()
        self.jobs = Queue()
        self.pending = set()
        self.readers = set()
        self.active = Counter()
        self.deferred = set()
        self.clear_generation = 0
        self.enabled = False
        self.max_mb = 512
        self.index = {}
        self.session_index = {}
        self.persistent_dir = None
        self.closed = False
        try:
            self.initialize_disk(Path(__file__).resolve().parent)
        except (OSError, ValueError, RuntimeError):
            self.persistent_dir = None
            self.enabled = False
            self.index.clear()
        self.workers = [threading.Thread(target=self.work, daemon=True)]
        for worker in self.workers:
            worker.start()

    def initialize_disk(self, root):
        folder = persistent_cache_dir(root).absolute()
        local = Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'Soundtrack' / 'LocalLibrary'
        protected = [self.directory, root / 'downloads', root / 'local-library', local]
        portable_dir = resolve_portable_data_dir(root)
        if portable_dir is not None:
            protected.extend(portable_dir / name for name in ('Downloads', 'LocalLibrary', 'Secrets', 'Fonts'))
        for name in ('SOUNDTRACK_DOWNLOAD_DIR', 'SOUNDTRACK_LIBRARY_DIR'):
            if os.environ.get(name):
                protected.append(Path(os.environ[name]))
        if folder.resolve() != folder or folder == root or folder in root.parents:
            return
        for path in protected:
            path = path.resolve()
            if folder == path or folder in path.parents or path in folder.parents:
                return
        self.persistent_dir = folder
        if not folder.exists():
            return
        settings = self.read_json('settings.json')
        self.enabled = settings.get('enabled') is True
        limit = settings.get('max_mb')
        if type(limit) is int and limit in CACHE_LIMITS:
            self.max_mb = limit
        saved = self.read_json('index.json')
        # Only directory entries with our naming scheme can become deletion targets.
        for path in folder.iterdir():
            if not self.regular(path):
                continue
            if path.suffix in ('.part', '.tmp'):
                self.remove(path)
            elif re.fullmatch('[0-9a-f]{64}', path.name):
                item = saved.get(path.name)
                size = path.stat().st_size
                if (self.enabled and size and isinstance(item, dict)
                        and item.get('media_key') == path.name and item.get('size') == size
                        and isinstance(item.get('source'), str)
                        and type(item.get('last_used')) in (int, float)
                        and 0 <= item['last_used'] < float('inf')):
                    self.index[path.name] = dict(media_key=path.name, source=item['source'],
                                                 size=size, last_used=item['last_used'])
                else:
                    self.remove(path)
        self.trim()
        if self.enabled or saved or (folder / 'index.json').exists():
            self.flush_index()

    def safe(self, path):
        return (path.parent in (self.directory, self.persistent_dir)
                and not path.is_symlink() and path.resolve() == path)

    def regular(self, path):
        return self.safe(path) and path.is_file() and path.stat().st_nlink == 1

    def read_json(self, name):
        path = self.persistent_dir / name
        with suppress(OSError, ValueError, RecursionError):
            if self.regular(path):
                data = json.loads(path.read_text(encoding='utf-8'))
                if isinstance(data, dict):
                    return data
        return {}

    def write_json(self, name, data):
        if self.persistent_dir is None:
            raise OSError('Cache directory unavailable')
        path = self.persistent_dir / name
        temp = path.with_suffix('.json.tmp')
        if not self.safe(path) or not self.safe(temp):
            raise OSError('Unsafe cache path')
        path.parent.mkdir(parents=True, exist_ok=True)
        output = temp.open('x', encoding='utf-8')
        try:
            with output:
                json.dump(data, output)
            temp.replace(path)
        finally:
            self.remove(temp)

    def flush_index(self):
        with suppress(OSError):
            self.write_json('index.json', self.index)

    def remove(self, path):
        if not self.active[path]:
            try:
                if self.safe(path):
                    path.unlink(missing_ok=True)
                    self.deferred.discard(path)
                    return
            except OSError:
                pass
        self.deferred.add(path)

    def stores(self):
        if self.enabled and self.persistent_dir:
            yield self.persistent_dir, self.index
        # Streams without stable identifiers or content lengths stay temporary.
        yield self.directory, self.session_index

    def trim(self):
        entries = [(folder / key, index, item) for folder, index in self.stores()
                   for key, item in index.items()]
        used = sum(item['size'] for _, _, item in entries)
        for path, index, item in sorted(entries, key=lambda row: (bool(self.active[row[0]]),
                                                                  row[2]['last_used'])):
            if used <= self.max_mb * MIB:
                break
            used -= index.pop(path.name)['size']
            self.remove(path)

    def invalidate(self, include_session):
        self.clear_generation += 1
        for folder in (self.persistent_dir, self.directory if include_session else None):
            if folder is not None and folder.is_dir() and folder.resolve() == folder:
                for path in folder.iterdir():
                    if re.fullmatch(r'[0-9a-f]{64}(?:\.part)?', path.name) and self.regular(path):
                        self.remove(path)
        self.index.clear()
        if include_session:
            self.session_index.clear()
        if self.persistent_dir and self.persistent_dir.is_dir():
            self.flush_index()

    def status(self):
        with self.lock:
            for path in tuple(self.deferred):
                self.remove(path)
            items = [item for _, index in self.stores() for item in index.values()]
            return dict(enabled=self.enabled, max_mb=self.max_mb,
                        used_bytes=sum(item['size'] for item in items),
                        item_count=len(items), pending_delete_count=len(self.deferred))

    def settings(self, **changes):
        with self.lock:
            if changes:
                enabled = changes.get('enabled', self.enabled)
                limit = changes.get('max_mb', self.max_mb)
                if enabled or self.persistent_dir is not None:
                    self.write_json('settings.json', dict(enabled=enabled, max_mb=limit))
                disabling = self.enabled and not enabled
                self.enabled, self.max_mb = enabled, limit
                if disabling:
                    self.invalidate(False)
                self.trim()
                if enabled:
                    self.flush_index()
            return self.status()

    def clear(self):
        with self.lock:
            self.invalidate(True)
            return self.status()

    def persistent(self, entry):
        song = entry['song_info']
        identifier = getattr(song, 'identifier', None)
        return (entry.get("source") != HIFINI_SOURCE_ID and self.enabled and type(identifier) in (str, int) and bool(str(identifier or '').strip())
                and has_direct_audio(song))

    @staticmethod
    def key(entry):
        song = entry['song_info']
        identity = (entry['source'], getattr(song, 'identifier', None) or song.download_url, song.ext)
        return sha256(repr(identity).encode()).hexdigest()

    def cached_file(self, key):
        for folder, index in self.stores():
            if key not in index:
                continue
            path = folder / key
            with suppress(OSError, RuntimeError):
                if path not in self.deferred and self.regular(path) and path.stat().st_size == index[key]['size']:
                    return path, index
        return None

    def is_cached(self, entry):
        with self.lock:
            return self.cached_file(self.key(entry)) is not None

    def is_pending(self, entry):
        with self.lock:
            return (self.clear_generation, self.key(entry)) in self.pending

    def enqueue(self, entry):
        if entry.get('source') == HIFINI_SOURCE_ID:
            return
        key = self.key(entry)
        with self.lock:
            ticket = (self.clear_generation, key)
            disk = self.persistent(entry)
            if self.closed or ticket in self.pending or self.cached_file(key):
                return
            for folder, index in self.stores():
                if index.pop(key, None):
                    self.remove(folder / key)
                    if index is self.index:
                        self.flush_index()
            self.pending.add(ticket)
            self.jobs.put((ticket, entry, disk))

    def work(self):
        while (job := self.jobs.get()) is not None:
            ticket = None
            try:
                ticket, entry, disk = job
                generation, key = ticket
                with self.lock:
                    if self.closed:
                        return
                    if generation != self.clear_generation:
                        continue
                self.save(entry, generation, key, disk)
            except Exception as exc:
                logging.getLogger(__name__).warning('Audio cache task failed (%s)', type(exc).__name__)
            finally:
                with self.lock, suppress(TypeError):
                    self.pending.discard(ticket)
                self.jobs.task_done()

    def save(self, entry, generation, key, disk):
        if entry.get('source') == HIFINI_SOURCE_ID:
            return
        headers = {name: value for name, value in entry['headers'].items()
                   if name.lower() not in ('range', 'accept-encoding')}
        headers['Accept-Encoding'] = 'identity'
        with _fetch_cached_audio(entry['song_info'].download_url, headers, entry['cookies']) as incoming:
            content_type = incoming.headers.get('Content-Type', '').lower()
            if incoming.status_code != 200 or content_type.startswith(('text/', 'application/json')):
                return
            expected = incoming.headers.get('Content-Length', '')
            length = int(expected) if expected.isdecimal() else None
            with self.lock:
                if self.closed or generation != self.clear_generation:
                    return
                disk = disk and self.enabled and length is not None
                path = (self.persistent_dir if disk else self.directory) / key
                partial = path.with_suffix('.part')
                if (path in self.deferred or self.active[path] or not self.safe(path)
                        or not self.safe(partial) or path.exists()):
                    return
                if length is not None and (not length or length > self.max_mb * MIB
                                           or shutil.disk_usage(path.parent).free < length + 64 * MIB):
                    return
            written = 0
            try:
                for chunk in incoming.iter_content(chunk_size=256 * 1024):
                    # Keep Windows handles closed while waiting for the network.
                    with self.lock:
                        if self.closed or generation != self.clear_generation:
                            return
                        if length is not None and written + len(chunk) > length:
                            return
                        if written + len(chunk) > self.max_mb * MIB:
                            return
                        if not self.safe(partial) or (written and not self.regular(partial)):
                            return
                        with partial.open('ab' if written else 'xb') as output:
                            written += output.write(chunk)
                with self.lock:
                    if (self.closed or generation != self.clear_generation or not written
                            or (length is not None and length != written) or not self.regular(partial)
                            or partial.stat().st_size != written or not self.safe(path)
                            or written > self.max_mb * MIB):
                        return
                    partial.replace(path)
                    index = self.index if disk else self.session_index
                    index[key] = dict(media_key=key, source=entry['source'],
                                      size=written, last_used=time.time())
                    self.trim()
                    if self.enabled:
                        self.flush_index()
            finally:
                with self.lock:
                    if not self.closed:
                        self.remove(partial)

    def serve(self, entry, mime):
        key = self.key(entry)
        with self.lock:
            if self.closed:
                return None
            hit = self.cached_file(key)
            if not hit:
                return None
            path, index = hit
            size = index[key]['size']
            try:
                reader = path.open('rb')
            except OSError:
                return None
            self.readers.add(reader)
            self.active[path] += 1
            index[key]['last_used'] = time.time()
            if index is self.index:
                self.flush_index()
        try:
            response = send_file(reader, mimetype=mime, conditional=False)
            response.content_length = size
            response.make_conditional(request, accept_ranges=True, complete_length=size)
            response.headers['Cache-Control'] = 'no-store'
            response.direct_passthrough = False
            response.call_on_close(lambda: self.release(reader))
            return response
        except Exception:
            self.release(reader)
            raise

    def release(self, reader):
        with self.lock:
            if reader not in self.readers:
                return
            reader.close()
            self.readers.discard(reader)
            path = Path(reader.name)
            self.active[path] -= 1
            if not self.active[path]:
                del self.active[path]
                if path in self.deferred:
                    self.remove(path)
                if path.parent == self.persistent_dir:
                    count = len(self.index)
                    self.trim()
                    if count != len(self.index):
                        self.flush_index()

    def close(self):
        with self.lock:
            self.closed = True
            for reader in self.readers:
                reader.close()
            self.readers.clear()
            self.active.clear()
            for path in tuple(self.deferred):
                self.remove(path)
            if self.persistent_dir:
                for _, key in self.pending:
                    self.remove(self.persistent_dir / (key + '.part'))
            for _ in self.workers:
                self.jobs.put(None)


def hifini_cover(song):
    if not song.cover_url:
        return '', 404
    try:
        incoming = open_media(song.cover_url)
        try:
            if incoming.status != 200:
                return '', 404
            data = incoming.read(4194305)
        finally:
            incoming.close()
        if len(data) > 4194304:
            return '', 413
        if data.startswith(b'\xff\xd8\xff'):
            mime = 'image/jpeg'
        elif data.startswith(b'\x89PNG\r\n\x1a\n'):
            mime = 'image/png'
        elif data.startswith(b'RIFF') and data[8:12] == b'WEBP':
            mime = 'image/webp'
        else:
            return '', 415
        return Response(data, mimetype=mime, headers={'X-Content-Type-Options': 'nosniff'})
    except Exception:
        return '', 502


def stream_hifini(song):
    byte_range = request.headers.get('Range', '')
    if byte_range and not re.fullmatch(r'bytes=(?:[0-9]+-[0-9]*|-[0-9]+)', byte_range):
        return '', 416
    incoming = None
    try:
        incoming = open_media(song.download_url, byte_range)
        if incoming.status in (401, 403, 404, 410):
            incoming.close()
            refreshed = refresh_public_audio(song.identifier)
            if not refreshed:
                return '', 502
            song.download_url = refreshed.download_url
            incoming = open_media(song.download_url, byte_range)
        if incoming.status not in (200, 206):
            incoming.close()
            return '', 416 if incoming.status == 416 else 502
        headers = {'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes',
                   'X-Content-Type-Options': 'nosniff'}
        for name, pattern in [('Content-Length', r'[0-9]+'), ('Content-Range', r'bytes [0-9]+-[0-9]+/[0-9]+')]:
            value = incoming.getheader(name)
            if value and re.fullmatch(pattern, value):
                headers[name] = value
        mime = {'m4a': 'audio/mp4', 'mp3': 'audio/mpeg'}.get(song.ext, 'audio/' + song.ext)
        response = Response(iter(lambda: incoming.read(65536), b''), status=incoming.status,
                            headers=headers, mimetype=mime)
        response.call_on_close(incoming.close)
        return response
    except Exception:
        if incoming is not None:
            incoming.close()
        return '', 502


_netease_cache = {}
_netease_lock = threading.Lock()
_netease_id = re.compile(r'[0-9]{1,20}')


def netease_direct_song(song_id):
    song_id = str(song_id)
    if not _netease_id.fullmatch(song_id):
        return None
    with _netease_lock:
        cached = _netease_cache.get(song_id)
        if cached and cached[0] > time.monotonic():
            return cached[1]

    headers = {'Referer': 'https://music.163.com/', 'Cookie': 'os=pc',
               'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0 Safari/537.36'}

    def api(path):
        response = fetch_audio('https://music.163.com/api/song/' + path, headers=headers,
                               timeout=6, allow_redirects=False)
        response.raise_for_status()
        result = response.json()
        return result if result.get('code', 200) == 200 else {}

    try:
        detail = api(f'detail?id={song_id}&ids=[{song_id}]')['songs'][0]
        if not detail.get('name') or str(detail.get('id', song_id)) != song_id:
            return None
        audio = api(f'enhance/player/url?br=320000&ids=[{song_id}]')['data'][0]
        url = audio.get('url')
        if (audio.get('code', 200) != 200 or audio.get('freeTrialInfo')
                or str(audio.get('id', song_id)) != song_id or not isinstance(url, str)
                or not url.startswith(('https://', 'http://')) or not urlsplit(url).hostname
                or urlsplit(url).path.lower().endswith(('.m3u8', '.mpd'))):
            return None
        album = detail.get('album') or detail.get('al') or {}
        if not isinstance(album, dict):
            album = {}
        ext = str(audio.get('type') or 'mp3').lower()
        artists = detail.get('artists') or detail.get('ar') or []
        singers = ', '.join(a['name'] for a in artists if a.get('name'))
        seconds = int(detail.get('duration') or detail.get('dt') or audio.get('time') or 0) // 1000
        size = int(audio.get('size') or 0)
    except (RequestException, ValueError, TypeError, AttributeError, KeyError, IndexError):
        return None

    lyrics = {}
    try:
        lyrics = api(f'lyric?id={song_id}&lv=-1&kv=-1&tv=-1')
    except (RequestException, ValueError, TypeError, AttributeError):
        pass

    def lyric_text(key):
        item = lyrics.get(key)
        value = item.get('lyric') if isinstance(item, dict) else item
        return value if isinstance(value, str) else ''

    from musicdl.modules.utils import SongInfo
    song = SongInfo()
    song.source = 'NeteaseMusicClient'
    song.identifier = song_id
    song.song_name = detail['name']
    song.singers = singers or '未知艺人'
    song.album = album.get('name') or ''
    song.cover_url = album.get('picUrl') or ''
    song.duration = f'{seconds // 60:02d}:{seconds % 60:02d}'
    song.duration_s = seconds
    song.download_url = url
    song.ext = ext
    song.file_size = f'{size / 1048576:.2f} MB'
    song.file_size_bytes = size
    song.lyric = lyric_text('lrc')
    song.raw_data = {'search': detail, 'download': audio,
                     'lyric': {'lyric': song.lyric, 'tlyric': lyric_text('tlyric'),
                               'yrc': lyric_text('yrc') or lyric_text('klyric')}}
    with _netease_lock:
        _netease_cache.pop(song_id, None)
        if len(_netease_cache) >= 500:
            _netease_cache.pop(next(iter(_netease_cache)))
        _netease_cache[song_id] = (time.monotonic() + 15 * 60, song)
    return song


def configure_tracks(player, audio_cache=None):
    @player.app.get('/api/netease/track')
    def netease_track():
        local_request()
        song_id = request.args.get('netease_id', '')
        if not _netease_id.fullmatch(song_id):
            return jsonify(error='网易云歌曲 ID 无效。'), 400
        song = netease_direct_song(song_id)
        if not song or not has_direct_audio(song):
            return jsonify(error='暂无可用播放链接。'), 404
        source = 'NeteaseMusicClient'
        token = player.REGISTRY.add(song, source)
        payload = player._track_payload(song, token)
        payload.update(source_id=source, netease_id=song_id, source_rank=0, playable=True,
                       track_id=sha256(song_id.encode()).hexdigest())
        payload.update(search_recording_metadata(song))
        return jsonify(payload)

    def drain(buckets, cursors, source, seen, lock, emit):
        count = 0
        for index, bucket in enumerate(buckets):
            while cursors[index] < len(bucket):
                parent = bucket[cursors[index]]
                cursors[index] += 1
                for song in parent.episodes or (parent,):
                    identity = (source, song.identifier or song.song_name, str(song.download_url))
                    with lock:
                        if identity in seen:
                            continue
                        seen.add(identity)
                    token = player.REGISTRY.add(song, source)
                    payload = player._track_payload(song, token)
                    payload['source_id'] = source
                    if source == HIFINI_SOURCE_ID:
                        page = (song.raw_data or {}).get('source_page_url')
                        payload.pop('source_page_url', None)
                        if valid_thread_url(page):
                            payload['source_page_url'] = page
                        payload['source_label'] = 'HiFiNi'
                    if source == 'AppleMusicClient' and not (song.raw_data or {}).get('download'):
                        payload['preview_only'] = True
                        payload['source_label'] = 'Apple Music · 试听'
                    if source == 'NeteaseMusicClient' and re.fullmatch(r'[0-9]{1,20}', str(song.identifier or '')):
                        payload['netease_id'] = str(song.identifier)
                    payload['source_rank'] = index * player.SEARCH_SIZE_PER_SOURCE + cursors[index]
                    payload['track_id'] = sha256(str(song.identifier).encode()).hexdigest() if song.identifier else ''
                    payload['playable'] = has_playable_audio(song, player.ffmpeg_status()['ffmpeg_available'])
                    payload.update(search_recording_metadata(song))
                    emit('result', payload)
                    count += 1
        return count

    player._drain = drain
    player.RESULT_EXT_TO_MIME.update({'opus': 'audio/ogg', 'oga': 'audio/ogg', 'webm': 'audio/webm'})

    def lyrics(token):
        entry = player.REGISTRY.get(token)
        if not entry:
            return jsonify(lyric='', word_lyric='', translation_lyric='')
        song = entry['song_info']
        raw = (song.raw_data or {}).get('lyric')
        containers = (raw, raw.get('data')) if isinstance(raw, dict) else ()

        def timed_value(keys):
            for container in containers:
                if not isinstance(container, dict):
                    continue
                for key in keys:
                    candidate = container.get(key)
                    if isinstance(candidate, dict):
                        candidate = candidate.get('lyric')
                    if isinstance(candidate, str) and candidate.lstrip().startswith('['):
                        return candidate
            return ''

        return jsonify(lyric=song.lyric or '', word_lyric=timed_value(('yrc', 'qrc')),
                       translation_lyric=timed_value(('tlyric', 'trans', 'translation')))

    player.app.view_functions['api_lyric'] = lyrics

    @player.app.get('/api/version')
    def api_version():
        local_request()
        return jsonify(component_versions(ffmpeg=player.ffmpeg_status()))

    @player.app.get('/api/cache/settings')
    def cache_settings():
        local_request()
        if audio_cache is None:
            return jsonify(error='cache_unavailable'), 503
        response = jsonify(audio_cache.settings())
        response.headers['Cache-Control'] = 'no-store'
        return response

    @player.app.post('/api/cache/settings')
    @player.app.post('/api/cache/clear')
    def change_cache():
        local_request()
        if request.headers.get('Origin') != request.host_url.rstrip('/'):
            return jsonify(error='forbidden'), 403
        if audio_cache is None:
            return jsonify(error='cache_unavailable'), 503
        try:
            if request.path == '/api/cache/clear':
                return jsonify(audio_cache.clear())
            if (request.content_length or 0) > 1024:
                return jsonify(error='invalid_request'), 413
            data = request.get_json(silent=True)
            if (not isinstance(data, dict) or not data or data.keys() - {'enabled', 'max_mb'}
                    or ('enabled' in data and type(data['enabled']) is not bool)
                    or ('max_mb' in data and (type(data['max_mb']) is not int
                                             or data['max_mb'] not in CACHE_LIMITS))):
                return jsonify(error='invalid_request'), 400
            return jsonify(audio_cache.settings(**data))
        except OSError:
            return jsonify(error='cache_unavailable'), 503

    @player.app.post('/api/cache/check')
    def check_cache():
        local_request()
        if request.headers.get('Origin') != request.host_url.rstrip('/'):
            return jsonify(error='forbidden'), 403
        if audio_cache is None:
            return jsonify(error='cache_unavailable'), 503
        data = request.get_json(silent=True)
        tokens = data.get('tokens') if isinstance(data, dict) else None
        if (not isinstance(tokens, list) or len(tokens) > 100
                or not all(isinstance(token, str) for token in tokens)):
            return jsonify(error='invalid_request'), 400
        cached, pending = [], []
        for token in dict.fromkeys(tokens):
            entry = player.REGISTRY.get(token)
            if entry and audio_cache.is_pending(entry):
                pending.append(token)
            elif entry and audio_cache.is_cached(entry):
                cached.append(token)
        return jsonify(cached=cached, pending=pending, **audio_cache.status())

    @player.app.post('/api/stream/<token>/cache')
    def cache_played_audio(token):
        local_request()
        entry = player.REGISTRY.get(token)
        if entry and (entry.get('source') == HIFINI_SOURCE_ID or has_public_hls_audio(entry['song_info'])):
            return '', 204
        if not entry or not has_playable_audio(entry['song_info'], False):
            return '', 404
        if audio_cache is None:
            return jsonify(error='cache_unavailable'), 503
        audio_cache.enqueue(entry)
        queued = audio_cache.is_pending(entry)
        return jsonify(cached=audio_cache.is_cached(entry), queued=queued, **audio_cache.status())

    @player.app.before_request
    def check_audio():
        if request.path.startswith('/api/cover/'):
            entry = player.REGISTRY.get(request.path.rsplit('/', 1)[-1])
            if entry and entry.get('source') == HIFINI_SOURCE_ID:
                return hifini_cover(entry['song_info'])
            return None
        if request.endpoint == 'api_stream':
            token = request.view_args['token']
        elif request.endpoint == 'api_download':
            data = request.get_json(silent=True)
            token = data.get('token') if isinstance(data, dict) else None
        else:
            return None
        entry = player.REGISTRY.get(token) if isinstance(token, str) else None
        if entry and entry.get('source') == HIFINI_SOURCE_ID:
            if request.endpoint == 'api_download':
                return jsonify(error='HiFiNi 仅支持试听'), 403
            return stream_hifini(entry['song_info'])
        if entry and has_public_hls_audio(entry['song_info']):
            if not player.ffmpeg_status()['ffmpeg_available']:
                return jsonify(error='该歌曲为公开 HLS 流媒体，需安装 FFmpeg 后播放或下载。'), 415
            if request.endpoint == 'api_stream':
                return stream_public_hls(player.ffmpeg_path, entry)
            return None
        if entry and not has_playable_audio(entry['song_info'], False):
            return jsonify(error='该结果没有网页可直接播放的音频。'), 415
        if entry and request.endpoint == 'api_stream' and audio_cache is not None:
            ext = str(entry['song_info'].ext or 'mp3').lower().lstrip('.')
            mime = player.RESULT_EXT_TO_MIME.get(ext, 'application/octet-stream')
            return audio_cache.serve(entry, mime)


def configure_search(player):
    original_stream = player.search_stream
    foreground_slots = threading.BoundedSemaphore(6)
    background_slots = threading.BoundedSemaphore(3)
    priority = threading.Condition()
    foreground_active = 0

    class SearchStopped(Exception):
        pass

    class SearchProgress(player._NullProgress):
        def __init__(self, stopped):
            self.stopped = stopped

        def add_task(self, *_args, **_options):
            if self.stopped.is_set():
                raise SearchStopped
            return 0

        def update(self, *_args, **_options):
            if self.stopped.is_set():
                raise SearchStopped

        advance = update

    def search_stream(keyword, sources):
        stopped = threading.Event()
        slots = background_slots if request.args.get('background') == '1' else foreground_slots

        def run_page(client, term, url, bucket, _progress):
            search_page(slots, stopped, client, term, url, bucket)

        # The pinned upstream SSE generator starts its own threads and has no
        # callback argument. Bind a page runner for this stream without changing
        # the shared upstream function while other streams are running.
        namespace = dict(original_stream.__globals__, _safe_search=run_page)
        stream = FunctionType(original_stream.__code__, namespace)
        try:
            yield from stream(keyword, sources)
        finally:
            with priority:
                stopped.set()
                priority.notify_all()

    def search_page(slots, stopped, client, keyword, url, bucket):
        nonlocal foreground_active
        foreground = slots is foreground_slots
        # Check priority and claim a slot together, including after a slot frees up.
        with priority:
            while not stopped.is_set():
                if (foreground or not foreground_active) and slots.acquire(blocking=False):
                    if foreground:
                        foreground_active += 1
                    break
                priority.wait()
            else:
                return
        page_client = None
        try:
            if stopped.is_set():
                return
            if (client.source == HIFINI_SOURCE_ID or client.source.startswith("LX")) and hasattr(client, "search"):
                client.search(keyword,url,bucket,stopped)
                return
            # The upstream worker renews its requests and audio-probe sessions.
            page_client = copy(client)
            page_client.session = page_client.audio_link_tester = page_client.quark_audio_link_tester = None
            page_client._initsession()
            page_client._search(keyword=keyword, search_url=url, request_overrides={},
                                song_infos=bucket, progress=SearchProgress(stopped))
        except SearchStopped:
            pass
        except Exception:
            player.app.logger.warning('Music source search failed: %s', client.source)
        finally:
            with priority:
                slots.release()
                if foreground:
                    foreground_active -= 1
                priority.notify_all()
            if page_client is not None:
                if page_client.session is not None:
                    page_client.session.close()
                for probe in (page_client.audio_link_tester, page_client.quark_audio_link_tester):
                    if probe is not None:
                        probe.session.close()

    player.search_stream = search_stream


def load_player(audio_cache=None):
    from soundtrack_fonts import configure_fonts

    root = Path(__file__).resolve().parent
    configure_media_tools(root)
    configure_node(root)
    source = root / 'source' / 'examples' / 'claudeai-modern-web-music-player' / 'app.py'
    spec = importlib.util.spec_from_file_location('soundtrack_upstream', source)
    player = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(player)
    portable_dir = resolve_portable_data_dir(root)
    downloads = portable_dir / 'Downloads' if portable_dir is not None else root / 'downloads'
    player.DOWNLOAD_DIR = os.environ.get('SOUNDTRACK_DOWNLOAD_DIR') or str(downloads)
    player.STATIC_DIR = str(root / 'soundtrack-ui')
    player.ffmpeg_path = locate_ffmpeg(root)
    probe_lock = threading.Lock()
    status = None

    def get_ffmpeg_status():
        nonlocal status
        with probe_lock:
            if status is None:
                status = _probe_ffmpeg(player.ffmpeg_path)
            return status

    player.ffmpeg_status = get_ffmpeg_status
    configure_sources(player)
    configure_tracks(player, audio_cache)
    configure_search(player)
    if portable_dir is not None:
        user_data = portable_dir / 'LocalLibrary'
    elif (root / 'runtime' / 'python.exe').is_file():
        user_data = Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'Soundtrack' / 'LocalLibrary'
    else:
        user_data = root / 'local-library'
    local_library = configure_local_library(
        player, Path(os.environ.get('SOUNDTRACK_LIBRARY_DIR') or user_data),
        player.ffmpeg_path)
    data_root = portable_dir if portable_dir is not None else local_library.directory.parent
    comments_library = configure_comments(
        player.app, player.REGISTRY, Path(os.environ.get('SOUNDTRACK_COMMENTS_DIR') or data_root))
    default_fonts = portable_dir / 'Fonts' if portable_dir is not None else local_library.directory.parent / 'fonts'
    fonts_dir = Path(os.environ.get('SOUNDTRACK_FONTS_DIR') or default_fonts)
    configure_fonts(player.app, fonts_dir)
    configure_backup(player.app, local_library)
    configure_charts(player.app)
    configure_webdav(player.app)
    player.app.extensions['soundtrack_netease_song'] = netease_direct_song
    configure_subsonic(player, local_library, data_root)

    @player.app.get('/api/playlist/netease-ids')
    def playlist_netease_ids():
        local_request()
        playlist_id = request.args.get('playlist', '')
        if not re.fullmatch(r'[0-9]{1,20}', playlist_id):
            return jsonify(error='网易云歌单 ID 无效。'), 400
        try:
            tracks = netease_playlist_tracks(playlist_id)
            comments_library.add_many(track['netease_id'] for track in tracks)
            return jsonify(tracks)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return jsonify(error='暂时无法补全网易云歌单。'), 502

    @player.app.post('/api/playlist/import')
    def load_external_playlist():
        data = request.get_json(silent=True)
        link = data.get('link') if isinstance(data, dict) else None
        if not isinstance(link, str) or not link.strip() or len(link) > 4096:
            return jsonify(error='请粘贴一个有效的歌单链接。'), 400
        try:
            playlist = import_playlist(link)
            if playlist['id'].startswith('import-netease-'):
                try:
                    comments_library.add_many(track.get('netease_id') for track in playlist['tracks'])
                except OSError:
                    player.app.logger.warning('Could not save imported comment IDs', exc_info=True)
            return jsonify(playlist)
        except PlaylistImportError as error:
            return jsonify(error=str(error)), 422
        except (RequestException, ValueError, KeyError, TypeError):
            player.app.logger.warning('Playlist provider did not return usable data', exc_info=True)
            return jsonify(error='暂时无法读取歌单，请检查网络或确认歌单能公开访问。'), 502

    return player.app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--exit-on-stdin-close', action='store_true')
    args = parser.parse_args()
    portable_dir = resolve_portable_data_dir(Path(__file__).resolve().parent)
    temp_parent = None
    if portable_dir is not None:
        temp_dir = portable_dir / 'Temp'
        temp_dir.mkdir(parents=True, exist_ok=True)
        temp_parent = str(temp_dir)
    with TemporaryDirectory(prefix='soundtrack-playback-', dir=temp_parent) as directory:
        audio_cache = SessionAudioCache(directory)
        try:
            with make_server('127.0.0.1', args.port, load_player(audio_cache), threaded=True) as server:
                url = f'http://127.0.0.1:{server.server_port}/'
                print(f'Soundtrack: {url}', flush=True)
                if not args.no_browser:
                    webbrowser.open(url)
                if args.exit_on_stdin_close:
                    def stop_when_launcher_closes():
                        sys.stdin.buffer.read()
                        server.shutdown()

                    threading.Thread(target=stop_when_launcher_closes, daemon=True).start()
                server.serve_forever()
        finally:
            audio_cache.close()


if __name__ == '__main__':
    main()
