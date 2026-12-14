"""Read-only Xiuno search. Only the fixed search endpoint receives credentials."""
import html
from html.parser import HTMLParser
import ipaddress
import re
import socket
import threading
import time
from urllib.parse import quote, urljoin, urlsplit

import requests

HIFINI_SOURCE_ID = 'HiFiNiMusicClient'
SITE = 'https://www.hifini.com.cn/'
_THREAD = re.compile(r'https://www\.hifini\.com\.cn/thread-([1-9][0-9]{0,17})\.htm')
_FAKE_IP_NET = ipaddress.ip_network('198.18.0.0/15')
_CGNAT_NET = ipaddress.ip_network('100.64.0.0/10')
_gate = threading.Lock()
_next_request = 0.0


def valid_thread_url(url):
    return isinstance(url, str) and bool(_THREAD.fullmatch(url))


def _page(path, cookie=None):
    global _next_request
    headers = {'User-Agent': 'Soundtrack/1.8.0'}
    if cookie:
        if not path.startswith(('search-', 'search.htm?')):
            raise ValueError('Invalid search path')
        headers['Cookie'] = cookie
    with _gate:
        delay = _next_request - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        _next_request = time.monotonic() + 1.0
        response = requests.get(SITE + path, headers=headers, timeout=(4, 8), allow_redirects=False)
    code = response.status_code
    location = response.headers.get('Location', '')
    if code == 401 or (300 <= code < 400 and (
            not location or re.search(r'login|sign-in|登录', location, re.I))):
        return 'invalid', ''
    if code in (404, 405):
        return 'missing', ''
    if code != 200:
        return ('offline' if code in (502, 504) else 'blocked'), ''
    if getattr(response, 'encoding', '') == 'ISO-8859-1':
        response.encoding = 'utf-8'
    body = response.text
    if re.search(r'请先登录|请登录后|登录后才能搜索|未登录|<title[^>]*>\s*(?:用户)?登录|<form[^>]*user-login', body, re.I):
        return 'invalid', ''
    if re.search(r'安全验证|访问过于频繁|人机验证|请输入验证码|captcha challenge|cf-chl-|Just a moment|<title>[^<]*captcha', body, re.I):
        return 'blocked', ''
    return ('valid', body) if body.strip() else ('blocked', '')


def _xiuno_term(keyword):
    return quote(keyword.strip()[:120], safe='').replace('%', '_')


def _search(keyword, cookie):
    cleaned = keyword.strip()[:120]
    url_term = quote(cleaned, safe='').replace('-', '%2D')
    xn_term = _xiuno_term(cleaned)
    if not url_term or not cookie:
        return 'unbound', ''
    candidates = (
        f'search-{xn_term}-1-1.htm',
        f'search-{xn_term}.htm',
        f'search.htm?keyword={url_term}',
        f'search-{url_term}.htm',
    )
    for path in candidates:
        result = _page(path, cookie)
        if result[0] != 'missing':
            return result
    return 'blocked', ''


def hifini_connection_status(cookie):
    if not cookie or not cookie.strip():
        return 'unbound'
    try:
        return _search('音乐', cookie)[0]
    except requests.exceptions.Timeout:
        return 'timeout'
    except Exception:
        return 'offline'


class _PublicPage(HTMLParser):
    """Collect visible thread anchors and inline player scripts only."""
    def __init__(self):
        super().__init__()
        self.stack = []
        self.links = {}
        self.scripts = []
        self.anchor = None
        self.script = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        flags = ' '.join(attrs.get(k) or '' for k in ('id', 'class', 'style'))
        hidden = ('hidden' in attrs or attrs.get('aria-hidden') == 'true'
                  or tag in ('template', 'noscript', 'style')
                  or re.search(r'hide|hidden|attach|download|reply|paywall|display\s*:\s*none|visibility\s*:\s*hidden',
                               flags, re.I))
        if tag not in ('br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'base',
                       'col', 'embed', 'param', 'track', 'wbr'):
            self.stack.append((tag, bool(hidden or self.skipped())))
        if hidden or self.skipped():
            return
        if tag == 'a':
            href = (attrs.get('href') or '').strip()
            href = re.sub(r'^(?:https://www\.hifini\.com\.cn)?/?\?(?=thread-)', '', href)
            try:
                page = urljoin(SITE, href)
            except ValueError:
                return
            if valid_thread_url(page):
                self.anchor = page
                self.links.setdefault(page, []).append(attrs.get('title') or '')
        if tag == 'script' and 'src' not in attrs:
            self.script = True

    def skipped(self):
        return self.stack and self.stack[-1][1]

    def handle_endtag(self, tag):
        if tag == 'a':
            self.anchor = None
        if tag == 'script':
            self.script = False
        for i in range(len(self.stack)-1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if self.skipped():
            return
        if self.script:
            self.scripts.append(data)
        elif self.anchor:
            self.links[self.anchor].append(data)


def parse_search_results(body):
    parser = _PublicPage()
    parser.feed(body)
    return [page for page, parts in parser.links.items()
            if ''.join(parts).strip() and not re.search(r'求歌|求助|悬赏|公告|合集|打包|歌单|求资源', ''.join(parts))][:6]


_STORAGE = ('baidu.com', 'quark.cn', 'aliyundrive.com', 'alipan.com', '115.com', '123pan.com',
            '123865.com', 'weiyun.com', 'drive.google.com', 'dropbox.com', 'sharepoint.com',
            'onedrive.live.com', '1drv.ms', 'mega.nz', 'cloud.189.cn', 'yun.139.com', 'pan.xunlei.com')


def _media_parts(url):
    if not isinstance(url, str) or not url.startswith('https://') or re.search(r'[\s\\\x00-\x1f#]', url):
        raise ValueError
    parts = urlsplit(url)
    host = parts.hostname or ''
    if (parts.port not in (None, 443) or parts.username is not None
            or not re.fullmatch(r'(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}', host)
            or host.endswith(('.local', '.internal', '.localhost', '.lan', '.home'))
            or any(host == suffix or host.endswith('.' + suffix) for suffix in _STORAGE)
            or re.search(r'(^|\.)(pan|drive|disk|wangpan|lanzou[a-z]*|yunpan|cloud-drive|netdisk)\.', host)):
        raise ValueError
    return parts


def _is_allowed_media_ip(ip):
    if isinstance(ip, ipaddress.IPv4Address) and ip in _FAKE_IP_NET:
        return True
    if isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_NET:
        return False
    return (ip.is_global and not ip.is_multicast and not ip.is_reserved
            and not ip.is_private and not ip.is_loopback and not ip.is_link_local
            and not ip.is_unspecified and not getattr(ip, 'is_site_local', False))


def _public_address(host):
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    for record in addresses:
        ip = ipaddress.ip_address(record[4][0])
        if not _is_allowed_media_ip(ip):
            raise ValueError
    return addresses[0][4][0]


class _AudioResponse:
    def __init__(self, response):
        self._response = response
        self.status = response.status_code

    def getheader(self, name, default=None):
        return self._response.headers.get(name, default)

    def read(self, size=-1):
        if size is None or size < 0:
            return self._response.raw.read()
        return self._response.raw.read(size)

    def close(self):
        self._response.close()


def open_media(url, byte_range=''):
    """Validate public media URL and stream without cookies or redirects."""
    parts = _media_parts(url)
    _public_address(parts.hostname)
    headers = {
        'User-Agent': 'Soundtrack/1.8.0',
        'Accept-Encoding': 'identity',
        'Connection': 'close',
    }
    if byte_range:
        headers['Range'] = byte_range
    response = requests.get(url, headers=headers, stream=True, timeout=(4, 10), allow_redirects=False)
    return _AudioResponse(response)


_FIELDS = re.compile(r"""(?:^|[,{])\s*['"]?(title|author|name|artist|url|pic|cover)['"]?\s*:\s*(['"])((?:\\.|(?!\2)[^\\])*)\2""", re.S)


def _clean(value):
    return re.sub(
        r'\s*[-_|·—]*\s*(?:by\s+)?(?:www\.)?(?:hifi[nh]i(?:\.com(?:\.cn)?)?|音乐磁场)'
        r'(?:\s*[-_|·—]*\s*(?:hifi[nh]i(?:\.com(?:\.cn)?)?|音乐磁场))*\s*$',
        '', value.strip(), flags=re.I
    ).strip()


def parse_aplayer(body):
    cleaned_body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    cleaned_body = re.sub(r'\[hide(?:=[^\]]*)?\].*?\[/hide\]', '', cleaned_body, flags=re.S | re.I)
    parser = _PublicPage()
    parser.feed(cleaned_body)
    for script in parser.scripts:
        script = re.sub(r'/\*.*?\*/|^\s*//[^\n]*', '', script, flags=re.S | re.M)
        for player in re.finditer(r'\bnew\s+APlayer\s*\(', script):
            block = script[player.end():player.end()+16384].split(');', 1)[0]
            config = re.search(r'''['"]?(?:music|audio)['"]?\s*:\s*\[?\s*(\{[^{}]{1,8192}\})''', block)
            if not config:
                continue
            obj = config[1]
            fields = {key: html.unescape(re.sub(r"""\\([/'"\\])""", r'\1', value))
                      for key, _, value in _FIELDS.findall(obj)}
            title = _clean(fields.get('title') or fields.get('name', ''))
            author = _clean(fields.get('author') or fields.get('artist', ''))
            url = fields.get('url', '')
            if not title or not author:
                continue
            try:
                _media_parts(url)
            except ValueError:
                continue
            pic = fields.get('pic') or fields.get('cover', '')
            try:
                _media_parts(pic)
            except ValueError:
                pic = ''
            return dict(title=title, author=author, url=url, pic=pic)


def _probe_audio(url):
    response = open_media(url, 'bytes=0-4095')
    try:
        if (response.status not in (200, 206) or
                response.getheader('Content-Type', '').lower().startswith(('text/', 'application/json'))):
            return None
        length = response.getheader('Content-Range', '').split('/')[-1] or response.getheader('Content-Length')
        size = int(length or 0)
        if size < 500000:
            return None
        data = response.read(4096)
        if len(data) < 32:
            return None
        if data.startswith(b'ID3') or data[:2] in (b'\xff\xfb', b'\xff\xf3', b'\xff\xf2', b'\xff\xfa'):
            return 'mp3', size
        if data.startswith(b'fLaC'):
            return 'flac', size
        if data.startswith(b'OggS'):
            return 'ogg', size
        if data.startswith(b'RIFF') and data[8:12] == b'WAVE':
            return 'wav', size
        if data[4:8] == b'ftyp' and data[8:12] in (b'M4A ', b'isom', b'mp42'):
            return 'm4a', size
        if data[:2] in (b'\xff\xf1', b'\xff\xf9'):
            return 'aac', size
    finally:
        response.close()


def refresh_public_audio(thread_id):
    if not re.fullmatch('[1-9][0-9]{0,17}', str(thread_id)):
        return None
    path = f'thread-{thread_id}.htm'
    status, body = _page(path)
    if status in ('blocked', 'invalid'):
        raise PermissionError
    track = parse_aplayer(body)
    if not track:
        return None
    info = _probe_audio(track['url'])
    if not info:
        return None
    ext, size = info
    from musicdl.modules.utils.data import SongInfo
    return SongInfo(source=HIFINI_SOURCE_ID, identifier=str(thread_id), song_name=track['title'],
                    singers=track['author'], album='', cover_url=track['pic'], protocol='HTTP',
                    download_url=track['url'], ext=ext, file_size_bytes=size,
                    file_size=f'{size/1048576:.2f} MB', raw_data={'source_page_url': SITE + path})


class HiFiNiClient:
    source = HIFINI_SOURCE_ID

    def __init__(self, cookie=None):
        self._credential = cookie if callable(cookie) else lambda: cookie

    def _constructsearchurls(self, keyword='', **kwargs):
        return [SITE + 'search-' + _xiuno_term(keyword) + '-1-1.htm']

    def search(self, keyword, platform, bucket, stopped):
        if stopped.is_set():
            return
        try:
            status, body = _search(keyword, self._credential())
            if status != 'valid':
                return
            seen_tracks = set()
            for page in parse_search_results(body):
                if stopped.is_set() or not self._credential():
                    return
                try:
                    song = refresh_public_audio(_THREAD.fullmatch(page)[1])
                except PermissionError:
                    return
                except Exception:
                    continue
                if song and not stopped.is_set():
                    sig = (song.song_name.strip().casefold(), song.singers.strip().casefold(), song.file_size_bytes)
                    if sig in seen_tracks:
                        continue
                    seen_tracks.add(sig)
                    bucket.append(song)
        except Exception:
            # Never propagate exceptions containing request state to the search stream.
            return
