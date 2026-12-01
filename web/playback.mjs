import { decodeWav } from '../core/wav.mjs';
import { demoPreviews } from './demo-previews.mjs';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Prefer the system player. Some media backends accept HTTP WAVs but reject blob: URLs. */
export function createPlayback(audio, { bar, play, slider, clock, note, localFile, onTime }) {
  let token = 0,
    mode = 'native',
    current = null,
    context = null,
    node = null,
    buffer = null;
  let offset = 0,
    started = 0,
    playing = false,
    frame = 0,
    blobFailed = false;
  const elapsed = () =>
    mode === 'web' && playing
      ? clamp(offset + context.currentTime - started, 0, buffer.duration)
      : offset;
  const time = () =>
    mode === 'native' && Number.isFinite(audio.currentTime) ? audio.currentTime : elapsed();
  const isPlaying = () => (mode === 'native' ? !audio.paused && !audio.ended : playing);
  function silence() {
    cancelAnimationFrame(frame);
    if (node) {
      node.onended = null;
      try {
        node.stop();
      } catch {}
      node.disconnect();
      node = null;
    }
    playing = false;
  }
  function paint() {
    const t = elapsed(),
      duration = buffer?.duration || 0;
    slider.value = String(t);
    clock.textContent = t.toFixed(2) + ' / ' + duration.toFixed(2) + ' s';
    play.textContent = playing ? '暂停' : '播放';
    onTime(t);
    if (playing) frame = requestAnimationFrame(paint);
  }
  async function start() {
    if (!buffer || !context) return;
    const use = token;
    await context.resume();
    if (use !== token || mode !== 'web' || playing) return;
    if (offset >= buffer.duration) offset = 0;
    node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    started = context.currentTime;
    playing = true;
    node.onended = () => {
      if (use === token && playing) {
        offset = buffer.duration;
        silence();
        paint();
      }
    };
    node.start(0, offset);
    paint();
  }
  function pause() {
    offset = elapsed();
    silence();
    paint();
  }
  function seek(t) {
    if (mode === 'native' && audio.readyState >= 1) {
      audio.currentTime = clamp(t, 0, Number.isFinite(audio.duration) ? audio.duration : t);
      return;
    }
    if (mode !== 'web' || !buffer) return;
    const resume = playing;
    silence();
    offset = clamp(t, 0, buffer.duration);
    paint();
    if (resume)
      start().catch((e) => {
        note.textContent = e.message;
      });
  }
  play.onclick = () => {
    if (playing) pause();
    else
      start().catch((e) => {
        note.textContent = '播放未开始：' + e.message;
      });
  };
  slider.oninput = () => seek(Number(slider.value));
  function unavailable() {
    mode = 'file';
    audio.hidden = true;
    bar.hidden = false;
    play.hidden = slider.hidden = clock.hidden = true;
    localFile.hidden = false;
    note.textContent =
      '此浏览器的播放器无法读取这段本地音频。可以保存当前试听版，再用电脑上的播放器打开。';
  }
  async function fallback(use, at, resume) {
    const item = current;
    if (use !== token || !item) return;
    const bytes = await item.blob.arrayBuffer();
    if (use !== token) return;
    if (item.demo) {
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) =>
        x.toString(16).padStart(2, '0')
      ).join('');
      if (use !== token) return;
      if (demoPreviews[hash]) {
        // The fixed URL is used only after comparing the entire rendered WAV.
        native(new URL('../' + demoPreviews[hash], import.meta.url).href, use, at, resume, false);
        return;
      }
    }
    const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Audio) {
      unavailable();
      return;
    }
    try {
      context ??= new Audio();
      const decoded = decodeWav(bytes);
      buffer = context.createBuffer(decoded.channelCount, decoded.frames, decoded.sampleRate);
      for (const [i, c] of decoded.channels.entries()) buffer.copyToChannel(c, i);
      mode = 'web';
      audio.hidden = true;
      bar.hidden = false;
      play.hidden = slider.hidden = clock.hidden = false;
      localFile.hidden = true;
      offset = clamp(at, 0, buffer.duration);
      slider.min = '0';
      slider.max = String(buffer.duration);
      slider.step = '.01';
      note.textContent = '正在用浏览器的音频引擎播放同一份渲染结果。';
      paint();
      if (resume) await start();
    } catch {
      if (use === token) unavailable();
    }
  }
  function native(url, use, at, resume, tryFallback) {
    mode = 'native';
    audio.hidden = false;
    bar.hidden = true;
    audio.onloadedmetadata = () => {
      if (use !== token) return;
      audio.currentTime = clamp(at, 0, Number.isFinite(audio.duration) ? audio.duration : at);
      if (resume) audio.play().catch(() => {});
    };
    audio.onerror = () => {
      if (use !== token) return;
      if (tryFallback) {
        blobFailed = true;
        fallback(use, at, resume).catch(() => {
          if (use === token) unavailable();
        });
      } else unavailable();
    };
    audio.src = url;
    audio.load();
  }
  audio.ontimeupdate = () => {
    if (mode === 'native') onTime(audio.currentTime);
  };
  function switchTo(item, { keep = true, seek: requested } = {}) {
    const at = requested ?? (keep ? time() : 0),
      resume = keep && isPlaying(),
      use = ++token;
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.pause();
    silence();
    buffer = null;
    offset = at;
    current = item;
    localFile.href = item.url;
    localFile.download = item.name;
    note.textContent = '';
    if (blobFailed)
      fallback(use, at, resume).catch(() => {
        if (use === token) unavailable();
      });
    else native(item.url, use, at, resume, true);
  }
  return { switchTo, seek };
}
