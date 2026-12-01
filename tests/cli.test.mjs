import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { link, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { inflateSync } from 'node:zlib';
import { colorAt } from '../core/palette.mjs';
import { decodeWav, encodeWav } from '../core/wav.mjs';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../tools/toneweft.mjs', import.meta.url));
const demo = fileURLToPath(new URL('../assets/demo.wav', import.meta.url));
const masks = fileURLToPath(new URL('../assets/demo.json', import.meta.url));
test('scan reports measured intervals and proposed masks without writing or modifying audio', async (t) => {
  const cwd = await temp(t),
    file = join(cwd, 'unknown.wav');
  const bytes = await readFile(demo);
  await writeFile(file, bytes);
  const result = await command(
    ['scan', file, '--limit', '1', '--min-duration', '.7', '--min-db=-55'],
    cwd,
  );
  const [top] = result.candidates;
  assert.equal(result.candidates.length, 1);
  assert.ok(result.totalCandidates >= 1 && Math.abs(top.frequency - 1500) < 1);
  assert.ok(
    Math.abs(top.start - 2) < 0.05 &&
      Math.abs(top.end - 5) < 0.05 &&
      top.mask.low < 1500 &&
      top.mask.high > 1500,
  );
  assert.deepEqual(await readdir(cwd), ['unknown.wav']);
  assert.ok(bytes.equals(await readFile(file)));
  await assert.rejects(command(['scan', file, '--gap', '2']), failure(/maxGap/));
  await assert.rejects(command(['scan', file, '--min-duration', '0']), failure(/minDuration/));
});
async function command(args, cwd) {
  const result = await run(process.execPath, [cli, ...args], { cwd, windowsHide: true, timeout: 20000 });
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}
function failure(pattern) {
  return (error) => error.code === 1 && error.stdout === '' && pattern.test(error.stderr);
}
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'toneweft-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function decodedPNG(image) {
  assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = [];
  let width, height;
  for (let i = 8; i < image.length; ) {
    const length = image.readUInt32BE(i),
      type = image.toString('ascii', i + 4, i + 8);
    const content = image.subarray(i + 8, i + 8 + length);
    let crc = -1;
    for (const byte of image.subarray(i + 4, i + 8 + length)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    assert.equal(image.readUInt32BE(i + 8 + length), ~crc >>> 0, type + ' CRC');
    if (type === 'IHDR') {
      width = content.readUInt32BE(0);
      height = content.readUInt32BE(4);
      assert.deepEqual([...content.subarray(8)], [8, 2, 0, 0, 0]);
    } else if (type === 'IDAT') compressed.push(content);
    else if (type === 'IEND') assert.equal(i + 12, image.length);
    i += length + 12;
  }
  const raw = inflateSync(Buffer.concat(compressed)),
    stride = 3 * width + 1;
  assert.equal(raw.length, stride * height);
  for (let i = 0; i < height; i++) assert.equal(raw[i * stride], 0);
  const pixel = (x, y) => [...raw.subarray(y * stride + 1 + 3 * x, y * stride + 4 + 3 * x)];
  return { width, height, pixel };
}

test('inspect returns header metadata and the nearest actual frame, bin and channel levels', async () => {
  const info = await command(['inspect', demo]);
  assert.equal(info.duration, 8);
  assert.equal(info.channelCount, 2);
  assert.equal(info.binHz, 23.4375);
  assert.equal(info.probe, undefined);
  const { probe } = await command(['inspect', demo, '--time', '3.25', '--frequency', '1501']);
  assert.equal(probe.bin, 64);
  assert.equal(probe.frequency, 1500);
  assert.equal(probe.frame, 305);
  assert.ok(Math.abs(probe.time - 3.2533333333333334) < 1e-12);
  assert.ok(Math.abs(probe.dbFS + 14.536) < 0.002);
  assert.ok(Math.abs(probe.perChannelDbFS[1] + 16.802) < 0.002);
  await assert.rejects(command(['inspect', demo, '--time', '2']), failure(/both/));
  await assert.rejects(
    command(['inspect', demo, '--time', '12', '--frequency', '1500']),
    failure(/Probe/),
  );
  await assert.rejects(command(['inspect', demo, '--fft-size', '1023']), failure(/power of two/));
  await assert.rejects(
    command(['inspect', demo, '--fft-size', '64', '--fft-size', '16']),
    failure(/Repeated/),
  );
});

test('render preserves timing, channel order and samples away from the edit', async (t) => {
  const cwd = await temp(t),
    edited = join(cwd, '铜 阶.wav');
  const report = await command(['render', demo, '--masks', masks, '--out', edited]);
  assert.equal(report.frames, 192000);
  assert.equal(report.maskCount, 1);
  assert.equal(report.bytes, 768044);
  const input = decodeWav(await readFile(demo)),
    output = decodeWav(await readFile(edited));
  for (let i = 0; i < input.channelCount; i++) {
    assert.deepEqual(input.channels[i].subarray(0, 24000), output.channels[i].subarray(0, 24000));
    assert.deepEqual(input.channels[i].subarray(6 * 24000), output.channels[i].subarray(6 * 24000));
  }
  const { probe } = await command(['inspect', edited, '--time', '3.25', '--frequency', '1500']);
  assert.ok(Math.abs(probe.dbFS + 44.577) < 0.003);
  const quiet = join(cwd, '-quiet.wav'),
    blank = join(cwd, 'none.json');
  const quietBytes = encodeWav([Float32Array.of(-1, -0.5, 0, 0.75)], 8000);
  await writeFile(quiet, quietBytes);
  await writeFile(blank, '[]');
  await command(['render', '--masks', blank, '--out', 'copy.wav', '--', '-quiet.wav'], cwd);
  assert.ok(
    (await readFile(join(cwd, 'copy.wav'))).equals(quietBytes),
    'empty mask list is PCM16-transparent',
  );
});

test('PNG chunks, axis orientation, color ramp, natural dimensions and deterministic pixels', async (t) => {
  const cwd = await temp(t),
    input = join(cwd, 'sinusoid.wav');
  // One-second tone in FFT bin 2, close to the bottom of the linear-frequency image.
  const signal = Float32Array.from(
    { length: 1024 },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * 32 * i) / 1024),
  );
  await writeFile(input, encodeWav([signal], 1024));
  const args = ['spectrogram', input, '--fft-size', '64', '--columns', '8', '--rows', '40'];
  const report = await command([...args, '--out', 'a.png'], cwd);
  await command([...args, '--out', 'b.png'], cwd);
  const image = await readFile(join(cwd, 'a.png'));
  assert.ok(image.equals(await readFile(join(cwd, 'b.png'))));
  const grid = decodedPNG(image);
  assert.equal(report.columns, grid.width);
  assert.equal(report.rows, grid.height);
  assert.equal(grid.width, 8);
  assert.equal(grid.height, 33);
  assert.deepEqual(grid.pixel(4, 30), colorAt(20 * Math.log10(0.5)));
  assert.deepEqual(grid.pixel(4, 0), [11, 16, 32]);
  assert.deepEqual(colorAt(1), [255, 240, 173]);
  assert.deepEqual(colorAt(-20), [198, 107, 66]);
  assert.deepEqual(colorAt(-75), [32, 32, 62]);
  await assert.rejects(
    command(['spectrogram', input, '--out', 'c.png', '--rows', '999999'], cwd),
    failure(/product/),
  );
});

test('new-output policy protects original, mask, links and existing files on failure', async (t) => {
  const cwd = await temp(t),
    input = join(cwd, 'input.wav'),
    config = join(cwd, 'masks.json');
  const original = encodeWav([Float32Array.of(0, 1, 0)], 8000);
  await writeFile(input, original);
  await writeFile(config, '[]');
  await link(input, join(cwd, 'alias.wav'));
  await writeFile(join(cwd, 'keep.wav'), 'keep');
  const render = (dest) => command(['render', input, '--masks', config, '--out', dest], cwd);
  for (const name of ['input.wav', 'masks.json'])
    await assert.rejects(render(name), failure(/separate/));
  for (const name of ['alias.wav', 'keep.wav']) await assert.rejects(render(name), failure(/exists/));
  assert.ok((await readFile(input)).equals(original));
  assert.equal(await readFile(join(cwd, 'keep.wav'), 'utf8'), 'keep');
  for (const bad of ['{', '{"masks":42}', '[{"gainDb":30}]']) {
    await writeFile(config, bad);
    await assert.rejects(render('invalid.wav'), failure(/ToneWeft:/));
  }
  assert.deepEqual((await readdir(cwd)).sort(), ['alias.wav', 'input.wav', 'keep.wav', 'masks.json']);
  await writeFile(config, '[]');
  const race = await Promise.allSettled([render('race.wav'), render('race.wav')]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok((await readFile(join(cwd, 'race.wav'))).equals(original));
  assert.equal(
    (await readdir(cwd)).some((name) => name.startsWith('.toneweft-')),
    false,
  );
});

test('independent FFmpeg decodes filtered samples and measures interference reduction', async (t) => {
  const bin = process.env.FFMPEG_BIN || 'ffmpeg';
  try {
    await run(bin, ['-version'], { windowsHide: true, timeout: 10000 });
  } catch (e) {
    if (e.code === 'ENOENT' && !process.env.FFMPEG_BIN)
      return t.skip('Install FFmpeg or set FFMPEG_BIN for independent sample readback.');
    throw e;
  }
  const cwd = await temp(t),
    filtered = join(cwd, 'edited.wav');
  await command(['render', demo, '--masks', masks, '--out', filtered]);
  async function levels(file) {
    const { stdout } = await run(
      bin,
      ['-v', 'error', '-nostdin', '-i', file, '-f', 'f32le', '-c:a', 'pcm_f32le', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 3000000, windowsHide: true, timeout: 15000 },
    );
    assert.equal(stdout.length, 192000 * 2 * 4);
    const frames = 4800;
    return [0, 1].map((channel) => {
      let sin = 0,
        cos = 0;
      for (let i = 0; i < frames; i++) {
        const amplitude = stdout.readFloatLE(((78000 + i) * 2 + channel) * 4),
          phase = (2 * Math.PI * 1500 * i) / 24000;
        sin += amplitude * Math.sin(phase);
        cos += amplitude * Math.cos(phase);
      }
      return 20 * Math.log10((2 * Math.hypot(sin, cos)) / frames);
    });
  }
  const [before, after] = await Promise.all([levels(demo), levels(filtered)]);
  for (let ch = 0; ch < 2; ch++) {
    const difference = after[ch] - before[ch];
    assert.ok(
      Math.abs(difference + 30) < 0.3,
      '200 ms projection, channel ' + ch + ': ' + difference + ' dB',
    );
  }
});
