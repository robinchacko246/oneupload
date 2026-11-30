"""Builds One Upload's built-in music tracks from scratch (pure synthesis, no samples),
so they are original works with no third-party copyright. Run: python tools/make_music.py
Writes public/music/<id>.mp3 (30 s each) and public/music/tracks.json."""
import json
import os
import subprocess
import sys
import wave

import numpy as np

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'music')
FFMPEG = subprocess.run(['node', '-e', "process.stdout.write(require('ffmpeg-static'))"], capture_output=True, text=True,
                        cwd=os.path.join(os.path.dirname(__file__), '..')).stdout
LENGTH = 30.0
rng = np.random.default_rng(7)

NOTE = {n: i for i, n in enumerate(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])}


def hz(name):
    """'A4' -> 440.0"""
    n, o = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((NOTE[n] + (o - 4) * 12 - 9) / 12)


def chord(root, kind='maj', octave=3):
    steps = {'maj': [0, 4, 7], 'min': [0, 3, 7], 'maj7': [0, 4, 7, 11], 'min7': [0, 3, 7, 10], 'dom7': [0, 4, 7, 10],
             'sus2': [0, 2, 7], 'add9': [0, 4, 7, 14]}[kind]
    base = hz(f'{root}{octave}')
    return [base * 2 ** (s / 12) for s in steps]


def t_of(n):
    return np.arange(int(n)) / SR


def env_adsr(n, a=0.01, d=0.1, s=0.7, r=0.2):
    n = int(n)
    e = np.ones(n) * s
    A, D, R = int(a * SR), int(d * SR), int(r * SR)
    A, D = min(A, n), min(D, max(0, n - A))
    e[:A] = np.linspace(0, 1, A, endpoint=False)
    e[A:A + D] = np.linspace(1, s, D, endpoint=False)
    if R and n > R:
        e[-R:] *= np.linspace(1, 0, R)
    return e


def lowpass(x, cutoff):
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):  # small arrays only (per note)
        acc = (1 - a) * x[i] + a * acc
        y[i] = acc
    return y


def fast_lowpass(x, cutoff):
    # one-pole lowpass via scipy-free cumulative trick (approximate, vectorised in blocks)
    a = np.exp(-2 * np.pi * cutoff / SR)
    from numpy.lib.stride_tricks import sliding_window_view  # noqa: F401 (keeps numpy-only)
    k = int(SR / cutoff * 2) | 1
    kernel = a ** np.arange(k)
    kernel /= kernel.sum()
    return np.convolve(x, kernel, mode='same')


def piano(f, dur, vel=0.6):
    n = int((dur + 1.2) * SR)
    t = t_of(n)
    sig = sum((0.6 ** h) * np.sin(2 * np.pi * f * (h + 1) * t * (1 + 0.0004 * h)) * np.exp(-t * (1.6 + h * 0.9)) for h in range(6))
    sig *= np.minimum(1, t / 0.004)
    return sig * vel


def epiano(f, dur, vel=0.5):
    n = int((dur + 0.8) * SR)
    t = t_of(n)
    mod = np.sin(2 * np.pi * f * 1.0 * t) * 1.2 * np.exp(-t * 3)
    sig = np.sin(2 * np.pi * f * t + mod) * np.exp(-t * 1.4)
    sig += 0.25 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t * 4)
    return sig * np.minimum(1, t / 0.006) * vel


def pluck(f, dur, vel=0.5, bright=6.0):
    n = int((dur + 0.4) * SR)
    t = t_of(n)
    sig = sum((1 / (h + 1)) * np.sin(2 * np.pi * f * (h + 1) * t) * np.exp(-t * (bright + h * 3)) for h in range(5))
    return sig * np.minimum(1, t / 0.002) * vel


def marimba(f, dur, vel=0.6):
    n = int((dur + 0.6) * SR)
    t = t_of(n)
    sig = np.sin(2 * np.pi * f * t) * np.exp(-t * 5) + 0.3 * np.sin(2 * np.pi * f * 4 * t) * np.exp(-t * 18)
    return sig * np.minimum(1, t / 0.002) * vel


def pad(freqs, dur, vel=0.18, cutoff=1800):
    n = int(dur * SR)
    t = t_of(n)
    sig = np.zeros(n)
    for f in freqs:
        for det in (-0.004, 0, 0.004):
            ph = rng.uniform(0, 2 * np.pi)
            # soft saw from 8 harmonics
            sig += sum(np.sin(2 * np.pi * f * (1 + det) * (h + 1) * t + ph) / (h + 1) ** 1.6 for h in range(8))
    sig = fast_lowpass(sig, cutoff)
    sig *= env_adsr(n, a=0.6, d=0.4, s=0.85, r=0.8)
    return sig / max(1, len(freqs)) * vel


def bass(f, dur, vel=0.5):
    n = int((dur + 0.05) * SR)
    t = t_of(n)
    sig = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t) + 0.1 * np.sin(2 * np.pi * 3 * f * t)
    return sig * env_adsr(n, a=0.005, d=0.15, s=0.6, r=0.06) * vel


def kick(vel=0.9):
    n = int(0.35 * SR)
    t = t_of(n)
    f = 45 + 110 * np.exp(-t * 30)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9) * vel


def snare(vel=0.4):
    n = int(0.22 * SR)
    t = t_of(n)
    noise = fast_lowpass(rng.standard_normal(n), 6000)
    return (noise * np.exp(-t * 18) + 0.4 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 25)) * vel


def clap(vel=0.35):
    n = int(0.2 * SR)
    t = t_of(n)
    noise = rng.standard_normal(n) - fast_lowpass(rng.standard_normal(n), 900)
    e = np.exp(-t * 22) + 0.6 * np.exp(-np.maximum(0, t - 0.012) * 40) * (t > 0.012)
    return noise * e * vel


def hat(vel=0.12, open_=False):
    n = int((0.25 if open_ else 0.06) * SR)
    t = t_of(n)
    noise = rng.standard_normal(n)
    noise = noise - fast_lowpass(noise, 7000)
    return noise * np.exp(-t * (12 if open_ else 60)) * vel


def shaker(vel=0.07):
    n = int(0.08 * SR)
    t = t_of(n)
    noise = rng.standard_normal(n) - fast_lowpass(rng.standard_normal(n), 5000)
    return noise * np.sin(np.pi * t / t[-1]) * vel


def tabla(f=180, vel=0.5):
    n = int(0.4 * SR)
    t = t_of(n)
    pitch = f * (1 + 0.5 * np.exp(-t * 40))
    return np.sin(2 * np.pi * np.cumsum(pitch) / SR) * np.exp(-t * 10) * vel


class Track:
    def __init__(self, bpm):
        self.bpm = bpm
        self.beat = 60 / bpm
        self.mix = np.zeros(int((LENGTH + 2) * SR))
        self.rev = np.zeros_like(self.mix)

    def add(self, sig, at_beats, send=0.2, pan=0.0):
        i = int(at_beats * self.beat * SR)
        if i >= len(self.mix):
            return
        sig = sig[: len(self.mix) - i]
        self.mix[i:i + len(sig)] += sig
        if send:
            self.rev[i:i + len(sig)] += sig * send

    @property
    def beats(self):
        return int(LENGTH / self.beat)

    def render(self, name):
        # simple reverb: a few feedback-free comb taps
        wet = np.zeros_like(self.rev)
        for d, g in ((0.031, 0.5), (0.047, 0.45), (0.071, 0.4), (0.113, 0.35), (0.167, 0.3), (0.241, 0.25), (0.337, 0.2)):
            k = int(d * SR)
            wet[k:] += self.rev[:-k] * g
        wet = fast_lowpass(wet, 5000)
        x = self.mix + wet * 0.6
        x = x[: int(LENGTH * SR)]
        # fades + soft limiting
        f_in, f_out = int(0.05 * SR), int(2.5 * SR)
        x[:f_in] *= np.linspace(0, 1, f_in)
        x[-f_out:] *= np.linspace(1, 0, f_out)
        x = x / (np.max(np.abs(x)) + 1e-9) * 0.98
        x = np.tanh(x * 1.4) / np.tanh(1.4)
        stereo = np.stack([x, np.roll(x, int(0.0007 * SR))], axis=1)
        pcm = (stereo * 0.89 * 32767).astype(np.int16)
        wav = os.path.join(OUT, f'{name}.wav')
        with wave.open(wav, 'wb') as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(pcm.tobytes())
        mp3 = os.path.join(OUT, f'{name}.mp3')
        subprocess.run([FFMPEG, '-y', '-v', 'error', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '160k',
                        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=9', mp3], check=True)
        os.remove(wav)
        print('wrote', mp3)


def sunny_pop():
    tr = Track(118)
    prog = [('C', 'maj'), ('G', 'maj'), ('A', 'min'), ('F', 'maj')]
    for bar in range(tr.beats // 4):
        root, kind = prog[bar % 4]
        c = chord(root, kind, 4)
        b0 = bar * 4
        tr.add(pad(chord(root, kind, 3), tr.beat * 4, vel=0.10), b0, send=0.3)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.9), b0)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.4), b0 + 1.5)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.9), b0 + 2)
        tr.add(bass(hz(f'{root}3') / 1, tr.beat * 0.4), b0 + 3.5, send=0)
        arp = [c[0], c[1], c[2], c[1] * 2, c[2], c[1], c[0] * 2, c[2]]
        for k, f in enumerate(arp):
            tr.add(pluck(f, tr.beat / 2, vel=0.22), b0 + k * 0.5, send=0.3)
        for k in range(4):
            tr.add(kick(), b0 + k, send=0)
            tr.add(hat(), b0 + k + 0.5, send=0)
        tr.add(clap(), b0 + 1, send=0.15)
        tr.add(clap(), b0 + 3, send=0.15)
        if bar % 2 == 1:
            mel = [c[2] * 2, c[1] * 2, c[0] * 2, c[1] * 2]
            for k, f in enumerate(mel):
                tr.add(pluck(f, tr.beat, vel=0.18, bright=3), b0 + k, send=0.4)
    tr.render('sunny-pop')


def lofi_chill():
    tr = Track(78)
    prog = [('D', 'min7'), ('G', 'dom7'), ('C', 'maj7'), ('A', 'min7')]
    swing = 0.08
    for bar in range(tr.beats // 4):
        root, kind = prog[bar % 4]
        b0 = bar * 4
        for f in chord(root, kind, 3):
            tr.add(epiano(f, tr.beat * 2, vel=0.16), b0 + 0.02, send=0.35)
            tr.add(epiano(f, tr.beat * 1, vel=0.11), b0 + 2.5 + swing, send=0.35)
        tr.add(bass(hz(f'{root}2'), tr.beat * 1.5, vel=0.42), b0)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.8, vel=0.35), b0 + 2.5 + swing)
        tr.add(kick(0.75), b0, send=0)
        tr.add(kick(0.55), b0 + 2.5 + swing, send=0)
        tr.add(snare(0.3), b0 + 1, send=0.1)
        tr.add(snare(0.3), b0 + 3, send=0.1)
        for k in range(8):
            tr.add(hat(0.07 if k % 2 else 0.1), b0 + k * 0.5 + (swing if k % 2 else 0), send=0)
        if bar % 4 in (1, 3):
            c = chord(root, kind, 5)
            for k, f in enumerate([c[2], c[1], c[0]]):
                tr.add(epiano(f, tr.beat, vel=0.12), b0 + 1 + k * 0.75, send=0.5)
    # gentle vinyl crackle
    n = len(tr.mix)
    crackle = (rng.random(n) > 0.9993) * rng.standard_normal(n) * 0.08
    tr.mix += fast_lowpass(crackle, 4000) + fast_lowpass(rng.standard_normal(n), 300) * 0.004
    tr.render('lofi-chill')


def elegant_piano():
    tr = Track(70)
    prog = [('A', 'min'), ('F', 'maj7'), ('C', 'maj'), ('G', 'sus2')]
    for bar in range(tr.beats // 4):
        root, kind = prog[bar % 4]
        b0 = bar * 4
        c = chord(root, kind, 3)
        tr.add(piano(hz(f'{root}2'), tr.beat * 4, vel=0.35), b0, send=0.45)
        pattern = [c[0], c[1] * 2 if len(c) > 1 else c[0] * 2, c[2], c[1] * 2, c[2] * 2, c[1] * 2, c[2], c[1] * 2]
        for k, f in enumerate(pattern):
            tr.add(piano(f, tr.beat / 2, vel=0.22 if k % 2 else 0.28), b0 + k * 0.5, send=0.45)
        tr.add(pad(chord(root, kind, 4), tr.beat * 4, vel=0.05, cutoff=1200), b0, send=0.6)
        if bar % 2 == 0:
            top = chord(root, kind, 5)
            tr.add(piano(top[-1], tr.beat * 2, vel=0.2), b0 + 2, send=0.6)
    tr.render('elegant-piano')


def fresh_clean():
    tr = Track(112)
    prog = [('F', 'maj'), ('C', 'maj'), ('D', 'min'), ('A#', 'maj')]
    mel_steps = [0, 4, 7, 12, 7, 4, 9, 7]
    for bar in range(tr.beats // 4):
        root, kind = prog[bar % 4]
        b0 = bar * 4
        c = chord(root, kind, 4)
        for k in range(8):
            f = c[0] * 2 ** (mel_steps[(k + bar) % 8] / 12)
            tr.add(marimba(f, tr.beat / 2, vel=0.26), b0 + k * 0.5, send=0.25)
        tr.add(pad(chord(root, kind, 3), tr.beat * 4, vel=0.08, cutoff=2400), b0, send=0.3)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.45, vel=0.4), b0)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.45, vel=0.35), b0 + 1.5)
        tr.add(bass(hz(f'{root}2'), tr.beat * 0.45, vel=0.4), b0 + 2)
        tr.add(bass(hz(f'{root}3'), tr.beat * 0.45, vel=0.3), b0 + 3)
        tr.add(kick(0.7), b0, send=0)
        tr.add(kick(0.6), b0 + 2, send=0)
        tr.add(clap(0.25), b0 + 1, send=0.2)
        tr.add(clap(0.25), b0 + 3, send=0.2)
        for k in range(16):
            tr.add(shaker(0.06 if k % 2 else 0.08), b0 + k * 0.25, send=0)
    tr.render('fresh-clean')


def festive():
    tr = Track(100)
    # D major pentatonic melody over a drone, with tabla-style hits
    scale = [hz(n) for n in ['D5', 'E5', 'F#5', 'A5', 'B5', 'D6']]
    phrase = [0, 1, 2, 3, 2, 1, 2, 0, 3, 4, 5, 4, 3, 2, 1, 0]
    prog = [('D', 'maj'), ('G', 'maj'), ('A', 'maj'), ('D', 'maj')]
    for bar in range(tr.beats // 4):
        root, kind = prog[bar % 4]
        b0 = bar * 4
        tr.add(pad([hz('D3'), hz('A3')], tr.beat * 4, vel=0.08, cutoff=1500), b0, send=0.3)
        tr.add(pad(chord(root, kind, 4), tr.beat * 4, vel=0.06, cutoff=2200), b0, send=0.3)
        for k in range(4):
            i = phrase[(bar * 4 + k) % len(phrase)]
            tr.add(pluck(scale[i], tr.beat, vel=0.25, bright=4), b0 + k, send=0.35)
            if bar % 2:
                tr.add(pluck(scale[min(5, i + 1)], tr.beat / 2, vel=0.14, bright=5), b0 + k + 0.5, send=0.35)
        for k, (pos, f, v) in enumerate([(0, 110, 0.6), (0.75, 220, 0.35), (1.5, 240, 0.35), (2, 110, 0.55), (2.5, 260, 0.3), (3, 220, 0.4), (3.5, 250, 0.3)]):
            tr.add(tabla(f, v), b0 + pos, send=0.1)
        tr.add(bass(hz(f'{root}2'), tr.beat * 1.8, vel=0.35), b0)
        tr.add(kick(0.55), b0, send=0)
        tr.add(kick(0.45), b0 + 2, send=0)
        for k in range(8):
            tr.add(shaker(0.05), b0 + k * 0.5 + 0.25, send=0)
    tr.render('festive-celebration')


def calm_glow():
    tr = Track(60)
    prog = [('E', 'add9'), ('C', 'maj7'), ('G', 'add9'), ('D', 'sus2')]
    for bar in range(tr.beats // 4):
        root, kind = prog[bar % 4]
        b0 = bar * 4
        tr.add(pad(chord(root, kind, 3), tr.beat * 4.6, vel=0.16, cutoff=1400), b0, send=0.6)
        top = chord(root, kind, 5)
        for k, f in enumerate([top[0], top[2], top[1]]):
            tr.add(piano(f, tr.beat * 1.5, vel=0.12), b0 + 0.5 + k * 1.25, send=0.7)
        tr.add(bass(hz(f'{root}2'), tr.beat * 3.5, vel=0.2), b0, send=0.2)
    tr.render('calm-glow')


TRACKS = [
    ('sunny-pop', 'Sunny Pop', 'Upbeat, happy', sunny_pop),
    ('fresh-clean', 'Fresh & Clean', 'Bright, bouncy', fresh_clean),
    ('lofi-chill', 'Lo-fi Chill', 'Relaxed beat', lofi_chill),
    ('elegant-piano', 'Elegant Piano', 'Soft, classy', elegant_piano),
    ('festive-celebration', 'Festive Celebration', 'Festival, Kerala vibe', festive),
    ('calm-glow', 'Calm Glow', 'Calm, dreamy', calm_glow),
]

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    only = sys.argv[1:]
    for tid, _, _, fn in TRACKS:
        if not only or tid in only:
            fn()
    meta = [{'id': tid, 'name': name, 'mood': mood, 'file': f'/music/{tid}.mp3'} for tid, name, mood, _ in TRACKS]
    src = os.path.join(os.path.dirname(__file__), '..', 'src', 'musicTracks.js')
    with open(src, 'w', encoding='utf-8') as f:
        f.write('// Generated by tools/make_music.py: the built-in music (files in public/music).
')
        f.write('export const MUSIC_TRACKS = ' + json.dumps(meta, indent=2) + ';
')
    with open(os.path.join(OUT, 'tracks.json'), 'w', encoding='utf-8') as f:
        json.dump({'note': 'Original tracks made by One Upload (tools/make_music.py). Free to use anywhere, no credit needed.', 'tracks': meta}, f, indent=2)
