import { colorAt } from '../core/palette.mjs';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
function contextFor(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(width * ratio)),
    h = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { ctx, width, height };
}
function tickStep(span, target) {
  const raw = span / target,
    power = 10 ** Math.floor(Math.log10(Math.max(1e-10, raw))),
    m = raw / power;
  return power * (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10);
}
export function mountSpectrum(base, overlay, { onProbe, onSelection }) {
  let spec = null,
    band = 4000,
    heat,
    point,
    masks = [],
    draft,
    cursor = 0,
    drag = null,
    box;
  const hzLabel = (f) => (f >= 1000 ? Number((f / 1000).toFixed(2)) + 'k' : String(Math.round(f)));
  function transform(w, h) {
    return { left: 44, top: 12, right: Math.max(45, w - 13), bottom: Math.max(13, h - 26) };
  }
  function sx(t) {
    return box.left + (t / spec.duration) * (box.right - box.left);
  }
  function sy(hz) {
    return box.bottom - (hz / band) * (box.bottom - box.top);
  }
  function value(e) {
    const r = overlay.getBoundingClientRect();
    return {
      time: clamp((e.clientX - r.left - box.left) / (box.right - box.left), 0, 1) * spec.duration,
      frequency: clamp((box.bottom - (e.clientY - r.top)) / (box.bottom - box.top), 0, 1) * band,
    };
  }
  function build() {
    if (!spec) return;
    // Choose each row using the same FFT-bin grouping used by analyzeSpectrum.
    const lines = Math.min(768, Math.max(1, Math.ceil((band / (spec.sampleRate / 2)) * spec.rows)));
    heat = document.createElement('canvas');
    heat.width = spec.columns;
    heat.height = lines;
    const c = heat.getContext('2d'),
      image = c.createImageData(heat.width, lines);
    for (let y = 0; y < lines; y++) {
      const f = band * (1 - (y + 0.5) / lines);
      const bin = Math.min(spec.bins - 1, Math.max(0, Math.round(f / spec.frequencyStep)));
      const row = Math.min(spec.rows - 1, Math.floor((bin * spec.rows) / spec.bins));
      for (let x = 0; x < spec.columns; x++) {
        const i = 4 * (y * spec.columns + x);
        const rgb = colorAt(spec.db[row * spec.columns + x]);
        image.data[i] = rgb[0];
        image.data[i + 1] = rgb[1];
        image.data[i + 2] = rgb[2];
        image.data[i + 3] = 255;
      }
    }
    c.putImageData(image, 0, 0);
  }
  function drawBase() {
    const { ctx, width: w, height: h } = contextFor(base);
    box = transform(w, h);
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(0, 0, w, h);
    if (!spec || !heat) return;
    const { left, top, right, bottom } = box;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(heat, left, top, right - left, bottom - top);
    ctx.font = '10px Consolas,monospace';
    ctx.fillStyle = '#c4b9bb';
    ctx.lineWidth = 0.7;
    const xstep = tickStep(spec.duration, Math.max(2, Math.floor((right - left) / 75)));
    const ystep = tickStep(band, Math.max(2, Math.floor((bottom - top) / 43)));
    ctx.strokeStyle = 'rgba(222,210,212,.15)';
    for (let t = 0; t <= spec.duration + 1e-9; t += xstep) {
      const x = sx(t);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.textAlign = x > right - 15 ? 'right' : 'center';
      ctx.fillText(Number(t.toFixed(3)) + 's', x, bottom + 17);
    }
    for (let f = 0; f <= band + 1e-9; f += ystep) {
      const y = sy(f);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(hzLabel(f), left - 6, y + 3);
    }
    ctx.fillStyle = '#998f9e';
    ctx.textAlign = 'left';
    ctx.fillText('Hz', 5, 12);
  }
  function rect(c, m, kind) {
    const left = sx(m.start),
      right = sx(m.end),
      top = sy(m.high),
      bottom = sy(m.low);
    c.fillStyle = kind === 'applied' ? 'rgba(255,211,157,.07)' : 'rgba(151,222,228,.10)';
    c.strokeStyle = kind === 'applied' ? '#ffd29a' : '#a4dee0';
    c.setLineDash(kind === 'applied' ? [] : [5, 3]);
    c.lineWidth = 1.3;
    c.fillRect(left, top, right - left, bottom - top);
    c.strokeRect(left, top, right - left, bottom - top);
    c.setLineDash([]);
  }
  function selection(a, b) {
    return {
      start: Math.min(a.time, b.time),
      end: Math.max(a.time, b.time),
      low: Math.min(a.frequency, b.frequency),
      high: Math.max(a.frequency, b.frequency),
    };
  }
  function drawOverlay() {
    const { ctx, width: w, height: h } = contextFor(overlay);
    ctx.clearRect(0, 0, w, h);
    if (!spec || !box) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    ctx.clip();
    for (const m of masks) rect(ctx, m, 'applied');
    if (drag?.moved) rect(ctx, selection(drag.start, drag.end), 'draft');
    else if (draft) rect(ctx, draft, 'draft');
    if (point && point.frequency <= band) {
      const x = sx(point.time),
        y = sy(point.frequency);
      ctx.strokeStyle = '#c9f2f1';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.moveTo(x - 9, y);
      ctx.lineTo(x - 4, y);
      ctx.moveTo(x + 4, y);
      ctx.lineTo(x + 9, y);
      ctx.stroke();
    }
    if (cursor > 0 && cursor < spec.duration) {
      const x = sx(cursor);
      ctx.strokeStyle = '#fff4d7';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, box.top);
      ctx.lineTo(x, box.bottom);
      ctx.stroke();
    }
    ctx.restore();
  }
  const refresh = () => {
    drawBase();
    drawOverlay();
  };
  new ResizeObserver(refresh).observe(base.parentElement);
  overlay.onpointerdown = (e) => {
    if (!spec || !e.isPrimary || e.button !== 0) return;
    overlay.focus({ preventScroll: true });
    overlay.setPointerCapture(e.pointerId);
    const p = value(e);
    drag = { start: p, end: p, x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
  };
  overlay.onpointermove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.end = value(e);
    drag.moved ||= Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5;
    drawOverlay();
  };
  overlay.onpointerup = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = value(e),
      s = selection(drag.start, p),
      moved = drag.moved;
    drag = null;
    overlay.releasePointerCapture(e.pointerId);
    if (moved && s.end > s.start && s.high > s.low) onSelection(s);
    else onProbe(p);
    drawOverlay();
  };
  overlay.onpointercancel = () => {
    drag = null;
    drawOverlay();
  };
  overlay.onkeydown = (e) => {
    if (!spec || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const p = { ...(point || { time: 0, frequency: 0 }) };
    const n = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      p.time = clamp(p.time + (e.key === 'ArrowLeft' ? -1 : 1) * spec.frameStep * n, 0, spec.duration);
    else
      p.frequency = clamp(
        p.frequency + (e.key === 'ArrowDown' ? -1 : 1) * spec.frequencyStep * n,
        0,
        band
      );
    onProbe(p);
  };
  return {
    setSpectrum(s, limit) {
      spec = s;
      band = spec ? Math.max(0.5, Math.min(spec.sampleRate / 2, limit)) : 1;
      build();
      refresh();
    },
    annotate(v) {
      point = v.point;
      masks = v.masks || [];
      draft = v.draft;
      drawOverlay();
    },
    cursor(t) {
      cursor = t;
      drawOverlay();
    },
  };
}
export function drawWave(canvas, peaks) {
  const { ctx, width: w, height: h } = contextFor(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!peaks) return;
  ctx.fillStyle = '#6d5a68';
  ctx.fillRect(0, h / 2, w, 1);
  ctx.fillStyle = '#e1ad87';
  const n = peaks.length / 2;
  for (let x = 0; x < Math.floor(w); x++) {
    const i = Math.min(n - 1, Math.floor((x * n) / w));
    const a = clamp(peaks[i * 2], -1, 1),
      b = clamp(peaks[i * 2 + 1], -1, 1);
    ctx.fillRect(x, h / 2 - b * h * 0.46, 1, Math.max(1, (b - a) * h * 0.46));
  }
}
