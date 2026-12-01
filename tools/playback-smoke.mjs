import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
const pw = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.BROWSER_ENGINE || 'chromium';
const root = fileURLToPath(new URL('../', import.meta.url));
const sample = await readFile(new URL('../assets/demo.wav', import.meta.url));
let server, browser;
try {
  let url = process.env.TONEWEFT_TEST_URL;
  if (!url) {
    server = spawn(process.execPath, ['tools/serve.mjs'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, PORT: '0' },
      windowsHide: true,
    });
    const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    url = String(line).match(/http:\/\/[^\s]+/)[0];
  }
  browser = await pw[engine].launch({
    headless: true,
    executablePath: process.env.BROWSER_BIN || undefined,
  });
  const errors = [],
    page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(
    () =>
      document.querySelector('#status').textContent.includes('处理完成') &&
      document.querySelector('audio').duration === 8
  );
  function nativeState() {
    return page
      .locator('audio')
      .evaluate((a) => ({ src: a.currentSrc, time: a.currentTime, duration: a.duration }));
  }
  const before = await nativeState();
  if (!before.src.startsWith('blob:')) assert.ok(before.src.endsWith('/assets/demo.wav'));
  await page.locator('audio').evaluate((a) => {
    a.currentTime = 2.75;
  });
  await page.locator('[data-audio="after"]').click();
  await page.waitForFunction((old) => {
    const a = document.querySelector('audio');
    return a.currentSrc !== old && a.duration === 8 && Math.abs(a.currentTime - 2.75) < 0.05;
  }, before.src);
  const after = await nativeState();
  if (!after.src.startsWith('blob:')) assert.ok(after.src.endsWith('/assets/demo-filtered.wav'));
  assert.match(await page.locator('#dbChange').textContent(), /30\.00/);
  console.log(
    engine,
    'A/B:',
    before.src.startsWith('blob:') ? 'generated Blob previews' : 'hash-verified same-origin WAVs',
    '8 seconds, position preserved.'
  );
  await page.close();
  if (engine === 'chromium') {
    const forced = await browser.newPage();
    // Exercise the real Web Audio transport in a browser that normally supports
    // Blob media. Only the system player's generated-URL load is rejected.
    await forced.addInitScript(() => {
      const original = HTMLMediaElement.prototype.load;
      HTMLMediaElement.prototype.load = function () {
        if (this.src.startsWith('blob:')) {
          queueMicrotask(() => this.dispatchEvent(new Event('error')));
          return;
        }
        return original.call(this);
      };
    });
    forced.on('pageerror', (e) => errors.push(e.message));
    await forced.goto(url);
    await forced.waitForFunction(() =>
      document.querySelector('#status').textContent.includes('处理完成')
    );
    await forced
      .locator('#file')
      .setInputFiles({ name: 'user-recording.wav', mimeType: 'audio/wav', buffer: sample });
    await forced.waitForFunction(() =>
      document.querySelector('#status').textContent.includes('user-recording.wav · 0 个选区，处理完成')
    );
    await forced.locator('#pcmPlay').waitFor({ state: 'visible' });
    await forced.locator('#pcmSeek').fill('2.5');
    await forced.locator('#pcmPlay').click();
    await forced.waitForFunction(() => Number(document.querySelector('#pcmSeek').value) > 2.65);
    await forced.locator('[data-audio="after"]').click();
    await forced.waitForFunction(
      () =>
        document.querySelector('#pcmPlay').textContent === '暂停' &&
        Number(document.querySelector('#pcmSeek').value) > 2.7
    );
    await forced.locator('#pcmPlay').click();
    assert.equal(await forced.locator('#pcmPlay').textContent(), '播放');
    assert.ok(await forced.locator('#pcmFile').isHidden());
    await forced.close();
    console.log(
      'Real AudioContext fallback decoded, sought, played, switched and paused a user-selected recording.'
    );
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server?.kill();
}
