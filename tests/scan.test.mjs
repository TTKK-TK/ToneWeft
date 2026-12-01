import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { scanTones } from '../core/scan.mjs';
import { decodeWav } from '../core/wav.mjs';

const sr = 8192,
  fftSize = 512,
  stepHz = sr / fftSize,
  tau = 2 * Math.PI;
const channel = (seconds, sample) =>
  Float32Array.from({ length: Math.round(seconds * sr) }, (_, i) => sample(i / sr, i));
const detect = (channels, options = {}) => scanTones(channels, sr, { fftSize, ...options });
const match = (result, hz) => result.candidates.filter((c) => Math.abs(c.frequency - hz) < stepHz / 2);
test('a higher-resolution FFT detects low mains-frequency hum in a 48 kHz recording', () => {
  const rate = 48000,
    ch = Float32Array.from({ length: 2 * rate }, (_, i) => 0.22 * Math.sin((tau * 60 * i) / rate));
  const result = scanTones([ch], rate, { fftSize: 4096 });
  assert.ok(result.candidates.some((c) => Math.abs(c.frequency - 60) < 1 && c.duration > 1.8));
});

test('full-span off-bin sinusoid has calibrated power, correct bounds and a reversible mask suggestion', () => {
  const hz = 701.3,
    ch = channel(2.013, (t) => 0.32 * Math.sin(tau * hz * t)),
    before = ch.slice();
  const result = detect([ch]),
    [tone] = match(result, hz);
  assert.ok(tone);
  assert.equal(tone.start, 0);
  assert.equal(tone.end, ch.length / sr);
  assert.ok(Math.abs(tone.frequency - hz) < 1);
  assert.ok(Math.abs(tone.meanDbFS - 20 * Math.log10(0.32)) < 1.6);
  assert.ok(tone.meanProminenceDb > 30 && tone.coverage > 0.95);
  assert.ok(tone.mask.low < hz - stepHz && tone.mask.high > hz + stepHz);
  assert.deepEqual(ch, before);
});

test('independent channels preserve opposite phase and two simultaneous stationary tones', () => {
  const left = channel(3, (t) => 0.3 * Math.sin(tau * 640 * t) + 0.12 * Math.sin(tau * 1056 * t));
  const both = detect([left, Float32Array.from(left, (v) => -v)]);
  for (const hz of [640, 1056]) {
    const [tone] = match(both, hz);
    assert.ok(tone);
    assert.equal(tone.duration, 3);
  }
  const rightOnly = detect([new Float32Array(left.length), left]);
  assert.deepEqual(rightOnly.candidates, both.candidates);
  const limited = detect([left], { limit: 1 });
  assert.equal(limited.candidates.length, 1);
  assert.ok(limited.totalCandidates >= 2);
});

test('brief outages bridge; clearly separated sustained intervals remain separate', () => {
  const x = channel(4, (t) =>
    (t > 0.22 && t < 1.22) || (t > 1.27 && t < 2.15) || (t > 2.6 && t < 3.72)
      ? 0.27 * Math.sin(tau * 960 * t)
      : 0,
  );
  const intervals = match(detect([x], { maxGap: 0.1 }), 960).sort((a, b) => a.start - b.start);
  assert.equal(intervals.length, 2);
  assert.ok(Math.abs(intervals[0].start - 0.22) < 0.06 && Math.abs(intervals[0].end - 2.15) < 0.06);
  assert.ok(Math.abs(intervals[1].start - 2.6) < 0.06 && Math.abs(intervals[1].end - 3.72) < 0.06);
});

test('silence, DC, Nyquist, isolated impulses and drifting chirps do not become long flat lines', () => {
  const silence = channel(2, () => 0),
    dc = channel(2, () => 0.5),
    nyquist = channel(2, (_, i) => (i % 2 ? 0.5 : -0.5));
  const pulses = channel(2, (_, i) => (i % 2000 === 0 ? 0.7 : 0));
  const chirp = channel(2, (t) => 0.3 * Math.sin(tau * (400 * t + 180 * t * t)));
  for (const x of [silence, dc, nyquist, pulses, chirp]) assert.equal(detect([x]).candidates.length, 0);
  const wobble = channel(2, (t) => 0.25 * Math.sin(tau * 576 * t + 0.4 * Math.sin(tau * 1.5 * t)));
  assert.ok(match(detect([wobble]), 576)[0]?.duration > 1.95);
});

test('a broad noise bed can mask a weak line; a transient in deterministic noise does not persist', () => {
  let state = 123;
  const noise = channel(3, (t) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return 0.18 * (state / 2147483648 - 1) + (t > 1 && t < 1.07 ? 0.6 * Math.sin(tau * 960 * t) : 0);
  });
  assert.equal(detect([noise]).totalCandidates, 0);
  const strong = Float32Array.from(noise, (v, i) => v + 0.32 * Math.sin((tau * 536 * i) / sr));
  assert.ok(match(detect([strong]), 536)[0]?.duration > 2.9);
});

test('scan bounds, invalid settings and finite samples also apply to skipped intervals', () => {
  const zero = new Float32Array(140000),
    result = scanTones([zero], sr, { fftSize: 16 });
  assert.ok(result.analysisFrames < result.availableFrames && result.analysisFrames <= 8192);
  assert.equal(result.totalCandidates, 0);
  for (const cfg of [
    { minDuration: 0 },
    { maxGap: -1 },
    { limit: 100 },
    { limit: 1.5 },
    { prominenceDb: Infinity },
    { minDbFS: 2 },
    { fftSize: 81 },
  ]) {
    assert.throws(() => detect([zero], cfg));
  }
  zero[31] = NaN;
  assert.throws(() => scanTones([zero], sr, { fftSize: 16 }), /Non-finite/);
});

test('blind scan independently recovers the authored demo frequency and onset/offset', async () => {
  const wav = decodeWav(await readFile(new URL('../assets/demo.wav', import.meta.url)));
  const { interference } = JSON.parse(
    await readFile(new URL('../assets/demo.json', import.meta.url), 'utf8'),
  );
  // Only decoded audio enters the detector. The annotations are the external reference.
  const result = scanTones(wav.channels, wav.sampleRate),
    top = result.candidates[0];
  assert.ok(Math.abs(top.frequency - interference.frequency) < 2);
  assert.ok(
    Math.abs(top.start - interference.start) < 0.05 && Math.abs(top.end - interference.end) < 0.05,
  );
  assert.ok(
    result.candidates.some((c) => c.frequency < 130),
    'the scan also finds part of the intentional bass line',
  );
  // A direct coherent projection checks the candidate frequency in stored PCM without FFT helper code.
  const n = 4800,
    hz = interference.frequency,
    first = 3 * wav.sampleRate;
  let s = 0,
    c = 0;
  for (let i = 0; i < n; i++) {
    const x = wav.channels[0][first + i],
      a = (tau * hz * i) / wav.sampleRate;
    s += x * Math.sin(a);
    c += x * Math.cos(a);
  }
  const level = 20 * Math.log10((2 * Math.hypot(s, c)) / n);
  assert.ok(Math.abs(top.meanDbFS - level) < 1);
  const windows = [],
    hop = 240,
    width = 480;
  for (let from = 0; from + width <= wav.frames; from += hop) {
    let a = 0,
      b = 0;
    for (let i = 0; i < width; i++) {
      const v = wav.channels[0][from + i],
        phase = (tau * hz * i) / wav.sampleRate;
      a += v * Math.sin(phase);
      b += v * Math.cos(phase);
    }
    if (20 * Math.log10((2 * Math.hypot(a, b)) / width) > -25)
      windows.push((from + width / 2) / wav.sampleRate);
  }
  assert.deepEqual([windows[0], windows.at(-1)], [2.01, 4.99]);
  assert.equal(windows.length, 299);
  assert.ok(Math.abs(top.start - windows[0]) < 0.03 && Math.abs(top.end - windows.at(-1)) < 0.03);
});
