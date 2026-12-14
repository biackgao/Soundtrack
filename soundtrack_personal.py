"""Local taste model. Only individual public lookups leave this process."""
import json
import random
import re
import unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import date
from queue import SimpleQueue
from time import monotonic

import requests

MODES = ('familiar', 'balanced', 'discover')
LIMITS = dict(likes=300, recent=200, local=300, playlists=80, blocked=500,
              dismissed=200, completed=150, skipped=150, heard=500, previous=10)
POOL = ThreadPoolExecutor(max_workers=10, thread_name_prefix='personal')
NOISE = re.compile(r'(?<![a-z])dj(?![a-z])|伴奏|教学|教程|翻唱|纯翻|卡拉OK|\b(?:cover|karaoke|tutorial)\b', re.I)
HAN = re.compile('[\u3400-\u9fff]')


def validate_payload(data):
    if not isinstance(data, dict) or data.keys() - (LIMITS.keys() | {'explore_mode'}):
        return False
    if data.get('explore_mode', 'balanced') not in MODES:
        return False

    def valid_track(t):
        if not isinstance(t, dict):
            return False
        for field, value in t.items():
            if field in ('qq_song_id', 'netease_id'):
                if not re.fullmatch('[0-9]{0,20}', str(value)):
                    return False
            elif field not in ('song_name', 'singers', 'artist', 'title') or not valid_text(value):
                return False
        return True

    def valid_text(value):
        return isinstance(value, str) and len(value) <= 160 and value.isprintable()

    total = 0
    for key, limit in LIMITS.items():
        rows = data.get(key, [])
        if not isinstance(rows, list) or len(rows) > limit:
            return False
        for row in rows:
            if key == 'playlists' and isinstance(row, dict) and 'tracks' in row:
                if row.keys() - {'id', 'tracks'} or not valid_text(row.get('id', '')):
                    return False
                tracks = row['tracks']
                if not isinstance(tracks, list) or len(tracks) > 200:
                    return False
                total += len(tracks)
                if total > 600 or not all(map(valid_track, tracks)):
                    return False
            elif not valid_track(row):
                return False
    return True


def norm(value):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', value).casefold())


def names(track):
    return ((track.get('song_name') or track.get('title') or '').strip(),
            (track.get('singers') or track.get('artist') or '').strip())


def artists(value):
    return [a.strip() for a in re.split(r'[,，、/&;；]|\s+(?:feat\.?|featuring|with)\s+', value,
                                        flags=re.I) if norm(a)]


def identity(track):
    title, singer = names(track)
    return norm(title), tuple(sorted(set(map(norm, artists(singer)))))


def build_taste_profile(payload):
    seeds, labels, excluded = {}, {}, set()
    weights, languages, penalties = Counter(), Counter(), Counter()
    for group in ('blocked', 'dismissed', 'skipped', 'heard'):
        for track in payload.get(group, []):
            key = identity(track)
            excluded.add(key)
            if group != 'heard':
                for artist in key[1]:
                    penalties[artist] += {'blocked': 3, 'dismissed': 1, 'skipped': 1}[group]

    hidden = {identity(t) for group in ('blocked', 'dismissed') for t in payload.get(group, [])}

    def add(track, weight):
        title, singer = names(track)
        key = identity(track)
        excluded.add(key)
        if key in hidden or not all(key) or NOISE.search(title + ' ' + singer):
            return
        seed = seeds.setdefault(key, dict(song_name=title, singers=singer, weight=0))
        seed['weight'] += weight
        for field in ('qq_song_id', 'netease_id'):
            if track.get(field):
                seed[field] = str(track[field])
        for artist in artists(singer):
            labels.setdefault(norm(artist), artist)
        for artist in key[1]:
            weights[artist] += weight
        languages['zh' if HAN.search(title + singer) else 'foreign'] += weight

    for group, weight in [('likes', 3.0), ('completed', 1.5), ('local', 1.0)]:
        for track in payload.get(group, []):
            add(track, weight)
    for playlist in payload.get('playlists', []):
        if not str(playlist.get('id', '')).startswith('starter-'):
            for track in playlist.get('tracks', [playlist]):
                add(track, 2.0)
    recent = payload.get('recent', [])
    for i, track in enumerate(recent):
        add(track, round(1.6 - i / max(1, len(recent) - 1), 4))
    for artist in weights:
        weights[artist] /= 1 + penalties[artist]
    for key, seed in seeds.items():
        seed['weight'] /= 1 + max(penalties[a] for a in key[1])
    return dict(seeds=sorted(seeds.values(), key=lambda t: -t['weight']),
                artist_weights=weights, labels=labels, excluded=excluded, penalties=penalties,
                zh_ratio=languages['zh'] / sum(languages.values()) if languages else .5)


def lookup(url, deadline, **kwargs):
    left = deadline - monotonic()
    if left <= 0:
        raise TimeoutError()
    response = requests.get(url, timeout=min(2.5, left), allow_redirects=False, **kwargs)
    response.raise_for_status()
    return response.json()


def qq_call(module, method, param, deadline):
    from soundtrack_charts import QQ_HEADERS, QQ_URL
    left = deadline - monotonic()
    if left <= 0:
        raise TimeoutError()
    query = {'comm': {'ct': 24, 'cv': 0}, 'req_1': dict(module=module, method=method, param=param)}
    response = requests.post(QQ_URL, json=query, headers=QQ_HEADERS,
                             timeout=min(2.5, left), allow_redirects=False)
    response.raise_for_status()
    return response.json()['req_1']['data']


def similar_track(song, seed, qq):
    from soundtrack_charts import chart_track, qq_cover
    album = song.get('album') or song.get('al') or {}
    people = song.get('singer') or song.get('artists') or song.get('ar') or []
    seconds = song.get('interval') if qq else (song.get('duration') or song.get('dt') or 0) // 1000
    track = chart_track(1, song.get('name') or song.get('title'), ', '.join(a['name'] for a in people),
                        album=album.get('name'), seconds=seconds, qq=qq,
                        image=qq_cover(album) if qq else '', mid=song.get('mid') or '',
                        qq_song_id=song.get('id') if qq else '')
    if not qq and re.fullmatch(r'[0-9]{1,20}', str(song.get('id') or '')):
        track['netease_id'] = str(song['id'])
    track['reason'] = f"与《{seed['song_name'][:18]}》相似"
    return track


def qq_lookup_id(query_text, deadline):
    from musicdl.modules.sources.qq import QQMusicClient
    from soundtrack_charts import QQ_HEADERS
    left = deadline - monotonic()
    if left <= 0:
        raise TimeoutError()
    req = QQMusicClient(disable_print=True)._constructsearchurls(query_text)[0]
    req.pop('page_no', None)
    response = requests.post(req['url'], data=req['data'], headers=QQ_HEADERS,
                             timeout=min(2.5, left), allow_redirects=False)
    response.raise_for_status()
    payload = response.json()
    block = payload.get('music.search.SearchCgiService.DoSearchForQQMusicMobile') or {}
    body = (block.get('data') or {}).get('body') or {}
    items = body.get('item_song') or (body.get('song') or {}).get('list') or []
    return items[0]['id'] if items else None


def recall_qq(profile, deadline):
    seeds = profile['seeds']
    known = [s for s in seeds if s.get('qq_song_id')][:3]
    for seed in (known + [s for s in seeds[:3] if s not in known])[:3]:
        try:
            sid = seed.get('qq_song_id')
            if not sid:
                sid = qq_lookup_id(seed['song_name'] + ' ' + seed['singers'], deadline)
                if not sid:
                    continue
            result = qq_call('rcmusic.similarSongRadioServer', 'get_simsongs',
                             {'songid': int(sid), 'songtype': 0}, deadline)
            songs = (result.get('songlist') or result.get('simsongs') or result.get('songs')
                     or result.get('songList') or result.get('songInfoList') or [])
            for song in songs[:40]:
                yield similar_track(song.get('songInfo') or song.get('song') or song, seed, True)
        except Exception:
            continue


def recall_netease(profile, deadline):
    for seed in [s for s in profile['seeds'] if s.get('netease_id')][:3]:
        try:
            result = lookup('https://music.163.com/api/v1/discovery/simiSong', deadline,
                            params=dict(songid=seed['netease_id'], limit=30, offset=0),
                            headers={'Referer': 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0'})
            for song in result['songs'][:30]:
                yield similar_track(song, seed, False)
        except Exception:
            continue


def recall_deezer(profile, deadline):
    from soundtrack_charts import chart_track
    base = 'https://api.deezer.com'
    for key, _ in profile['artist_weights'].most_common(2):
        try:
            result = lookup(base + '/search/artist', deadline, params={'q': profile['labels'][key], 'limit': 1})
            aid = int(result['data'][0]['id'])
            related = lookup(f'{base}/artist/{aid}/related', deadline, params={'limit': 2})
            for artist in related['data'][:2]:
                top = lookup(f"{base}/artist/{int(artist['id'])}/top", deadline, params={'limit': 5})
                for song in top['data'][:5]:
                    yield dict(chart_track(1, song['title'], song['artist']['name'],
                                           album=(song.get('album') or {}).get('title'),
                                           seconds=song.get('duration')), reason='相似艺人推荐')
        except Exception:
            continue


def recall_charts(profile, deadline):
    from soundtrack_charts import CHARTS
    order = ['chinese', 'western']
    if profile['zh_ratio'] < .5:
        order.reverse()
    for category in order:
        if monotonic() >= deadline:
            break
        try:
            timeout = max(.1, min(2.8, (deadline - monotonic()) / 2))
            for track in CHARTS[category](timeout=timeout, allow_redirects=False)[2]:
                yield dict(track, language=category)
        except Exception:
            continue


def collect(profile, deadline):
    results = SimpleQueue()

    def run(source):
        for index, track in enumerate(source(profile, deadline)):
            if monotonic() >= deadline:
                break
            results.put((index, track))

    jobs = [POOL.submit(run, source) for source in
            (recall_qq, recall_netease, recall_deezer, recall_charts)]
    _, pending = wait(jobs, timeout=max(0, deadline - monotonic()))
    for job in pending:
        job.cancel()
    return [results.get() for _ in range(results.qsize())]


def rank_tracks(profile, candidates, mode, previous):
    affinity = profile['artist_weights']
    ratio = profile['zh_ratio']
    best = {}
    for index, raw in candidates:
        track = raw.copy()
        key = identity(track)
        if not all(key) or key in profile['excluded'] or NOISE.search(' '.join(names(track))):
            continue
        language = track.pop('language', '')
        zh = language == 'chinese' if language else bool(HAN.search(''.join(names(track))))
        fit = ratio if zh else 1 - ratio
        weight = max(affinity[a] for a in key[1])
        penalty = max(profile['penalties'][a] for a in key[1])
        familiar = weight > 0 and penalty < 2
        score = 6 * fit + 4 / (1 + index / 10) - 4 * penalty
        score += min(weight, 6) / 2 + (4 if track.get('reason') else 0)
        if track.get('reason') == '相似艺人推荐':
            score += {'familiar': -2, 'balanced': 0, 'discover': 2}[mode]
        score += random.random() * 1.5 - (20 if key in previous else 0)
        if key in best and best[key][0] >= score:
            continue
        if not track.get('reason'):
            track['reason'] = ('常听歌手精选' if familiar else
                               '贴合你的华语口味' if zh and fit > .55 else
                               '贴合你的外语口味' if not zh and fit > .55 else
                               '华语榜精选' if zh else '欧美榜精选')
        best[key] = score, familiar, track

    pools = {(repeat, known): [] for repeat in (False, True) for known in (False, True)}
    for key, (_, familiar, track) in sorted(best.items(), key=lambda item: -item[1][0]):
        pools[key in previous, familiar].append((key[1], track))
    quota = {'familiar': 8, 'balanced': 5, 'discover': 2}[mode]
    tracks, counts = [], Counter()
    # Prioritize fresh tracks in both pools before reusing the last batch.
    for i in range(50):
        prefer = round((i + 1) * quota / 10) > round(i * quota / 10)
        options = (pools[repeat, known] for repeat in (False, True) for known in (prefer, not prefer))
        for pool in options:
            choice = next((j for j, (people, _) in enumerate(pool)
                           if i >= 10 or all(counts[a] < 2 for a in people)), None)
            if choice is not None:
                people, track = pool.pop(choice)
                counts.update(people)
                tracks.append(dict(track, rank=i + 1))
                break
        else:
            break
    return tracks


def personal_chart(payload):
    deadline = monotonic() + 13
    profile = build_taste_profile(payload)
    mode = payload.get('explore_mode', 'balanced')
    previous = {identity(t) for t in payload.get('previous', [])}
    tracks = rank_tracks(profile, collect(profile, deadline), mode, previous)
    artists_count = len(profile['artist_weights'])
    ratio = profile['zh_ratio']
    taste = '偏爱华语' if ratio > .55 else '偏爱外语' if ratio < .45 else '中外兼听'
    summary = f'参考了 {artists_count} 位歌手 · {taste}' if artists_count else '从华语和欧美热榜开始，听得越多越懂你'
    return dict(title='为你推荐', date=date.today().isoformat(), metadata_version=1,
                profile_summary=summary, explore_mode=mode, tracks=tracks)
