import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeWav, encodeWav } from '../core/wav.mjs';
import { probeSpectrum } from '../core/spectrum.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const screenshots = process.env.TONEWEFT_SCREENSHOT_DIR;
const problems = [];
const assets = new Set();
const allowedAssets = new Set(['', 'index.html', 'style.css', 'mark.svg', 'favicon.ico', 'web/app.mjs',
  'web/demo-previews.mjs','web/playback.mjs','assets/demo-filtered.wav',
  'web/worker.mjs', 'web/plot.mjs', 'core/palette.mjs', 'core/spectrum.mjs', 'core/scan.mjs','core/wav.mjs', 'assets/demo.wav', 'assets/demo.json']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const near = (value, expected, tolerance) =>
  assert.ok(Math.abs(value - expected) <= tolerance, `Expected ${expected} ±${tolerance}, observed ${value}`);
let browser, server;

async function getURL() {
  if (process.env.TONEWEFT_TEST_URL) return new URL(process.env.TONEWEFT_TEST_URL);
  server = spawn(process.execPath, [join(root, 'tools', 'serve.mjs')], {
    cwd: root, env: { ...process.env, PORT: '0' }, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const match = String(line).match(/http:\/\/127\.0\.0\.1:\d+/u);
  assert.ok(match, 'The local server should report its assigned port.');
  return new URL(match[0] + '/');
}

async function newPage(url, viewport) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, serviceWorkers: 'block' });
  const prefix = url.pathname.replace(/(?:index\.html)?\/?$/u, '/');
  await context.route('**/*', async route => {
    const req = route.request(), target = new URL(req.url());
    if (target.protocol === 'blob:' || target.protocol === 'data:') return route.continue();
    const local = target.origin === url.origin && target.pathname.startsWith(prefix);
    const asset = local && target.pathname.slice(prefix.length);
    const sentPrivateName = JSON.stringify(req.headers()).includes('toneweft-private-');
    if (allowedAssets.has(asset) && !target.search && !sentPrivateName &&
        ['GET', 'HEAD'].includes(req.method()) && !req.postDataBuffer()?.length) {
      assets.add(asset);
      return route.continue();
    }
    problems.push('Unexpected network request: ' + req.method() + ' ' + target.origin + target.pathname);
    return route.abort();
  });
  await context.routeWebSocket('**/*', socket => {
    problems.push('Unexpected WebSocket');
    socket.close();
  });
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', message => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.setDefaultTimeout(15000);
  assert.equal((await page.goto(url.href)).status(), 200);
  return page;
}

async function ready(page, maskCount, track) {
  await page.waitForFunction(({ maskCount, track }) => {
    const finished = document.querySelector('#status').textContent.includes(maskCount + ' 个选区，处理完成');
    return finished && !document.querySelector('#save').disabled &&
      document.querySelectorAll('#masks li').length === maskCount &&
      (!track || document.querySelector('#track').textContent.includes(track));
  }, { maskCount, track });
}

async function gainReading(page) {
  const text = (await page.locator('#dbChange').innerText()).replaceAll('−', '-');
  return Number.parseFloat(text);
}

async function readDownload(page, button, name) {
  const [transfer] = await Promise.all([page.waitForEvent('download'), page.locator(button).click()]);
  assert.equal(transfer.suggestedFilename(), name);
  const stream = await transfer.createReadStream(), chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(await transfer.failure(), null);
  return Buffer.concat(chunks);
}

async function fixture(page) {
  await ready(page, 1, 'Copper Steps');
  near(await gainReading(page), -30, 0.02);
  assert.match(await page.locator('#metadata').innerText(), /24 kHz.*2 声道/u);
}

async function mediaState(page) {
  return page.locator('#audio').evaluate(a => ({
    time: a.currentTime, paused: a.paused, error: a.error?.message, duration: a.duration, src: a.currentSrc,
  }));
}

async function switchAudio(page, side, paused, previous) {
  const wall = Date.now();
  await page.locator(`[data-audio="${side}"]`).click();
  await page.waitForFunction(({ oldSource, paused, oldTime }) => {
    const a = document.querySelector('#audio');
    return a.currentSrc.startsWith('blob:') && a.currentSrc !== oldSource && a.readyState >= 2 &&
      !a.seeking && a.paused === paused && a.currentTime >= oldTime - 0.08;
  }, { oldSource: previous.src, paused, oldTime: previous.time });
  const now = await mediaState(page);
  assert.equal(now.error, undefined);
  assert.equal(now.paused, paused);
  near(now.duration, 8, 0.002);
  if (paused) near(now.time, previous.time, 0.04);
  else assert.ok(now.time <= previous.time + (Date.now() - wall) / 1000 + 0.35);
  return now;
}

async function playback(page) {
  await page.waitForFunction(() => document.querySelector('#audio').readyState >= 2);
  await page.locator('#audio').evaluate(a => {
    a.muted = true;
    a.pause();
    a.currentTime = 2.75;
  });
  await page.waitForFunction(() => {
    const a = document.querySelector('#audio');
    return !a.seeking && Math.abs(a.currentTime - 2.75) < 0.04;
  });
  const pausedB = await switchAudio(page, 'after', true, await mediaState(page));
  const at = await switchAudio(page, 'before', true, pausedB);
  await page.locator('#audio').evaluate(a => a.play());
  await page.waitForFunction(t => document.querySelector('#audio').currentTime >= t + 0.15, at.time);
  const playing = await switchAudio(page, 'after', false, await mediaState(page));
  await page.waitForFunction(t => document.querySelector('#audio').currentTime >= t + 0.15, playing.time);
  await switchAudio(page, 'before', false, await mediaState(page));
  await page.locator('#audio').evaluate(a => a.pause());
  assert.equal((await mediaState(page)).paused, true);
}

async function rasterSignature(page) {
  return page.locator('#spectrogram').evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const colors = new Set();
    let signature = 2166136261;
    for (let i = 0; i < data.length; i += 16) {
      const rgb = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
      colors.add(rgb);
      signature = Math.imul(signature ^ rgb, 16777619);
    }
    return [colors.size, signature];
  });
}

async function saveShot(page, name) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name + '.png'), fullPage: name === 'workbench' });
}

async function plotsAndMasks(page) {
  const originalSpectrum = await rasterSignature(page);
  assert.ok(originalSpectrum[0] > 20);
  await page.locator('[data-view="after"]').click();
  assert.notDeepEqual(await rasterSignature(page), originalSpectrum);
  await page.locator('[data-view="before"]').click();
  assert.deepEqual(await rasterSignature(page), originalSpectrum);

  const firstLoc = await page.locator('#probeLoc').innerText();
  await page.locator('#overlay').focus();
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction(old => document.querySelector('#probeLoc').textContent !== old, firstLoc);
  const canvas = await page.locator('#overlay').boundingBox();
  const px = r => canvas.x + canvas.width * r, py = r => canvas.y + canvas.height * r;
  await page.mouse.move(px(0.20), py(0.30));
  await page.mouse.down();
  await page.mouse.move(px(0.45), py(0.52), { steps: 6 });
  await page.mouse.up();
  assert.match(await page.locator('#status').innerText(), /选区已填入/u);
  assert.ok(Number(await page.locator('#end').inputValue()) > Number(await page.locator('#start').inputValue()));
  await page.locator('#gain').focus(); await page.keyboard.press('ArrowLeft');
  await page.locator('#add').click(); await ready(page, 2);
  await page.locator('#undo').click(); await ready(page, 1);
  await page.locator('#redo').click(); await ready(page, 2);
  await page.locator('#clear').click(); await ready(page, 0);
  near(await gainReading(page), 0, 0.01);
  await page.locator('#undo').click(); await ready(page, 2);
  await page.locator('#masks button').last().click(); await ready(page, 1);
  await page.locator('#fft').selectOption('2048'); await ready(page, 1);
  await page.locator('#range').selectOption('all');
  await page.locator('#demo').click(); await fixture(page);
}

async function customAudio(page) {
  const name = 'toneweft-private-browser-check.wav';
  const rate = 16000;
  const channel = Float32Array.from({ length: rate }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 1000 * i / rate));
  const bytes = Buffer.from(encodeWav([channel], rate));
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#load').click()]);
  await picker.setFiles({ name, mimeType: 'audio/wav', buffer: bytes });
  await ready(page, 0, name);
  assert.match(await page.locator('#metadata').innerText(), /1 s.*16 kHz.*1 声道/u);
  const masks = [{ start: 0.2, end: 0.8, low: 900, high: 1100, gainDb: -18, fadeHz: 20, fadeTime: 0.02 }];
  async function uploadRecipe(data) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#openMasks').click()]);
    await chooser.setFiles({ name: 'toneweft-private-recipe.json', mimeType: 'application/json', buffer: Buffer.from(data) });
  }
  await uploadRecipe(JSON.stringify({ format: 'toneweft-masks', version: 1, fftSize: 1024, masks }));
  await ready(page, 1, name);
  near(await gainReading(page), -18, 0.01);
  const outputBytes = await readDownload(page, '#save', 'toneweft-edited.wav');
  const edited = decodeWav(outputBytes), source = decodeWav(bytes);
  assert.deepEqual([edited.sampleRate, edited.channelCount, edited.frames], [rate, 1, rate]);
  const options = { time: 0.5, frequency: 1000, fftSize: 1024 };
  const difference = probeSpectrum(edited.channels, rate, options).dbFS - probeSpectrum(source.channels, rate, options).dbFS;
  near(difference, -18, 0.02);
  const recipe = await readDownload(page, '#saveMasks', 'toneweft-masks.json');
  assert.deepEqual(JSON.parse(recipe), { format: 'toneweft-masks', version: 1, fftSize: 1024, masks });
  await page.locator('#clear').click(); await ready(page, 0);
  await uploadRecipe(recipe.toString('utf8')); await ready(page, 1);
  assert.equal(sha256(await readDownload(page, '#save', 'toneweft-edited.wav')), sha256(outputBytes));
  const invalidRecipes = [['{', '选区文件无效'], [JSON.stringify({ masks: [{ ...masks[0], high: 20000 }] }), '请检查选区']];
  for (const [invalid, message] of invalidRecipes) {
    await uploadRecipe(invalid);
    await page.waitForFunction(text => document.querySelector('#status').textContent.includes(text), message);
    assert.equal(await page.locator('#masks li').count(), 1);
  }
  await page.locator('#file').setInputFiles({ name: 'broken-private.wav', mimeType: 'audio/wav', buffer: Buffer.from('not a WAV') });
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('无法读取'));
  assert.equal(await page.locator('#track').innerText(), name);
  assert.equal(sha256(await readDownload(page, '#save', 'toneweft-edited.wav')), sha256(outputBytes));
}

async function scanAudio(page) {
  const name = 'toneweft-private-unknown.wav';
  await page
    .locator('#file')
    .setInputFiles({
      name,
      mimeType: 'audio/wav',
      buffer: await readFile(join(root, 'assets', 'demo.wav')),
    });
  await ready(page, 0, name);
  await page.locator('#fft').selectOption('1024');
  await ready(page, 0, name);
  await page.locator('#scan').click();
  await page.locator('#candidates button').first().waitFor();
  const first = page.locator('#candidates li').first();
  assert.match(await first.innerText(), /1500 Hz/);
  assert.match(await first.innerText(), /dBFS/);
  if (screenshots)
    await page
      .locator('.scanner')
      .screenshot({ path: join(screenshots, 'scan.png'), animations: 'disabled' });
  await first.getByRole('button').focus();
  await page.keyboard.press('Enter');
  assert.equal(
    await page.locator('#masks li').count(),
    0,
    'scan and preview leave the source untouched'
  );
  assert.equal(await page.locator('#useCandidate').isEnabled(), true);
  near((await mediaState(page)).time, 2, 0.05);
  await page.locator('#useCandidate').click();
  await ready(page, 1, name);
  near(await gainReading(page), -18, 0.15);
  await page.locator('#undo').click();
  await ready(page, 0, name);
  near(await gainReading(page), 0, 0.05);
  await page.locator('#fft').selectOption('2048');
  await ready(page, 0, name);
  assert.equal(await page.locator('#candidates li').count(), 0);
  await page.locator('#minDuration').fill('0');
  await page.locator('#scan').click();
  assert.match(await page.locator('#scanStatus').innerText(), /0.05/);
  await page.locator('#minDuration').fill('.7');
  await page.locator('#scan').click();
  const silent = Buffer.from(encodeWav([new Float32Array(16000)], 16000));
  await page
    .locator('#file')
    .setInputFiles({ name: 'quiet.wav', mimeType: 'audio/wav', buffer: silent });
  await ready(page, 0, 'quiet.wav');
  assert.equal(await page.locator('#candidates li').count(), 0);
  await page.locator('#scan').click();
  await page.waitForFunction(() => document.querySelector('#scanStatus').textContent.includes('未找到'));
  assert.equal(await page.locator('#useCandidate').isVisible(), false);
}

try {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const url = await getURL();
  browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  const page = await newPage(url, { width: 1380, height: 960 });
  await fixture(page);
  await saveShot(page, 'workbench');
  const bytes = await readDownload(page, '#save', 'toneweft-edited.wav');
  const edited = decodeWav(bytes);
  const original = decodeWav(await readFile(join(root, 'assets', 'demo.wav')));
  assert.deepEqual([edited.sampleRate, edited.channelCount, edited.frames], [24000, 2, 192000]);
  for (const [time, expected] of [[3, -30], [1, 0]]) {
    const settings = { time, frequency: 1500, fftSize: 1024 };
    near(probeSpectrum(edited.channels, 24000, settings).dbFS - probeSpectrum(original.channels, 24000, settings).dbFS, expected, 0.03);
  }
  await playback(page);
  console.log('PASS real Chromium WAV decode, seeking and paused/playing A/B transport continuity');
  await plotsAndMasks(page);
  await customAudio(page);
  await scanAudio(page);
  console.log('PASS blind scan of imported audio, spectrum preview, explicit mask, undo, FFT invalidation and replacement with silence');
  console.log('PASS masked WAV measurement, canvas/pointer/keyboard, undo/redo, JSON round-trip and rejected inputs');
  for (const width of [320, 390]) {
    const phone = await newPage(url, { width, height: 844 });
    await fixture(phone);
    await phone.locator('#range').selectOption('2000');
    await phone.locator('#scan').click();await phone.locator('#candidates button').first().waitFor();
    await phone.locator('#candidates button').first().click();assert.equal(await phone.locator('#masks li').count(),1);
    const geometry = await phone.evaluate(() => ({
      width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth,
      plot: document.querySelector('#overlay').getBoundingClientRect().width,
    }));
    assert.ok(geometry.content <= geometry.width + 1 && geometry.plot > 180, JSON.stringify(geometry));
    if (width === 390) await saveShot(phone, 'mobile');
    await phone.context().close();
  }
  for (const asset of ['web/worker.mjs', 'core/spectrum.mjs', 'assets/demo.wav', 'assets/demo.json']) assert.ok(assets.has(asset), asset);
  assert.deepEqual(problems, []);
  console.log('PASS 320/390px layouts and network audit: no external requests, sockets, uploads or page errors');
} finally {
  try { await browser?.close(); } finally { server?.kill(); }
}
