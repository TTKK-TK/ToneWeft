import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSpectrum, applyMasks, probeSpectrum, SPECTRUM_LIMITS } from '../core/spectrum.mjs';

const tau = 2 * Math.PI;
const near = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b} (±${eps})`);
const sampleWindow = (i, n) => Math.sin(Math.PI * (i + 0.5) / n) ** 2;
const tone = (length, hz, rate, amplitude = 1) => Float32Array.from({ length }, (_, i) => amplitude * Math.sin(tau * hz * i / rate));

// Independent O(N²) forward DFT, using the definition rather than butterflies.
function directFrame(channel, anchor, n) {
  return Array.from({ length: n }, (_, bin) => {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const x = (channel[anchor - n / 2 + i] ?? 0) * sampleWindow(i, n);
      const angle = tau * bin * i / n;
      re += x * Math.cos(angle); im -= x * Math.sin(angle);
    }
    return [re, im];
  });
}

function directResynthesis(channel, rate, n, mask) {
  const output = new Float64Array(channel.length), norm = new Float64Array(channel.length);
  const hop = n / 4;
  const blend = (distance, width) => width === 0 ? 1 : Math.sin(Math.PI / 2 * Math.min(1, distance / width)) ** 2;
  for (let anchor = 0; anchor < channel.length; anchor += hop) {
    const coeffs = directFrame(channel, anchor, n);
    const seconds = anchor / rate;
    for (let k = 0; k < n; k++) {
      const hz = Math.min(k, n - k) * rate / n;
      if (seconds < mask.start || seconds >= mask.end || hz < mask.low || hz > mask.high) continue;
      const temporal = blend(Math.min(seconds - mask.start, mask.end - seconds), mask.fadeTime);
      const spectral = blend(Math.min(hz - mask.low, mask.high - hz), mask.fadeHz);
      const scale = 10 ** (mask.gainDb * temporal * spectral / 20);
      coeffs[k][0] *= scale; coeffs[k][1] *= scale;
    }
    for (let i = 0; i < n; i++) {
      const sample = anchor - n / 2 + i;
      if (sample < 0 || sample >= channel.length) continue;
      let value = 0;
      for (let k = 0; k < n; k++) {
        const angle = tau * k * i / n;
        value += coeffs[k][0] * Math.cos(angle) - coeffs[k][1] * Math.sin(angle);
      }
      const win = sampleWindow(i, n);
      output[sample] += value * win / n;
      norm[sample] += win * win;
    }
  }
  return output.map((value, i) => value / norm[i]);
}

test('one-sided peak amplitude calibration handles an exact bin, DC, Nyquist and silence', () => {
  const n = 256, rate = 8192, length = 1024;
  const probe = (ch, frequency) => probeSpectrum([ch], rate, { time: 0.0625, frequency, fftSize: n }).dbFS;
  near(probe(tone(length, 1024, rate), 1024), 0, 1e-5);
  near(probe(tone(length, 1024, rate, 0.125), 1024), 20 * Math.log10(0.125), 1e-5);
  near(probe(new Float32Array(length).fill(0.5), 0), 20 * Math.log10(0.5), 1e-9);
  near(probe(Float32Array.from({ length }, (_, i) => i % 2 ? -1 : 1), rate / 2), 0, 1e-9);
  assert.equal(probe(new Float32Array(length), 1024), SPECTRUM_LIMITS.floorDb);
});

test('every natural grid cell matches a direct DFT including padded first and last frames', () => {
  const n = 32, rate = 1024;
  const channel = Float32Array.from({ length: 39 }, (_, i) => Math.sin(i * 0.47) + 0.28 * Math.cos(i * 0.23));
  const grid = analyzeSpectrum([channel], rate, { fftSize: n, maxColumns: 200, maxRows: 200 });
  assert.equal(grid.columns, 5); assert.equal(grid.rows, 17);
  for (let frame = 0; frame < grid.frames; frame++) {
    const raw = directFrame(channel, frame * grid.hopSize, n);
    for (let k = 0; k <= n / 2; k++) {
      const magnitude = Math.hypot(...raw[k]) * (k === 0 || k === n / 2 ? 1 : 2) / (n / 2);
      near(grid.db[k * grid.columns + frame], Math.max(-120, 20 * Math.log10(magnitude)), 1e-5);
    }
  }
  const edge = probeSpectrum([channel], rate, { fftSize: n, time: grid.duration, frequency: 509 });
  assert.equal(edge.frame, grid.frames - 1); assert.equal(edge.frequency, 512);
});

test('unmodified reconstruction covers first and last samples, very short clips and partial final hops', () => {
  for (const len of [1, 2, 15, 16, 17, 63, 64, 65, 127, 129, 307]) {
    const signal = Float32Array.from({ length: len }, (_, i) => i === 0 ? 0.91 : i === len - 1 ? -0.82 : Math.cos(i * 0.3));
    const out = applyMasks([signal], 48000, [], { fftSize: 64 })[0];
    assert.notEqual(out, signal); assert.equal(out.length, signal.length);
    for (let i = 0; i < len; i++) near(out[i], signal[i], 2e-7);
  }
  const loud = new Float32Array(100).fill(3.3e38);
  const roundTrip = applyMasks([loud], 1, [], { fftSize: 16 })[0];
  assert.ok(roundTrip.every((x, i) => x === loud[i]));
});

test('masked inverse FFT and both raised-cosine axes match direct complex resynthesis', () => {
  const signal = Float32Array.from({ length: 60 }, (_, i) => Math.sin(i * 0.3) * 0.6 + Math.cos(i * 2.1) * 0.3);
  const n = 16, rate = 64;
  const mask = { start: 0.125, end: 0.75, low: 0, high: 24, gainDb: -17, fadeTime: 0.15, fadeHz: 9 };
  const expected = directResynthesis(signal, rate, n, mask);
  const actual = applyMasks([signal], rate, [mask], { fftSize: n })[0];
  for (let i = 0; i < signal.length; i++) near(actual[i], expected[i], 1e-7);
  assert.ok(actual.some((x, i) => Math.abs(x - signal[i]) > 0.01));
});

test('a regional edit removes the intended tone while preserving an outside frequency and time', () => {
  const rate = 24000;
  const channel = Float32Array.from({ length: rate * 6 }, (_, i) =>
    0.5 * Math.sin(tau * 1500 * i / rate) + 0.2 * Math.cos(tau * 3000 * i / rate));
  const out = applyMasks([channel], rate, [{ start: 2, end: 5, low: 1400, high: 1600, gainDb: -30, fadeTime: 0.06, fadeHz: 35 }]);
  function delta(time, frequency) {
    return probeSpectrum(out, rate, { time, frequency }).dbFS - probeSpectrum([channel], rate, { time, frequency }).dbFS;
  }
  near(delta(3, 1500), -30, 0.001);
  near(delta(3, 3000), 0, 0.0001);
  near(delta(1, 1500), 0, 0.0001);
  const transition = delta(2.03, 1500);
  assert.ok(transition < -1 && transition > -29, String(transition));
});

test('overlapping masks add in dB, preserve independent opposite-phase channels and do not clip PCM', () => {
  const a = tone(521, 250, 2000, 1.4), b = a.map(v => -v / 2);
  const raw = probeSpectrum([a, b], 2000, { fftSize: 128, time: 0.1, frequency: 250 });
  near(raw.dbFS, 20 * Math.log10(1.4), 1e-5);
  near(raw.perChannelDbFS[1], raw.dbFS - 20 * Math.log10(2), 1e-5);
  const full = { start: 0, end: a.length / 2000, low: 0, high: 1000, gainDb: -6 };
  const edited = applyMasks([a, b], 2000, [full, { ...full, gainDb: -8 }], { fftSize: 128 });
  const ratio = 10 ** (-14 / 20);
  for (let i = 0; i < a.length; i++) { near(edited[0][i], a[i] * ratio); near(edited[1][i], b[i] * ratio); }
});

test('viewport aggregation preserves the strongest covered channel/bin/frame and pins silence to a finite floor', () => {
  const channels = [tone(211, 200, 1600, 0.4), tone(211, 350, 1600, 0.8)];
  const full = analyzeSpectrum(channels, 1600, { fftSize: 32, maxColumns: 100, maxRows: 100 });
  const small = analyzeSpectrum(channels, 1600, { fftSize: 32, maxColumns: 7, maxRows: 5 });
  assert.deepEqual([small.columns, small.rows, small.db.length], [7, 5, 35]);
  const reduced = new Float32Array(35).fill(-120);
  for (let k = 0; k < full.rows; k++) {
    for (let f = 0; f < full.columns; f++) {
      const at = Math.floor(k * 5 / full.rows) * 7 + Math.floor(f * 7 / full.columns);
      reduced[at] = Math.max(reduced[at], full.db[k * full.columns + f]);
    }
  }
  assert.deepEqual(small.db, reduced);
  const silence = analyzeSpectrum([new Float32Array(1)], 1);
  assert.ok(silence.db.every(x => x === -120));
});

test('invalid samples, FFT settings, geometry and masks fail without a partial return', () => {
  const good = [new Float32Array(40)];
  for (const fftSize of [1, 15, 33, 16384, NaN]) assert.throws(() => analyzeSpectrum(good, 1, { fftSize }));
  for (const rate of [-1, 0, 1.5, 385000, Infinity]) assert.throws(() => applyMasks(good, rate, []));
  for (const channels of [[], [new Float32Array()], [...good, new Float32Array(1)], new Array(9).fill(good[0]), [[0, 1]]]) {
    assert.throws(() => analyzeSpectrum(channels, 2));
  }
  assert.throws(() => analyzeSpectrum(new Array(8).fill(new Float32Array(1_500_001)), 8000), /limit/u);
  assert.throws(() => analyzeSpectrum([new Float32Array(700_000)], 8000, { maxRows: 1024, maxColumns: 4096 }), /cell limit/u);
  assert.throws(() => analyzeSpectrum([Float32Array.of(NaN)], 8000), /Non-finite/u);
  assert.throws(() => probeSpectrum(good, 8000, { time: 10, frequency: 3 }), /Probe/u);
  assert.throws(() => applyMasks(good, 8000, new Array(65).fill(null)), /64/u);
  const mask = { start: 0, end: 1, low: 0, high: 4000, gainDb: -24 };
  for (const bad of [{ low: 4000 }, { end: 0 }, { gainDb: 1 }, { gainDb: -121 }, { fadeTime: -1 }, { fadeHz: NaN }]) {
    assert.throws(() => applyMasks(good, 8000, [{ ...mask, ...bad }]));
  }
});
