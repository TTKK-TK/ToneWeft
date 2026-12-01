import { visitPowerFrames } from './spectrum.mjs';

export const SCAN_DEFAULTS = Object.freeze({
  fftSize: 1024,
  minDuration: 0.7,
  maxGap: 0.08,
  prominenceDb: 15,
  minDbFS: -55,
  limit: 12,
});
const perFrameLimit = 32;
const db = (power) => 10 * Math.log10(Math.max(1e-12, power));

function settings(input) {
  const config = { ...SCAN_DEFAULTS, ...input };
  for (const [name, low, high] of [
    ['minDuration', 0.05, 3600],
    ['maxGap', 0, 1],
    ['prominenceDb', 3, 90],
    ['minDbFS', -110, 0],
    ['limit', 1, 32],
  ]) {
    if (!Number.isFinite(config[name]) || config[name] < low || config[name] > high)
      throw new RangeError(name + ' must be between ' + low + ' and ' + high + '.');
  }
  if (!Number.isInteger(config.limit)) throw new RangeError('limit must be an integer.');
  return config;
}

// Compare with the median of neighboring bin powers, ignoring the central
// Hann main lobe. A separate nearby peak need not raise the entire background.
function peaksAt(power, floor, contrast) {
  const peaks = [],
    neighbors = [];
  for (let k = 2; k < power.length - 2; k++) {
    const p = power[k];
    if (p < floor || p <= power[k - 1] || p < power[k + 1]) continue;
    neighbors.length = 0;
    for (let offset = 3; offset <= 9; offset++) {
      if (k - offset >= 0) neighbors.push(power[k - offset]);
      if (k + offset < power.length) neighbors.push(power[k + offset]);
    }
    neighbors.sort((a, b) => a - b);
    const mid = Math.floor(neighbors.length / 2);
    const background = Math.max(
      1e-12,
      (neighbors[mid] + neighbors[Math.floor((neighbors.length - 1) / 2)]) / 2,
    );
    if (p < contrast * background) continue;
    const left = db(power[k - 1]),
      center = db(p),
      right = db(power[k + 1]),
      bend = left - 2 * center + right;
    const shift = bend < 0 ? Math.max(-0.5, Math.min(0.5, (left - right) / (2 * bend))) : 0;
    peaks.push({ bin: k + shift, power: p, contrast: db(p / background) });
  }
  return peaks.sort((a, b) => b.power - a.power || a.bin - b.bin);
}

function order(a, b) {
  return (
    b.duration * b.coverage - a.duration * a.coverage ||
    b.meanDbFS - a.meanDbFS ||
    a.frequency - b.frequency ||
    a.start - b.start
  );
}

/** Locate stationary, locally prominent narrowband intervals in the original PCM. */
export function scanTones(channels, sampleRate, options = {}) {
  const cfg = settings(options),
    hz = sampleRate / cfg.fftSize;
  const clip = channels?.[0]?.length / sampleRate;
  const floor = 10 ** (cfg.minDbFS / 10),
    contrast = 10 ** (cfg.prominenceDb / 10);
  const best = [];
  let active = [],
    total = 0,
    droppedPeaks = 0,
    evictedTracks = 0,
    spacing = 0,
    lastObserved = -1;
  function finish(t, atEnd = false) {
    const start = Math.max(0, t.start - spacing / 2),
      end = atEnd && t.last === lastObserved ? clip : Math.min(clip, t.end + spacing / 2);
    const duration = end - start,
      coverage = t.count / (t.last - t.first + 1);
    if (t.count < 4 || duration + 1e-12 < cfg.minDuration || coverage < 0.75 || t.max - t.min > 1.5)
      return;
    const frequency = (t.binSum / t.count) * hz;
    const low = Math.max(0, (t.min - 2) * hz),
      high = Math.min(sampleRate / 2, (t.max + 2) * hz);
    const event = {
      start,
      end,
      duration,
      frequency,
      lowFrequency: t.min * hz,
      highFrequency: t.max * hz,
      meanDbFS: db(t.powerSum / t.count),
      peakDbFS: db(t.peak),
      meanProminenceDb: t.contrastSum / t.count,
      observations: t.count,
      coverage,
      mask: {
        start,
        end,
        low,
        high,
        gainDb: -18,
        fadeTime: Math.min(0.03, duration / 4),
        fadeHz: Math.min(hz / 2, (high - low) / 4),
      },
    };
    total++;
    best.push(event);
    best.sort(order);
    if (best.length > cfg.limit) best.pop();
  }
  const g = visitPowerFrames(channels, sampleRate, cfg.fftSize, (power, j, time, step) => {
    spacing = step;
    lastObserved = j;
    const ongoing = [];
    for (const t of active) {
      // Integer frame gap avoids rounding errors in variable observation spacing.
      if ((j - t.last - 1) * step > cfg.maxGap + 1e-9) finish(t);
      else ongoing.push(t);
    }
    active = ongoing;
    const peaks = peaksAt(power, floor, contrast);
    droppedPeaks += Math.max(0, peaks.length - perFrameLimit);
    const used = new Set();
    for (const p of peaks.slice(0, perFrameLimit)) {
      let match = null,
        distance = 1.25;
      for (const t of active) {
        const d = Math.abs(t.bin - p.bin);
        if (!used.has(t) && d <= distance) {
          distance = d;
          match = t;
        }
      }
      if (!match) {
        match = {
          first: j,
          start: time,
          count: 0,
          binSum: 0,
          powerSum: 0,
          peak: 0,
          contrastSum: 0,
          min: p.bin,
          max: p.bin,
        };
        active.push(match);
      }
      used.add(match);
      match.bin = p.bin;
      match.last = j;
      match.end = time;
      match.count++;
      match.binSum += p.bin;
      match.powerSum += p.power;
      match.contrastSum += p.contrast;
      match.peak = Math.max(match.peak, p.power);
      match.min = Math.min(match.min, p.bin);
      match.max = Math.max(match.max, p.bin);
    }
    if (active.length > 64) {
      active.sort((a, b) => b.last - a.last || b.count - a.count || b.peak - a.peak);
      const evicted = active.splice(64);
      evictedTracks += evicted.length;
      for (const t of evicted) finish(t);
    }
  });
  for (const t of active) finish(t, true);
  return {
    candidates: best,
    totalCandidates: total,
    droppedPeaks,
    evictedTracks,
    fftSize: g.fftSize,
    sampleRate: g.sampleRate,
    duration: g.duration,
    frequencyStep: g.frequencyStep,
    analysisFrames: g.analyzedFrames,
    availableFrames: g.frames,
    observationStep: g.observationStep,
    settings: cfg,
  };
}
