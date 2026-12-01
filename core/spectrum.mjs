// All public times are seconds and all public frequencies are hertz.
export const SPECTRUM_LIMITS = Object.freeze({
  maxChannels: 8,
  maxSamples: 12_000_000,
  maxSampleRate: 384_000,
  maxMasks: 64,
  maxDisplayCells: 1_048_576,
  floorDb: -120,
});

function geometry(channels, sampleRate, fftSize) {
  if (!Array.isArray(channels) || !channels.length || channels.length > SPECTRUM_LIMITS.maxChannels) {
    throw new RangeError('Expected 1 to 8 PCM channels.');
  }
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > SPECTRUM_LIMITS.maxSampleRate) {
    throw new RangeError('Invalid integer sample rate.');
  }
  if (!Number.isInteger(fftSize) || fftSize < 16 || fftSize > 8192 || (fftSize & (fftSize - 1))) {
    throw new RangeError('FFT size must be a power of two from 16 to 8192.');
  }
  const length = channels[0]?.length;
  if (!length || length * channels.length > SPECTRUM_LIMITS.maxSamples) {
    throw new RangeError('Expected equal, nonempty Float32Array channels within the PCM sample limit.');
  }
  for (const channel of channels) {
    if (!(channel instanceof Float32Array) || channel.length !== length) throw new TypeError('Expected equal Float32Array channels.');
  }
  const hopSize = fftSize / 4;
  return {
    length, duration: length / sampleRate, sampleRate, fftSize, hopSize,
    frames: Math.ceil(length / hopSize), bins: fftSize / 2 + 1,
    frequencyStep: sampleRate / fftSize, frameStep: hopSize / sampleRate,
  };
}

function makePlan(n) {
  const rev = new Uint16Array(n);
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  const window = new Float64Array(n);
  const norm = new Float64Array(n / 4);
  for (let i = 0; i < n; i++) {
    rev[i] = (rev[i >> 1] >> 1) | ((i & 1) * (n >> 1));
    // A half-sample shift gives exact left/right symmetry and coherent gain 1/2.
    window[i] = (1 - Math.cos(2 * Math.PI * (i + 0.5) / n)) / 2;
    norm[i % norm.length] += window[i] ** 2;
    if (i < n / 2) {
      cos[i] = Math.cos(2 * Math.PI * i / n);
      sin[i] = Math.sin(2 * Math.PI * i / n);
    }
  }
  return { n, rev, cos, sin, window, norm, re: new Float64Array(n), im: new Float64Array(n) };
}

function transform({ n, rev, cos, sin, re, im }, inverse) {
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j <= i) continue;
    const r = re[i], m = im[i];
    re[i] = re[j];
    im[i] = im[j];
    re[j] = r;
    im[j] = m;
  }
  const direction = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let base = 0; base < n; base += size) {
      for (let j = 0; j < half; j++) {
        const left = base + j, right = left + half, k = j * step;
        const c = cos[k], s = direction * sin[k];
        const r = re[right] * c - im[right] * s;
        const m = re[right] * s + im[right] * c;
        re[right] = re[left] - r;
        im[right] = im[left] - m;
        re[left] += r;
        im[left] += m;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

function readFrame(plan, channel, start) {
  plan.re.fill(0);
  plan.im.fill(0);
  const lower = Math.max(0, -start), upper = Math.min(plan.n, channel.length - start);
  for (let i = lower; i < upper; i++) {
    const sample = channel[start + i];
    if (!Number.isFinite(sample)) throw new RangeError('Non-finite PCM sample.');
    plan.re[i] = sample * plan.window[i];
  }
  transform(plan, false);
}

function amplitudeSquared(plan, bin) {
  const scale = (bin === 0 || bin === plan.n / 2 ? 2 : 4) / plan.n;
  return (plan.re[bin] ** 2 + plan.im[bin] ** 2) * scale ** 2;
}

const dbFromPower = power => Math.max(SPECTRUM_LIMITS.floorDb, 10 * Math.log10(power));

/** Visit bounded, evenly distributed frames including both ends. The calibrated
 * max-channel power vector is reused and must be consumed before returning. */
export function visitPowerFrames(channels, sampleRate, fftSize, visit) {
  const g = geometry(channels, sampleRate, fftSize);
  // Long recordings can have unvisited samples between FFT frames.
  for (const channel of channels) for (const x of channel) {
    if (!Number.isFinite(x)) throw new RangeError('Non-finite PCM sample.');
  }
  const count = Math.min(g.frames, 8192, Math.floor(6_000_000 / g.bins));
  const spacing = (count > 1 ? (g.frames - 1) / (count - 1) : 1) * g.frameStep;
  const plan = makePlan(fftSize), powers = new Float64Array(g.bins);
  for (let j = 0; j < count; j++) {
    const frame = count === 1 ? 0 : Math.round(j * (g.frames - 1) / (count - 1));
    powers.fill(0);
    for (const channel of channels) {
      readFrame(plan, channel, frame * g.hopSize - fftSize / 2);
      for (let k = 0; k < g.bins; k++) powers[k] = Math.max(powers[k], amplitudeSquared(plan, k));
    }
    visit(powers, j, frame * g.frameStep, spacing);
  }
  return {...g, analyzedFrames: count, observationStep: spacing};
}

export function analyzeSpectrum(channels, sampleRate, { fftSize = 1024, maxColumns = 320, maxRows = 192 } = {}) {
  const g = geometry(channels, sampleRate, fftSize);
  if (!Number.isSafeInteger(maxColumns) || !Number.isSafeInteger(maxRows) || maxColumns < 1 || maxRows < 1) {
    throw new RangeError('Display dimensions must be positive integers.');
  }
  const columns = Math.min(maxColumns, g.frames), rows = Math.min(maxRows, g.bins);
  if (columns * rows > SPECTRUM_LIMITS.maxDisplayCells) throw new RangeError('Spectrogram exceeds the display cell limit.');
  const plan = makePlan(fftSize);
  const peaks = new Float64Array(columns * rows);
  const rowOffset = Uint32Array.from({ length: g.bins }, (_, k) => Math.floor(k * rows / g.bins) * columns);
  for (let frame = 0; frame < g.frames; frame++) {
    const column = Math.floor(frame * columns / g.frames);
    const start = frame * g.hopSize - fftSize / 2;
    for (const channel of channels) {
      readFrame(plan, channel, start);
      for (let k = 0; k < g.bins; k++) {
        const index = rowOffset[k] + column;
        const power = amplitudeSquared(plan, k);
        if (power > peaks[index]) peaks[index] = power;
      }
    }
  }
  return { ...g, columns, rows, db: Float32Array.from(peaks, dbFromPower), floorDb: SPECTRUM_LIMITS.floorDb };
}

export function probeSpectrum(channels, sampleRate, { time, frequency, fftSize = 1024 } = {}) {
  const g = geometry(channels, sampleRate, fftSize);
  if (!Number.isFinite(time) || time < 0 || time > g.duration ||
      !Number.isFinite(frequency) || frequency < 0 || frequency > sampleRate / 2) {
    throw new RangeError('Probe must be inside the recording and below or at Nyquist.');
  }
  const frame = Math.min(g.frames - 1, Math.round(time / g.frameStep));
  const bin = Math.min(g.bins - 1, Math.round(frequency / g.frequencyStep));
  const plan = makePlan(fftSize);
  const perChannelDbFS = channels.map(channel => {
    readFrame(plan, channel, frame * g.hopSize - fftSize / 2);
    return dbFromPower(amplitudeSquared(plan, bin));
  });
  return { frame, time: frame * g.frameStep, frequency: bin * g.frequencyStep, bin,
    dbFS: Math.max(...perChannelDbFS), perChannelDbFS };
}

function ramp(distance, fade) {
  if (fade === 0 || distance >= fade) return 1;
  return (1 - Math.cos(Math.PI * distance / fade)) / 2;
}

function prepareMasks(masks, g) {
  if (!Array.isArray(masks) || masks.length > SPECTRUM_LIMITS.maxMasks) {
    throw new RangeError('Expected a list of at most 64 rectangular masks.');
  }
  const prepared = [];
  for (const mask of masks) {
    if (!mask || typeof mask !== 'object') throw new TypeError('Expected a mask object.');
    const { start, end, low, high, gainDb, fadeTime = 0, fadeHz = 0 } = mask;
    if (![start, end, low, high, gainDb, fadeTime, fadeHz].every(Number.isFinite) ||
        start < 0 || end <= start || low < 0 || high <= low || gainDb < -120 || gainDb > 0 || fadeTime < 0 || fadeHz < 0) {
      throw new RangeError('Invalid mask bounds, gain or fade width.');
    }
    if (start >= g.duration || low > g.sampleRate / 2 || gainDb === 0) continue;
    const lo = Math.ceil(low / g.frequencyStep), hi = Math.min(g.bins - 1, Math.floor(high / g.frequencyStep));
    if (hi < lo) continue;
    const frequencyFade = Math.min(fadeHz, (high - low) / 2);
    const dbByBin = Float64Array.from({ length: hi - lo + 1 }, (_, i) => {
      const hz = (lo + i) * g.frequencyStep;
      return gainDb * ramp(Math.max(0, Math.min(hz - low, high - hz)), frequencyFade);
    });
    prepared.push({ start, end, timeFade: Math.min(fadeTime, (end - start) / 2), lo, dbByBin });
  }
  return prepared;
}

function gainsAt(time, masks, gains) {
  gains.fill(0);
  let active = false;
  for (const m of masks) {
    if (time < m.start || time >= m.end) continue;
    const weight = ramp(Math.min(time - m.start, m.end - time), m.timeFade);
    if (weight === 0) continue;
    active = true;
    for (let i = 0; i < m.dbByBin.length; i++) gains[m.lo + i] += weight * m.dbByBin[i];
  }
  if (active) {
    for (let k = 0; k < gains.length; k++) gains[k] = gains[k] === 0 ? 1 : 10 ** (gains[k] / 20);
  }
  return active;
}

function squaredWindowSum(plan, g, sample) {
  const half = plan.n / 2;
  // In the interior the same four window phases repeat every hop. At either
  // end only actually analyzed frames count towards the normalization.
  if (sample >= half && sample < (g.frames - 1) * g.hopSize - half) return plan.norm[sample % g.hopSize];
  const first = Math.max(0, Math.ceil((sample - half + 1) / g.hopSize));
  const last = Math.min(g.frames - 1, Math.floor((sample + half) / g.hopSize));
  let sum = 0;
  for (let f = first; f <= last; f++) sum += plan.window[sample - f * g.hopSize + half] ** 2;
  return sum;
}

export function applyMasks(channels, sampleRate, masks, { fftSize = 1024 } = {}) {
  const g = geometry(channels, sampleRate, fftSize);
  const prepared = prepareMasks(masks, g);
  const plan = makePlan(fftSize), gains = new Float64Array(g.bins);
  const output = channels.map(() => new Float32Array(g.length));
  const overlaps = channels.map(() => new Float64Array(fftSize));
  let written = 0;
  for (let frame = 0; frame < g.frames; frame++) {
    const start = frame * g.hopSize - fftSize / 2;
    const active = gainsAt(frame * g.frameStep, prepared, gains);
    for (let c = 0; c < channels.length; c++) {
      readFrame(plan, channels[c], start);
      if (active) {
        for (let k = 0; k < fftSize; k++) {
          const gain = gains[Math.min(k, fftSize - k)];
          plan.re[k] *= gain;
          plan.im[k] *= gain;
        }
      }
      transform(plan, true);
      const lo = Math.max(0, -start), hi = Math.min(fftSize, g.length - start);
      for (let i = lo; i < hi; i++) overlaps[c][(start + i) % fftSize] += plan.re[i] * plan.window[i];
    }
    // Future frames cannot touch samples before their first window sample.
    // Flush finished samples from the Float64 rings into the Float32 output.
    const until = frame + 1 === g.frames ? g.length : Math.min(g.length, Math.max(0, start + g.hopSize));
    for (; written < until; written++) {
      const norm = squaredWindowSum(plan, g, written), slot = written % fftSize;
      for (let c = 0; c < channels.length; c++) {
        output[c][written] = overlaps[c][slot] / norm;
        overlaps[c][slot] = 0;
        if (!Number.isFinite(output[c][written])) throw new RangeError('Reconstructed sample exceeds Float32 range.');
      }
    }
  }
  return output;
}
