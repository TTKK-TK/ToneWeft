import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decodeWav, encodeWav } from '../core/wav.mjs';

const sampleRate = 24000,
  duration = 8,
  tau = 2 * Math.PI;
// Score entries carry onset (seconds), MIDI note, length and pan (left = -1).
const keys = [
  [0, 62, 0.61, -0.5],
  [0.5, 69, 0.38, 0.28],
  [0.875, 72, 0.41, -0.14],
  [1.375, 67, 0.5, 0.64],
  [1.875, 65, 0.33, -0.42],
  [2.25, 69, 0.3, 0.15],
  [2.625, 74, 0.51, 0.55],
  [3.25, 72, 0.39, -0.33],
  [3.625, 67, 0.3, 0.35],
  [4, 65, 0.6, -0.55],
  [4.5, 72, 0.42, 0.12],
  [4.875, 76, 0.46, 0.55],
  [5.5, 74, 0.37, -0.29],
  [5.875, 69, 0.35, 0.25],
  [6.25, 67, 0.61, -0.5],
  [6.875, 65, 0.4, 0.48],
  [7.375, 62, 0.6, -0.05],
];
const bass = [
  [0, 38],
  [1, 38],
  [1.5, 45],
  [2, 41],
  [3, 41],
  [3.5, 36],
  [4, 43],
  [5, 43],
  [5.5, 41],
  [6, 36],
  [7, 38],
];
const frequency = (midi) => 440 * 2 ** ((midi - 69) / 12);
const round = (x, places = 5) => Number(x.toFixed(places));
const db = (a) => round(20 * Math.log10(Math.max(1e-12, a)), 3);

function note(channels, start, length, pan, sample) {
  const first = Math.round(start * sampleRate),
    last = Math.min(channels[0].length, Math.round((start + length) * sampleRate));
  const left = Math.cos(((pan + 1) * Math.PI) / 4),
    right = Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = first; i < last; i++) {
    const u = (i - first) / sampleRate;
    const value = sample(u) * Math.min(1, (last - 1 - i) / (sampleRate * 0.018));
    channels[0][i] += value * left;
    channels[1][i] += value * right;
  }
}

function level(channel, start, length, hz) {
  const first = Math.round(start * sampleRate),
    n = Math.round(length * sampleRate);
  let s = 0,
    c = 0;
  for (let i = 0; i < n; i++) {
    const a = (tau * hz * i) / sampleRate;
    s += channel[first + i] * Math.sin(a);
    c += channel[first + i] * Math.cos(a);
  }
  return db((2 * Math.hypot(s, c)) / n);
}

/** Build the PCM samples and their JSON annotations entirely in memory. */
export function makeDemo() {
  const channels = Array.from({ length: 2 }, () => new Float32Array(sampleRate * duration));
  for (const [start, midi, length, pan] of keys) {
    const f = frequency(midi);
    note(channels, start, length, pan, (u) => {
      const a = tau * f * u,
        onset = 1 - Math.exp(-u * 240);
      return (
        0.42 *
        onset *
        (Math.exp(-u * 4.9) * Math.sin(a) +
          0.34 * Math.exp(-u * 11) * Math.sin(2 * a) +
          0.18 * Math.exp(-u * 19) * Math.sin(3.03 * a) +
          0.11 * Math.exp(-u * 25) * Math.sin(4.71 * a))
      );
    });
  }
  for (const [start, midi] of bass) {
    const f = frequency(midi);
    note(channels, start, 0.48, -0.12, (u) => {
      const a = tau * f * u;
      return (
        0.32 * (1 - Math.exp(-u * 140)) * Math.exp(-u * 6.1) * (Math.sin(a) + 0.16 * Math.sin(2 * a))
      );
    });
  }
  let noiseState = 0x8fd31623;
  for (let step = 0; step < 32; step++) {
    if (step % 8 === 0 || step % 8 === 7) continue;
    const amplitude = step % 4 === 2 ? 0.17 : 0.075;
    let prior = 0;
    note(channels, step * 0.25, 0.09, step % 2 ? 0.64 : -0.57, (u) => {
      noiseState ^= noiseState << 13;
      noiseState ^= noiseState >>> 17;
      noiseState ^= noiseState << 5;
      const white = (noiseState >>> 0) / 2147483648 - 1,
        high = white - prior;
      prior = white;
      return amplitude * (1 - Math.exp(-u * 900)) * Math.exp(-u * 77) * high;
    });
  }
  const interference = {
    start: 2,
    end: 5,
    frequency: 1500,
    edgeSeconds: 0.025,
    peakAmplitude: [0.19, 0.145],
  };
  for (let i = interference.start * sampleRate; i < interference.end * sampleRate; i++) {
    const t = i / sampleRate,
      a = tau * interference.frequency * (t - interference.start);
    const fade = Math.min(
      1,
      (t - interference.start) / interference.edgeSeconds,
      (interference.end - t) / interference.edgeSeconds,
    );
    const envelope = 0.5 - 0.5 * Math.cos(Math.PI * fade);
    channels[0][i] += interference.peakAmplitude[0] * envelope * Math.sin(a);
    channels[1][i] += interference.peakAmplitude[1] * envelope * Math.sin(a + 0.45);
  }
  const wav = encodeWav(channels, sampleRate);
  const stored = decodeWav(wav);
  const measurements = stored.channels.map((ch) => {
    let peak = 0,
      squares = 0;
    for (const x of ch) {
      peak = Math.max(peak, Math.abs(x));
      squares += x * x;
    }
    return {
      peakDbFS: db(peak),
      rmsDbFS: db(Math.sqrt(squares / ch.length)),
      toneBeforeDbFS: level(ch, 1.25, 0.2, 1500),
      toneDuringDbFS: level(ch, 3.25, 0.2, 1500),
    };
  });
  const metadata = {
    title: 'Copper Steps',
    titleZh: '铜阶',
    duration,
    sampleRate,
    frames: stored.frames,
    channels: 2,
    interference,
    masks: [{ start: 2, end: 5, low: 1400, high: 1600, gainDb: -30, fadeTime: 0.06, fadeHz: 35 }],
    landmarks: [
      { voice: 'keys', start: 0, end: 0.61, frequency: round(frequency(62)), note: 'D4' },
      { voice: 'bass', start: 2, end: 2.48, frequency: round(frequency(41)), note: 'F2' },
      { voice: 'interference', start: 2, end: 5, frequency: 1500 },
      { voice: 'keys', start: 4.875, end: 5.335, frequency: round(frequency(76)), note: 'E5' },
      { voice: 'keys', start: 7.375, end: 7.975, frequency: round(frequency(62)), note: 'D4' },
    ],
    measurement: {
      source: 'decoded PCM16',
      toneHz: 1500,
      duration: 0.2,
      beforeStart: 1.25,
      duringStart: 3.25,
      left: measurements[0],
      right: measurements[1],
    },
  };
  return { wav, metadata };
}

async function main(args) {
  if (args.length && (args.length !== 2 || args[0] !== '--out' || !args[1]))
    throw new Error('Usage: node tools/make-demo.mjs [--out DIRECTORY]');
  const destination = args.length
    ? resolve(args[1])
    : fileURLToPath(new URL('../assets/', import.meta.url));
  const { wav, metadata } = makeDemo();
  await mkdir(destination, { recursive: true });
  await writeFile(resolve(destination, 'demo.wav'), wav);
  await writeFile(resolve(destination, 'demo.json'), JSON.stringify(metadata, null, 2) + '\n');
  console.log(
    'Wrote demo.wav and demo.json (' +
      metadata.frames +
      ' stereo PCM16 frames at ' +
      sampleRate +
      ' Hz).',
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
