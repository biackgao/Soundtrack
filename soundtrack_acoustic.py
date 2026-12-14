"""Local fingerprints in energy, dynamics, brightness, brightness variance,
bass ratio and tempo pulse order. No decoder or worker runs at import time.
"""
from array import array
from contextlib import closing
import heapq
import json
import math
from pathlib import Path
import random
import sqlite3
import subprocess
import sys
import threading
import time


def extract_features(pcm, sample_rate=8000):
    """Read mono signed 16-bit little-endian PCM in 25 ms frames."""
    samples = array('h')
    if isinstance(pcm, (bytes, bytearray, memoryview)):
        samples.frombytes(pcm[:sample_rate * 60])
        if sys.byteorder != 'little':
            samples.byteswap()
    else:
        samples.extend(pcm[:sample_rate * 30])
    frame = max(1, sample_rate // 40)
    levels, tones = [], []
    total = low_power = low = previous = 0.0
    alpha = 1 - math.exp(-2 * math.pi * 160 / sample_rate)
    for offset in range(0, len(samples), frame):
        block = samples[offset:offset + frame]
        power = diff = 0
        for x in block:
            power += x * x
            diff += (x - previous) * (x - previous)
            previous = x
            low += alpha * (x - low)
            low_power += low * low
        total += power
        levels.append(math.sqrt(power / len(block)) / 32768)
        tones.append(min(1, .5 * math.sqrt(diff / power)) if power else 0)
    if not total:
        return (0.,) * 6

    def mean(values):
        return sum(values) / len(values)

    def deviation(values, center):
        return math.sqrt(mean([(x - center) ** 2 for x in values]))

    energy, brightness = mean(levels), mean(tones)
    dynamics = deviation(levels, energy) / (energy + .001)
    # Compare positive envelope attacks at periods corresponding to 60–200 BPM.
    attacks = [max(0, b - a) for a, b in zip(levels, levels[1:])]
    norm = sum(x*x for x in attacks)
    pulse = max((sum(a*b for a, b in zip(attacks, attacks[lag:]))
                 for lag in range(12, min(41, len(attacks) // 2 + 1))), default=0)
    return (math.sqrt(energy), min(1, dynamics), brightness,
            min(1, 3 * deviation(tones, brightness)), min(1, low_power / total),
            pulse / (norm + .0001 * len(levels)))


def vector_similarity(v1, v2):
    distance = math.dist(v1, v2)
    score = round(100 * max(0, 1 - distance / math.sqrt(6)), 1)
    if score >= 94:
        label = '节奏与音色极近'
    elif score >= 80:
        label = '氛围相近'
    elif abs(v1[0] - v2[0]) < .12:
        label = '能量感相似'
    else:
        label = '听感有差异'
    return score, label


def _seconds(duration):
    seconds = 0.
    try:
        for part in str(duration).split(':'):
            seconds = seconds * 60 + float(part)
    except ValueError:
        return 0
    return seconds if math.isfinite(seconds) else 0


class AcousticIndex:
    def __init__(self, directory, ffmpeg_path):
        self.database = Path(directory) / 'acoustic.sqlite3'
        self.ffmpeg = Path(ffmpeg_path).absolute() if ffmpeg_path else None
        self._decode_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._progress = None
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS fingerprints (
                track_id TEXT PRIMARY KEY, file_size INTEGER, mtime_ns INTEGER,
                energy REAL, dynamics REAL, brightness REAL, brightness_var REAL,
                bass_ratio REAL, tempo_pulse REAL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS waveforms (
                track_id TEXT PRIMARY KEY, file_size INTEGER, mtime_ns INTEGER,
                peaks TEXT NOT NULL)""")

    @property
    def available(self):
        return bool(self.ffmpeg and self.ffmpeg.is_file())

    def _decode(self, path, track):
        start = max(0, (_seconds(track.get('duration')) - 30) / 2)
        # Imported media has a digest filename. Select only audio containers,
        # never playlist demuxers that could open additional files.
        extension = track.get('ext', '').lower()
        demuxer = {'m4a': 'mov', 'mp4': 'mov', 'webm': 'matroska',
                   'oga': 'ogg', 'opus': 'ogg'}.get(extension, extension)
        if demuxer not in ('mp3', 'flac', 'wav', 'mov', 'aac', 'ogg', 'matroska'):
            return None
        args = [str(self.ffmpeg), '-nostdin', '-v', 'error', '-threads', '1',
                '-protocol_whitelist', 'file', '-f', demuxer,
                '-ss', str(start), '-i', str(path.absolute()), '-t', '30',
                '-vn', '-sn', '-dn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1']
        result = subprocess.run(args, shell=False, timeout=12, check=True,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        return extract_features(result.stdout) if result.stdout else None

    def fingerprint(self, track_id, local_library):
        with self._decode_lock:
            entry = local_library.get(track_id)
            path = local_library.file_for(*entry) if entry else None
            if not path:
                return None
            try:
                stat = path.stat()
                key = track_id, stat.st_size, stat.st_mtime_ns
                with closing(sqlite3.connect(self.database)) as db, db:
                    row = db.execute("""SELECT * FROM fingerprints WHERE
                        track_id=? AND file_size=? AND mtime_ns=?""", key).fetchone()
                    if row:
                        return row[3:]
                    if not self.available:
                        return None
                    vector = self._decode(path, entry[0])
                    after = path.stat()
                    if vector is None or key != (track_id, after.st_size, after.st_mtime_ns):
                        return None
                    db.execute('INSERT OR REPLACE INTO fingerprints VALUES (?,?,?,?,?,?,?,?,?)',
                               key + tuple(vector))
                    return vector
            except (OSError, subprocess.SubprocessError, ValueError):
                return None

    def _snapshot(self, library):
        with closing(sqlite3.connect(self.database)) as db:
            cached = {row[0]: row[1:] for row in db.execute('SELECT * FROM fingerprints')}
        tracks, vectors = {}, {}
        for track, path in library.acoustic_files():
            try:
                stat = path.stat()
            except OSError:
                continue
            key = track['local_id']
            tracks[key] = track
            row = cached.get(key)
            if row and row[:2] == (stat.st_size, stat.st_mtime_ns):
                vectors[key] = row[2:]
        return tracks, vectors

    def status(self, local_library):
        with self._state_lock:
            progress = self._progress
        if progress is None:
            tracks, vectors = self._snapshot(local_library)
            indexed, total = len(vectors), len(tracks)
        else:
            indexed, total = progress
        return dict(scanning=progress is not None, indexed=indexed, total=total,
                    available=self.available)

    def start_scan(self, local_library):
        with self._state_lock:
            if self._progress is not None or not self.available:
                return False
            self._progress = (0, 0)
            threading.Thread(target=self._scan, args=(local_library,), daemon=True,
                             name='acoustic-scan').start()
            return True

    def _scan(self, library):
        try:
            tracks, vectors = self._snapshot(library)
            indexed = len(vectors)
            with self._state_lock:
                self._progress = indexed, len(tracks)
            for key in tracks:
                if key in vectors:
                    continue
                if self.fingerprint(key, library) is not None:
                    indexed += 1
                    with self._state_lock:
                        self._progress = indexed, len(tracks)
                time.sleep(.18)
        finally:
            with self._state_lock:
                self._progress = None

    def waveform(self, track_id, local_library, bins=64):
        bins = max(16, min(128, int(bins)))
        entry = local_library.get(track_id)
        path = local_library.file_for(*entry) if entry else None
        if not path:
            return None
        try:
            stat = path.stat()
            key = track_id, stat.st_size, stat.st_mtime_ns
            with closing(sqlite3.connect(self.database)) as db:
                row = db.execute(
                    'SELECT peaks FROM waveforms WHERE track_id=? AND file_size=? AND mtime_ns=?',
                    key
                ).fetchone()
            if row:
                return json.loads(row[0])
            if not self.available:
                return None
            extension = entry[0].get('ext', '').lower()
            demuxer = {'m4a': 'mov', 'mp4': 'mov', 'webm': 'matroska',
                       'oga': 'ogg', 'opus': 'ogg'}.get(extension, extension)
            if demuxer not in ('mp3', 'flac', 'wav', 'mov', 'aac', 'ogg', 'matroska'):
                return None
            with self._decode_lock:
                args = [str(self.ffmpeg), '-nostdin', '-v', 'error', '-threads', '1',
                        '-protocol_whitelist', 'file', '-f', demuxer,
                        '-i', str(path.absolute()), '-t', '360',
                        '-vn', '-sn', '-dn', '-ac', '1', '-ar', '2000', '-f', 's16le', 'pipe:1']
                result = subprocess.run(args, shell=False, timeout=12, check=True,
                                        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                                        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                raw = result.stdout
                if not raw:
                    return None
                samples = array('h')
                samples.frombytes(raw[:len(raw) - (len(raw) % 2)])
                if sys.byteorder != 'little':
                    samples.byteswap()
                total = len(samples)
                if total < bins:
                    return None
                step = total / bins
                raw_peaks = []
                for i in range(bins):
                    a = int(i * step)
                    b = max(a + 1, int((i + 1) * step))
                    chunk = samples[a:b:max(1, (b - a) // 128)]
                    rms = math.sqrt(sum(x * x for x in chunk) / max(1, len(chunk))) / 32768.0
                    raw_peaks.append(rms)
                hi = max(raw_peaks) or 1.0
                peaks = [round(max(0.14, min(1.0, (p / hi) ** 0.72)), 3) for p in raw_peaks]
                with closing(sqlite3.connect(self.database)) as db, db:
                    db.execute('INSERT OR REPLACE INTO waveforms VALUES (?,?,?,?)',
                               key + (json.dumps(peaks),))
                return peaks
        except (OSError, subprocess.SubprocessError, ValueError):
            return None

    def similar_tracks(self, seed_id, local_library, limit=10):
        return self.radio_tracks([seed_id], local_library, limit)

    def radio_tracks(self, seed_ids, local_library, limit=10):
        limit = max(0, min(10, int(limit)))
        tracks, vectors = self._snapshot(local_library)
        seeds = set(seed_ids)
        if not seeds:
            return [tracks[key] for key in random.sample(list(vectors), min(limit, len(vectors)))]
        references = []
        for key in dict.fromkeys(seed_ids):
            if key in tracks:
                vector = vectors.get(key) or self.fingerprint(key, local_library)
                if vector is not None:
                    references.append(vector)
        if not references:
            return []

        def ranked():
            for key, vector in vectors.items():
                if key not in seeds:
                    distance, ref = min((math.dist(vector, ref), ref) for ref in references)
                    yield distance, key, ref

        results = []
        for _, key, ref in heapq.nsmallest(limit, ranked()):
            score, label = vector_similarity(vectors[key], ref)
            results.append(dict(tracks[key], similarity=score, label=label))
        return results


def similar_tracks(seed_id, local_library, limit=10):
    return local_library.acoustic.similar_tracks(seed_id, local_library, limit)


def radio_tracks(seed_ids, local_library, limit=10):
    return local_library.acoustic.radio_tracks(seed_ids, local_library, limit)
