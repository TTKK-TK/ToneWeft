#!/usr/bin/env node
import { link, lstat, mkdtemp, open, rmdir, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { deflateSync } from 'node:zlib';
import { colorAt } from '../core/palette.mjs';
import { scanTones, SCAN_DEFAULTS } from '../core/scan.mjs';
import { analyzeSpectrum, applyMasks, probeSpectrum, SPECTRUM_LIMITS } from '../core/spectrum.mjs';
import { decodeWav, encodeWav, WAV_LIMITS } from '../core/wav.mjs';

const help = `ToneWeft · local WAV spectrogram and rectangular gain masks

node tools/toneweft.mjs inspect INPUT.wav [--time SECONDS --frequency HZ] [--fft-size N]
node tools/toneweft.mjs scan INPUT.wav [--min-duration SECONDS] [--gap SECONDS] [--prominence DB] [--min-db=-55] [--limit N] [--fft-size N]
node tools/toneweft.mjs render INPUT.wav --masks MASKS.json --out RESULT.wav [--fft-size N]
node tools/toneweft.mjs spectrogram INPUT.wav --out IMAGE.png [--columns N] [--rows N] [--fft-size N]

New outputs only. Each successful command prints JSON to stdout. WAV and image data go to --out.
The default FFT size is 1024. The default PNG fits within 640 columns × 384 rows.
Use -- before a positional filename that starts with a dash. Run a command with --help to see this text.
`;
const flags = {
  inspect: ['time', 'frequency', 'fft-size'],
  scan: ['min-duration', 'gap', 'prominence', 'min-db', 'limit', 'fft-size'],
  render: ['masks', 'out', 'fft-size'],
  spectrogram: ['out', 'columns', 'rows', 'fft-size'],
};

function argumentsFor(args) {
  if (args[0] === '--help' || args[0] === '-h') return null;
  const [command, ...rest] = args;
  if (!Object.hasOwn(flags, command))
    throw new Error('Expected inspect, scan, render or spectrogram. Use --help for syntax.');
  const options = Object.fromEntries(flags[command].map((name) => [name, { type: 'string' }]));
  options.help = { type: 'boolean', short: 'h' };
  const { values, positionals, tokens } = parseArgs({
    args: rest,
    options,
    strict: true,
    allowPositionals: true,
    tokens: true,
  });
  if (values.help) return null;
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error('Repeated option --' + token.name + '.');
    seen.add(token.name);
  }
  if (positionals.length !== 1 || !positionals[0])
    throw new Error('Expected exactly one input WAV path.');
  if (['render', 'spectrogram'].includes(command) && !values.out) throw new Error('Missing --out path.');
  if (command === 'render' && !values.masks) throw new Error('Missing --masks JSON path.');
  if ((values.time === undefined) !== (values.frequency === undefined))
    throw new Error('Specify both --time and --frequency.');
  const number = (name, fallback) => {
    if (values[name] === undefined) return fallback;
    const value = Number(values[name]);
    if (!values[name].trim() || !Number.isFinite(value))
      throw new Error('--' + name + ' requires a finite number.');
    return value;
  };
  const fftSize = number('fft-size', 1024);
  if (!Number.isInteger(fftSize) || fftSize < 16 || fftSize > 8192 || fftSize & (fftSize - 1))
    throw new Error('--fft-size must be a power of two from 16 to 8192.');
  const maxColumns = number('columns', 640),
    maxRows = number('rows', 384);
  if (
    ![maxColumns, maxRows].every((n) => Number.isSafeInteger(n) && n > 0) ||
    maxColumns * maxRows > SPECTRUM_LIMITS.maxDisplayCells
  )
    throw new Error(
      '--columns and --rows must be positive integers with a product at most ' +
        SPECTRUM_LIMITS.maxDisplayCells +
        '.',
    );
  return {
    command,
    input: resolve(positionals[0]),
    masks: values.masks && resolve(values.masks),
    output: values.out && resolve(values.out),
    time: number('time'),
    frequency: number('frequency'),
    fftSize,
    maxColumns,
    maxRows,
    scanOptions:
      command === 'scan'
        ? {
            fftSize,
            minDuration: number('min-duration', SCAN_DEFAULTS.minDuration),
            maxGap: number('gap', SCAN_DEFAULTS.maxGap),
            prominenceDb: number('prominence', SCAN_DEFAULTS.prominenceDb),
            minDbFS: number('min-db', SCAN_DEFAULTS.minDbFS),
            limit: number('limit', SCAN_DEFAULTS.limit),
          }
        : null,
  };
}

async function readBounded(path, limit, label) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(label + ' must be a regular file.');
    if (stat.size > limit) throw new Error(label + ' exceeds its byte limit.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = (await handle.read(bytes, offset, bytes.length - offset, offset)).bytesRead;
      if (!n) throw new Error(label + ' changed size while reading.');
      offset += n;
    }
    if ((await handle.read(Buffer.alloc(1), 0, 1, offset)).bytesRead)
      throw new Error(label + ' changed size while reading.');
    return bytes;
  } finally {
    await handle.close();
  }
}

async function checkNewOutput({ input, masks, output }) {
  if (output === input || output === masks) throw new Error('Output must be separate from all inputs.');
  try {
    await lstat(output);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Output already exists. Choose a new path.');
}

// Publish only complete bytes. An existing output (including a symlink or a
// concurrently created file) cannot be replaced by the hard-link operation.
async function writeNew(path, bytes) {
  const temp = await mkdtemp(join(dirname(path), '.toneweft-'));
  const stage = join(temp, 'result');
  try {
    await writeFile(stage, bytes, { flag: 'wx' });
    try {
      await link(stage, path);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('Output already exists. Choose a new path.');
      throw error;
    }
  } finally {
    try {
      await unlink(stage);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    await rmdir(temp);
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, b) => {
  let crc = b;
  for (let j = 0; j < 8; j++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc >>> 0;
});
function chunk(name, data) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(name, 4, 4, 'ascii');
  data.copy(bytes, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < bytes.length - 4; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  bytes.writeUInt32BE((crc ^ 0xffffffff) >>> 0, bytes.length - 4);
  return bytes;
}

function png(spectrum) {
  const { columns, rows, db } = spectrum,
    rowBytes = 1 + 3 * columns;
  const raw = Buffer.alloc(rowBytes * rows);
  for (let y = 0; y < rows; y++) {
    let dest = y * rowBytes + 1; // Scanline filter byte remains zero.
    const src = (rows - 1 - y) * columns;
    for (let x = 0; x < columns; x++) {
      const color = colorAt(db[src + x]);
      raw[dest++] = color[0];
      raw[dest++] = color[1];
      raw[dest++] = color[2];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(columns, 0);
  header.writeUInt32BE(rows, 4);
  header[8] = 8;
  header[9] = 2; // 8-bit RGB, non-interlaced.
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function run(options) {
  const { command, input, masks, output, fftSize, time, frequency, maxColumns, maxRows } = options;
  if (output) await checkNewOutput(options);
  const { channels, ...track } = decodeWav(await readBounded(input, WAV_LIMITS.fileBytes, 'WAV input'));
  const { sampleRate } = track;
  if (command === 'scan') return scanTones(channels, sampleRate, options.scanOptions);
  if (command === 'inspect') {
    const result = {
      ...track,
      fftSize,
      binHz: sampleRate / fftSize,
      hopSeconds: fftSize / 4 / sampleRate,
    };
    if (time !== undefined)
      result.probe = probeSpectrum(channels, sampleRate, { time, frequency, fftSize });
    return result;
  }
  if (command === 'render') {
    const file = await readBounded(masks, 1024 * 1024, 'Mask JSON');
    const config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file));
    const list = Array.isArray(config) ? config : config?.masks;
    const transformed = applyMasks(channels, sampleRate, list, { fftSize });
    const bytes = encodeWav(transformed, sampleRate);
    await writeNew(output, bytes);
    return {
      format: 'pcm',
      bitsPerSample: 16,
      channelCount: track.channelCount,
      sampleRate,
      frames: track.frames,
      duration: track.duration,
      fftSize,
      maskCount: list.length,
      bytes: bytes.length,
    };
  }
  const s = analyzeSpectrum(channels, sampleRate, { fftSize, maxColumns, maxRows });
  const bytes = png(s);
  await writeNew(output, bytes);
  return {
    format: 'png',
    columns: s.columns,
    rows: s.rows,
    duration: track.duration,
    sampleRate,
    fftSize,
    frequencyStep: s.frequencyStep,
    frameStep: s.frameStep,
    topHz: sampleRate / 2,
    bottomHz: 0,
    paletteFloorDb: -95,
    paletteCeilingDb: 0,
    bytes: bytes.length,
  };
}

try {
  const options = argumentsFor(process.argv.slice(2));
  if (options) process.stdout.write(JSON.stringify(await run(options), null, 2) + '\n');
  else process.stdout.write(help);
} catch (error) {
  console.error('ToneWeft: ' + error.message);
  process.exitCode = 1;
}
