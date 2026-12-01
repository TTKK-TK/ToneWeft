import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeWav, encodeWav, WAV_LIMITS } from '../core/wav.mjs';
import { makeDemo } from '../tools/make-demo.mjs';

function format(tag, bits, channels = 1, rate = 24000) {
  const bytes = Buffer.alloc(16),
    align = (bits / 8) * channels;
  bytes.writeUInt16LE(tag);
  bytes.writeUInt16LE(channels, 2);
  bytes.writeUInt32LE(rate, 4);
  bytes.writeUInt32LE(rate * align, 8);
  bytes.writeUInt16LE(align, 12);
  bytes.writeUInt16LE(bits, 14);
  return bytes;
}

function riff(entries) {
  const chunks = entries.map(([name, bytes, pad = true]) => {
    const header = Buffer.alloc(8);
    header.write(name);
    header.writeUInt32LE(bytes.length, 4);
    return Buffer.concat([header, bytes, Buffer.alloc(pad ? bytes.length % 2 : 0)]);
  });
  const head = Buffer.from('RIFF    WAVE');
  head.writeUInt32LE(4 + chunks.reduce((n, c) => n + c.length, 0), 4);
  return Buffer.concat([head, ...chunks]);
}
const wrapped = (fmt, bytes) =>
  riff([
    ['fmt ', fmt],
    ['data', bytes],
  ]);
const samples = (file) => [...decodeWav(file).channels[0]];
const demoURL = new URL('../assets/demo.wav', import.meta.url);

test('PCM8, signed PCM16/24/32 and float32 decode from independently packed samples', () => {
  assert.deepEqual(samples(wrapped(format(1, 8), Buffer.from([0, 128, 192]))), [-1, 0, 0.5]);
  assert.deepEqual(
    samples(wrapped(format(1, 16), Buffer.from([0, 128, 0, 192, 0, 64]))),
    [-1, -0.5, 0.5],
  );
  assert.deepEqual(
    samples(wrapped(format(1, 24), Buffer.from([0, 0, 128, 0, 0, 224, 0, 0, 64]))),
    [-1, -0.25, 0.5],
  );
  assert.deepEqual(samples(wrapped(format(1, 32), Buffer.from([0, 0, 0, 128, 0, 0, 0, 64]))), [-1, 0.5]);
  const stereo = Buffer.alloc(16);
  [1.25, -0.75, -0.5, 0.125].forEach((x, i) => stereo.writeFloatLE(x, 4 * i));
  const decoded = decodeWav(wrapped(format(3, 32, 2, 44100), stereo));
  assert.deepEqual(
    decoded.channels.map((ch) => [...ch]),
    [
      [1.25, -0.5],
      [-0.75, 0.125],
    ],
  );
  assert.equal(decoded.sampleRate, 44100);
  assert.equal(decoded.frames, 2);
  assert.equal(decoded.duration, 2 / 44100);
  assert.equal(decoded.channelCount, 2);
  assert.equal(decoded.format, 'float');
  assert.equal(decoded.bitsPerSample, 32);
});

test('RIFF chunks can be reordered and padded; byte view limits are respected', () => {
  const file = riff([
    ['JUNK', Buffer.from([255])],
    ['data', Buffer.from([128, 192])],
    ['fmt ', format(1, 8)],
  ]);
  const framed = Buffer.concat([Buffer.from('offset'), file, Buffer.from('suffix')]);
  const slice = framed.subarray(6, 6 + file.length);
  assert.deepEqual(samples(slice), [0, 0.5]);
  assert.deepEqual(samples(new DataView(slice.buffer, slice.byteOffset, slice.byteLength)), [0, 0.5]);
  assert.deepEqual(
    samples(
      riff([
        ['fmt ', format(1, 8)],
        ['data', Buffer.from([128]), false],
      ]),
    ),
    [0],
  );
});

test('extensible PCM honours valid bits and the complete subtype GUID', () => {
  const fmt = Buffer.alloc(40);
  format(65534, 24).copy(fmt);
  fmt.writeUInt16LE(22, 16);
  fmt.writeUInt16LE(20, 18);
  fmt.writeUInt32LE(1, 24);
  Buffer.from([0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113]).copy(fmt, 28);
  const file = wrapped(fmt, Buffer.from([15, 0, 64]));
  assert.deepEqual(samples(file), [0.5]);
  assert.equal(decodeWav(file).validBits, 20);
  fmt[39] = 0;
  assert.throws(() => decodeWav(wrapped(fmt, Buffer.alloc(3))), /subtype GUID/);
  fmt[39] = 113;
  fmt.writeUInt16LE(99, 18);
  assert.throws(() => decodeWav(wrapped(fmt, Buffer.alloc(3))), /valid-bit/);
});

test('PCM16 writer preserves every representable code and interleaves channels in order', () => {
  const all = Float32Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768);
  const two = Float32Array.from(all, (_, i) => all[65535 - i]);
  const bytes = encodeWav([all, two], 48000);
  assert.equal(bytes.length, 44 + 65536 * 4);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getInt16(44, true), -32768);
  assert.equal(view.getInt16(46, true), 32767);
  assert.deepEqual(decodeWav(bytes).channels, [all, two]);
  assert.deepEqual(samples(encodeWav([Float32Array.of(-2, 2, 0.1)], 8000)), [
    -1,
    32767 / 32768,
    3277 / 32768,
  ]);
});

test('broken structures, unsupported encodings and non-finite samples fail explicitly', () => {
  const fmt = format(1, 16),
    data = Buffer.alloc(2);
  const ok = wrapped(fmt, data);
  for (const v of [ok.subarray(0, 10), ok.subarray(0, -1), Buffer.concat([ok, Buffer.from([0])])])
    assert.throws(() => decodeWav(v), /WAVE|size/);
  const oversize = Buffer.from(ok);
  oversize.writeUInt32LE(0xffffffff, 40);
  assert.throws(() => decodeWav(oversize), /Truncated/);
  assert.throws(
    () =>
      decodeWav(
        riff([
          ['fmt ', fmt],
          ['data', data],
          ['data', data],
        ]),
      ),
    /Multiple/,
  );
  assert.throws(
    () =>
      decodeWav(
        riff([
          ['fmt ', fmt],
          ['fmt ', fmt],
          ['data', data],
        ]),
      ),
    /Duplicate/,
  );
  assert.throws(() => decodeWav(riff([['data', data]])), /requires/);
  assert.throws(() => decodeWav(riff([['fmt ', fmt]])), /requires/);
  assert.throws(() => decodeWav(wrapped(fmt, Buffer.alloc(3))), /incomplete/);
  assert.throws(() => decodeWav(wrapped(fmt, Buffer.alloc(0))), /Empty/);
  assert.throws(() => decodeWav(wrapped(format(6, 8), data)), /uncompressed/);
  assert.throws(() => decodeWav(wrapped(format(3, 64), Buffer.alloc(8))), /bit depth/);
  for (const val of [NaN, Infinity, -Infinity]) {
    const nonfinite = Buffer.alloc(4);
    nonfinite.writeFloatLE(val);
    assert.throws(() => decodeWav(wrapped(format(3, 32), nonfinite)), /non-finite/);
    assert.throws(() => encodeWav([Float32Array.of(val)], 48000), /non-finite/);
  }
  const misaligned = Buffer.from(fmt);
  misaligned.writeUInt32LE(15, 8);
  assert.throws(() => decodeWav(wrapped(misaligned, data)), /alignment/);
});

test('decoder and encoder enforce compatible channel, rate and frame bounds', () => {
  const one = Float32Array.of(0);
  for (const bad of [0, 1.5, WAV_LIMITS.maxSampleRate + 1])
    assert.throws(() => encodeWav([one], bad), /rate/);
  for (const count of [0, 9]) {
    assert.throws(() => encodeWav(Array(count).fill(one), 48000), /channel count/);
    assert.throws(() => decodeWav(wrapped(format(1, 16, count), Buffer.alloc(16))), /channel count/);
  }
  assert.throws(() => encodeWav([one, Float32Array.of(0, 1)], 48000), /equal length/);
  const shared = new Float32Array(WAV_LIMITS.samples / 8 + 1);
  assert.throws(() => encodeWav(Array(8).fill(shared), 48000), /oversized/);
  const chunk = Buffer.from([74, 85, 78, 75, 0, 0, 0, 0]);
  const many = Buffer.alloc(12 + (WAV_LIMITS.chunks + 1) * 8);
  many.write('RIFF');
  many.writeUInt32LE(many.length - 8, 4);
  many.write('WAVE', 8);
  many.fill(chunk, 12);
  assert.throws(() => decodeWav(many), /too many chunks/);
});

test('published audio and landmarks regenerate exactly and have an isolated stereo line', async () => {
  const { wav, metadata } = makeDemo();
  const [stored, json] = await Promise.all([
    readFile(demoURL),
    readFile(new URL('../assets/demo.json', import.meta.url), 'utf8'),
  ]);
  assert.ok(stored.equals(wav));
  assert.deepEqual(JSON.parse(json), metadata);
  assert.equal(metadata.frames, 192000);
  assert.equal(metadata.duration, 8);
  assert.equal(metadata.sampleRate, 24000);
  assert.deepEqual(
    [metadata.masks[0].start, metadata.masks[0].end, metadata.interference.frequency],
    [2, 5, 1500],
  );
  for (const side of [metadata.measurement.left, metadata.measurement.right]) {
    assert.ok(side.toneDuringDbFS - side.toneBeforeDbFS > 60);
    assert.ok(side.peakDbFS < -1 && side.rmsDbFS > -22);
  }
});

test('ffprobe independently reads the published demo stream', (t) => {
  const probe = spawnSync(
    process.env.FFPROBE_BIN || 'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,sample_rate,channels,bits_per_sample,duration_ts,time_base:format=size,duration',
      '-of',
      'json',
      fileURLToPath(demoURL),
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (probe.error?.code === 'ENOENT' && !process.env.FFPROBE_BIN)
    return t.skip('Install ffprobe or set FFPROBE_BIN for an independent stream check.');
  assert.ifError(probe.error);
  assert.equal(probe.status, 0, probe.stderr);
  const result = JSON.parse(probe.stdout);
  assert.deepEqual(result.streams, [
    {
      codec_name: 'pcm_s16le',
      sample_rate: '24000',
      channels: 2,
      bits_per_sample: 16,
      time_base: '1/24000',
      duration_ts: 192000,
    },
  ]);
  assert.equal(Number(result.format.duration), 8);
  assert.equal(Number(result.format.size), 768044);
});
