import { mountSpectrum, drawWave } from './plot.mjs';
import { createPlayback } from './playback.mjs';

const el = (id) => document.getElementById(id),
  audio = el('audio');
const fmt = (n, d = 2) => Number(n.toFixed(d)).toString();
const db = (n) => (n < 0 ? '−' : '+') + Math.abs(n).toFixed(2) + ' dB';
const s = {
  name: '',
  isDemo: false,
  meta: null,
  worker: null,
  candidate: null,
  serial: 0,
  renderId: 0,
  probeId: 0,
  busy: false,
  queued: false,
  loading: false,
  fft: 1024,
  view: 'before',
  listen: 'before',
  before: null,
  after: null,
  originalURL: null,
  processedURL: null,
  peaks: null,
  masks: [],
  past: [],
  future: [],
  point: null,
  pointData: null,
  scanId: 0,
  scanning: false,
  scanResults: [],
  scanChoice: null,
};
const previewBlobs = new Map();
const playback = createPlayback(audio, {
  bar: el('pcmBar'),
  play: el('pcmPlay'),
  slider: el('pcmSeek'),
  clock: el('pcmClock'),
  note: el('pcmNote'),
  localFile: el('pcmFile'),
  onTime: (t) => plot.cursor(t),
});
const masksMax = 64;
function message(text, error = false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}
function chosen(container, attr, id) {
  for (const b of el(container).querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(b.dataset[attr] === id));
}
function limitedBand() {
  return el('range').value === 'all' ? Infinity : Number(el('range').value);
}
function fieldMask() {
  const values = ['start', 'end', 'low', 'high'].map((id) =>
    el(id).value === '' ? NaN : Number(el(id).value)
  );
  const [start, end, low, high] = values;
  return {
    start,
    end,
    low,
    high,
    gainDb: Number(el('gain').value),
    fadeTime: Math.min(0.06, (end - start) / 4),
    fadeHz: Math.min(35, (high - low) / 4),
  };
}
function checkMask(m) {
  if (!m || typeof m !== 'object') throw Error('选区须为时间、频率及衰减的数值记录。');
  const { start, end, low, high, gainDb, fadeTime = 0, fadeHz = 0 } = m;
  if (
    ![start, end, low, high, gainDb, fadeTime, fadeHz].every(Number.isFinite) ||
    start < 0 ||
    end <= start ||
    end > s.meta.duration + 1e-7 ||
    low < 0 ||
    high <= low ||
    high > s.meta.sampleRate / 2 + 1e-7 ||
    gainDb > 0 ||
    gainDb < -120 ||
    fadeTime < 0 ||
    fadeHz < 0
  )
    throw Error('请检查选区：时间须在录音内，频率不超过采样率的一半，衰减为 −120 到 0 dB。');
  return { start, end, low, high, gainDb, fadeTime, fadeHz };
}
function setFields(m) {
  for (const id of ['start', 'end', 'low', 'high']) {
    const limit = id === 'end' ? s.meta.duration : id === 'high' ? s.meta.sampleRate / 2 : Infinity;
    el(id).value = String(Math.min(limit, Number(m[id].toFixed(6))));
  }
}
function overlay() {
  let draft = null;
  if (s.meta) {
    try {
      draft = checkMask(fieldMask());
    } catch {}
  }
  plot.annotate({ point: s.point, masks: s.masks, draft });
}
function showSpectrum() {
  plot.setSpectrum(s.view === 'before' ? s.before : s.after, limitedBand());
  overlay();
}
const plot = mountSpectrum(el('spectrogram'), el('overlay'), {
  onProbe: (p) => {
    if (!s.meta) return;
    s.point = p;
    overlay();
    requestProbe();
  },
  onSelection: (m) => {
    if (!s.meta) return;
    clearPreview();
    setFields(m);
    overlay();
    message('选区已填入右侧，点「加入处理」即可试听。');
  },
});
function measures(data) {
  if (!data) {
    for (const id of ['dbA', 'dbB', 'dbChange']) el(id).textContent = '—';
    return;
  }
  s.pointData = data;
  el('probeLoc').textContent =
    fmt(data.before.time, 4) +
    ' 秒 · ' +
    fmt(data.before.frequency, 1) +
    ' Hz · 第 ' +
    data.before.bin +
    ' 个频率箱';
  el('dbA').textContent = db(data.before.dbFS) + 'FS';
  el('dbB').textContent = db(data.after.dbFS) + 'FS';
  el('dbChange').textContent = db(data.after.dbFS - data.before.dbFS);
}
function requestProbe() {
  if (!s.worker || s.busy || s.queued || !s.point || !s.after) return;
  s.worker.postMessage({ type: 'probe', id: ++s.probeId, point: s.point, fftSize: s.fft });
}
function buttons() {
  el('undo').disabled = !s.past.length;
  el('redo').disabled = !s.future.length;
  el('clear').disabled = !s.masks.length;
  el('add').disabled = !s.meta || s.masks.length >= masksMax;
  el('save').disabled = !s.processedURL || s.busy || s.queued || s.loading;
  el('saveMasks').disabled = el('openMasks').disabled = !s.meta;
  el('listen').querySelector('[data-audio="after"]').disabled = !s.processedURL || s.busy || s.queued;
  el('scan').disabled = !s.meta || s.loading || s.busy || s.queued || s.scanning;
  el('useCandidate').hidden = s.scanChoice === null;
  el('useCandidate').disabled = s.scanChoice === null || s.loading || s.masks.length >= masksMax;
}
function clearPreview() {
  s.scanChoice = null;
  for (const button of el('candidates').querySelectorAll('button'))
    button.setAttribute('aria-pressed', 'false');
  buttons();
}
function clearScan() {
  s.scanId++;
  s.scanning = false;
  s.scanResults = [];
  clearPreview();
  el('candidates').replaceChildren();
  el('scanStatus').textContent = '';
}
function previewCandidate(i) {
  const c = s.scanResults[i];
  if (!c || s.loading) return;
  s.scanChoice = i;
  const list = el('candidates').querySelectorAll('button');
  for (const [index, button] of list.entries()) button.setAttribute('aria-pressed', String(index === i));
  setFields(c.mask);
  el('gain').value = String(c.mask.gainDb);
  el('gainText').textContent = c.mask.gainDb + ' dB';
  s.point = { time: (c.start + c.end) / 2, frequency: c.frequency };
  s.view = 'before';
  chosen('view', 'view', 'before');
  if (c.frequency > limitedBand()) el('range').value = 'all';
  showSpectrum();
  requestProbe();
  if (s.listen !== 'before') setListen('before', true, c.start);
  else playback.seek(c.start);
  el('scanStatus').textContent =
    '预览 ' +
    fmt(c.frequency, 1) +
    ' Hz，播放器已定位到 ' +
    fmt(c.start, 3) +
    ' 秒。当前选区建议衰减 ' +
    c.mask.gainDb +
    ' dB。';
  buttons();
}
function showCandidates(result) {
  s.scanning = false;
  s.scanChoice = null;
  s.scanResults = result.candidates;
  const list = el('candidates');
  list.replaceChildren();
  for (const [i, c] of result.candidates.entries()) {
    const row = document.createElement('li'),
      freq = document.createElement('strong'),
      details = document.createElement('small'),
      button = document.createElement('button');
    freq.textContent = fmt(c.frequency, 1) + ' Hz';
    details.textContent =
      fmt(c.start, 3) +
      '–' +
      fmt(c.end, 3) +
      ' 秒 · 平均 ' +
      db(c.meanDbFS) +
      'FS · 高出附近频带 ' +
      fmt(c.meanProminenceDb, 1) +
      ' dB';
    button.textContent = '预览选区';
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', '预览 ' + fmt(c.frequency, 1) + ' Hz 候选');
    button.onclick = () => previewCandidate(i);
    row.append(freq, details, button);
    list.append(row);
  }
  el('scanStatus').textContent = result.totalCandidates
    ? '找到 ' +
      result.totalCandidates +
      ' 段，按有效持续时间排列，显示 ' +
      result.candidates.length +
      ' 段。'
    : '当前条件下未找到持续音。可以缩短最短持续时间再试。';
  if (result.analysisFrames < result.availableFrames)
    el('scanStatus').textContent += ' 本次按约 ' + fmt(result.observationStep, 3) + ' 秒间隔抽帧。';
  buttons();
}
function listMasks() {
  const list = el('masks');
  list.replaceChildren();
  for (const [i, m] of s.masks.entries()) {
    const row = document.createElement('li'),
      text = document.createElement('span'),
      remove = document.createElement('button');
    text.textContent =
      fmt(m.start) +
      '–' +
      fmt(m.end) +
      ' s · ' +
      fmt(m.low, 1) +
      '–' +
      fmt(m.high, 1) +
      ' Hz · ' +
      fmt(m.gainDb) +
      ' dB';
    remove.textContent = '×';
    remove.className = 'maskDelete';
    remove.setAttribute('aria-label', '删除第 ' + (i + 1) + ' 个选区');
    remove.onclick = () => change(s.masks.filter((_, k) => k !== i));
    row.append(text, remove);
    list.append(row);
  }
  overlay();
  buttons();
}
function change(next, history = true) {
  if (!s.meta) return;
  if (history) {
    s.past.push(s.masks);
    if (s.past.length > 64) s.past.shift();
    s.future = [];
  }
  s.masks = next;
  listMasks();
  schedule();
}
function urlFor(bytes) {
  const blob = new Blob([bytes], { type: 'audio/wav' }),
    url = URL.createObjectURL(blob);
  previewBlobs.set(url, blob);
  return url;
}
function releasePreview(url) {
  previewBlobs.delete(url);
  URL.revokeObjectURL(url);
}
function replaceAudio(url, keep, seek) {
  const blob = previewBlobs.get(url);
  if (!blob) return;
  playback.switchTo(
    {
      url,
      blob,
      demo: s.isDemo,
      name: s.listen === 'before' ? 'toneweft-original.wav' : 'toneweft-edited.wav',
    },
    { keep, seek }
  );
}
function setListen(kind, keep = true, seek) {
  const url = kind === 'before' ? s.originalURL : s.processedURL;
  if (!url) return;
  s.listen = kind;
  chosen('listen', 'audio', kind);
  el('listenLabel').textContent = kind === 'before' ? '原音' : '处理后';
  replaceAudio(url, keep, seek);
}
function schedule() {
  if (!s.worker || !s.meta) return;
  s.renderId++;
  s.probeId++;
  s.queued = true;
  buttons();
  if (!s.busy) dispatch();
}
function dispatch() {
  s.busy = true;
  s.queued = false;
  buttons();
  message('正在重建频谱与试听音频…');
  s.worker.postMessage({
    type: 'render',
    id: s.renderId,
    fftSize: s.fft,
    masks: s.masks,
    point: s.point,
  });
}
function handleActive(m) {
  if (m.type === 'scanned' || (m.type === 'error' && m.operation === 'scan')) {
    if (m.id !== s.scanId) return;
    if (m.type === 'scanned') showCandidates(m.result);
    else {
      s.scanning = false;
      el('scanStatus').textContent = '扫描失败：' + m.message;
      buttons();
    }
    return;
  }
  if (m.type === 'probe') {
    if (m.id === s.probeId) measures(m.point);
    return;
  }
  if (m.type === 'error') {
    if (m.operation === 'render') {
      s.busy = false;
      if (s.queued) dispatch();
      else {
        if (s.processedURL) releasePreview(s.processedURL);
        s.processedURL = null;
      }
    }
    message('处理失败：' + m.message, true);
    buttons();
    return;
  }
  if (m.type !== 'rendered') return;
  s.busy = false;
  if (m.before) s.before = m.before;
  if (m.id === s.renderId) {
    s.after = m.after;
    const old = s.processedURL;
    s.processedURL = urlFor(m.preview);
    if (s.listen === 'after') setListen('after');
    if (old) releasePreview(old);
    showSpectrum();
    measures(m.point);
    message(s.name + ' · ' + s.masks.length + ' 个选区，处理完成。');
    requestProbe();
  }
  if (s.queued) dispatch();
  buttons();
}
async function openSource(makeFile, name, example) {
  const token = ++s.serial;
  s.candidate?.terminate();
  s.candidate = null;
  s.loading = true;
  buttons();
  message('正在读取 ' + name + '…');
  try {
    const { file, recipe } = await makeFile();
    if (token !== s.serial) return;
    const candidate = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    s.candidate = candidate;
    function failed(txt) {
      if (token !== s.serial) return;
      candidate.terminate();
      s.candidate = null;
      s.loading = false;
      buttons();
      message('无法读取 ' + name + '：' + txt, true);
    }
    candidate.onerror = (e) => failed(e.message);
    candidate.onmessage = ({ data: m }) => {
      if (token !== s.serial) return;
      if (m.type === 'error') {
        failed(m.message);
        return;
      }
      if (m.type !== 'loaded') return;
      s.worker?.terminate();
      s.worker = candidate;
      s.candidate = null;
      s.loading = false;
      s.worker.onerror = (e) => {
        s.busy = false;
        s.queued = false;
        clearScan();
        message('音频工作线程停止：' + e.message, true);
        buttons();
      };
      s.worker.onmessage = ({ data }) => handleActive(data);
      if (s.processedURL) releasePreview(s.processedURL);
      const old = s.originalURL;
      s.originalURL = urlFor(m.preview);
      s.processedURL = null;
      s.meta = m.meta;
      clearScan();
      s.name = name;
      s.isDemo = example;
      s.peaks = m.peaks;
      s.past = [];
      s.future = [];
      s.busy = false;
      s.queued = false;
      s.before = null;
      s.after = null;
      s.pointData = null;
      s.masks = example ? recipe.masks.map(checkMask) : [];
      s.point = example
        ? { time: 3, frequency: 1500 }
        : { time: m.meta.duration / 2, frequency: Math.min(1000, m.meta.sampleRate / 4) };
      const range = s.masks[0] || {
        start: m.meta.duration * 0.25,
        end: m.meta.duration * 0.75,
        low: m.meta.sampleRate * 0.05,
        high: m.meta.sampleRate * 0.15,
      };
      setFields(range);
      el('gain').value = String(range.gainDb ?? -30);
      el('gainText').textContent = el('gain').value + ' dB';
      el('track').textContent = name;
      el('metadata').textContent =
        fmt(m.meta.duration, 3) +
        ' s · ' +
        fmt(m.meta.sampleRate / 1000, 3) +
        ' kHz · ' +
        m.meta.channelCount +
        ' 声道 · ' +
        m.meta.bitsPerSample +
        ' bit';
      s.view = 'before';
      chosen('view', 'view', 'before');
      showSpectrum();
      measures(null);
      setListen('before', false);
      if (old) releasePreview(old);
      plot.cursor(0);
      drawWave(el('wave'), s.peaks);
      listMasks();
      schedule();
    };
    candidate.postMessage({ type: 'load', file });
  } catch (e) {
    if (token === s.serial) {
      s.loading = false;
      buttons();
      message('无法读取 ' + name + '：' + e.message, true);
    }
  }
}
async function demo() {
  return openSource(
    async () => {
      const [audioResult, infoResult] = await Promise.all([
        fetch('./assets/demo.wav'),
        fetch('./assets/demo.json'),
      ]);
      if (!audioResult.ok || !infoResult.ok) throw Error('示例文件未能载入。');
      return { file: await audioResult.blob(), recipe: await infoResult.json() };
    },
    '铜阶 · Copper Steps',
    true
  );
}
function download(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}
el('load').onclick = () => el('file').click();
el('file').onchange = () => {
  const f = el('file').files[0];
  el('file').value = '';
  if (f) openSource(async () => ({ file: f }), f.name, false);
};
el('demo').onclick = demo;
el('help').onclick = () => el('info').showModal();
for (const b of el('view').querySelectorAll('button'))
  b.onclick = () => {
    s.view = b.dataset.view;
    chosen('view', 'view', s.view);
    showSpectrum();
  };
for (const b of el('listen').querySelectorAll('button'))
  b.onclick = () => {
    if (s.listen !== b.dataset.audio) setListen(b.dataset.audio);
  };
el('range').onchange = showSpectrum;
el('fft').onchange = () => {
  s.fft = Number(el('fft').value);
  clearScan();
  schedule();
};
el('minDuration').oninput = clearScan;
el('scan').onclick = () => {
  const field = el('minDuration'),
    minDuration = field.valueAsNumber;
  if (!field.checkValidity() || !Number.isFinite(minDuration)) {
    el('scanStatus').textContent = '最短持续时间请填 0.05 至 3600 秒。';
    return;
  }
  clearScan();
  s.scanning = true;
  buttons();
  el('scanStatus').textContent = '正在扫描原音…';
  s.worker.postMessage({ type: 'scan', id: s.scanId, fftSize: s.fft, minDuration });
};
function addDraft() {
  const c = s.scanResults[s.scanChoice];
  const mask = checkMask(c ? c.mask : fieldMask());
  if (s.masks.length >= masksMax) return;
  if (c) {
    clearPreview();
    el('scanStatus').textContent = '已加入 ' + fmt(c.frequency, 1) + ' Hz 的选区，可以切换 A、B 试听。';
  }
  change([...s.masks, mask]);
}
el('useCandidate').onclick = () => {
  if (s.scanChoice !== null) addDraft();
};
for (const id of ['start', 'end', 'low', 'high', 'gain'])
  el(id).oninput = () => {
    clearPreview();
    el('gainText').textContent = el('gain').value + ' dB';
    overlay();
  };
el('add').onclick = () => {
  try {
    addDraft();
  } catch (e) {
    message(e.message, true);
  }
};
el('clear').onclick = () => {
  if (s.masks.length) change([]);
};
el('undo').onclick = () => {
  if (!s.past.length) return;
  s.future.push(s.masks);
  change(s.past.pop(), false);
};
el('redo').onclick = () => {
  if (!s.future.length) return;
  s.past.push(s.masks);
  change(s.future.pop(), false);
};
el('save').onclick = () => {
  if (s.processedURL && !s.busy && !s.queued) download(s.processedURL, 'toneweft-edited.wav');
};
el('saveMasks').onclick = () => {
  const blob = new Blob(
    [
      JSON.stringify({ format: 'toneweft-masks', version: 1, fftSize: s.fft, masks: s.masks }, null, 2) +
        '\n',
    ],
    { type: 'application/json' }
  );
  const url = URL.createObjectURL(blob);
  download(url, 'toneweft-masks.json');
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
el('openMasks').onclick = () => el('maskFile').click();
el('maskFile').onchange = async () => {
  const file = el('maskFile').files[0],
    source = s.serial;
  el('maskFile').value = '';
  if (!file || !s.meta) return;
  try {
    if (file.size > 96 * 1024) throw Error('选区文件上限为 96 KiB。');
    const data = JSON.parse(await file.text());
    if (source !== s.serial) return;
    const masks = Array.isArray(data) ? data : data?.masks;
    if (!Array.isArray(masks) || masks.length > masksMax) throw Error('需要含有 0 至 64 个选区的列表。');
    const checked = masks.map(checkMask);
    if (data.fftSize !== undefined) {
      if (![512, 1024, 2048, 4096].includes(data.fftSize)) throw Error('该 FFT 长度在工作台中不可用。');
      if (s.fft !== data.fftSize) clearScan();
      s.fft = data.fftSize;
      el('fft').value = String(s.fft);
    }
    change(checked);
  } catch (e) {
    message('选区文件无效：' + e.message, true);
  }
};
new ResizeObserver(() => drawWave(el('wave'), s.peaks)).observe(el('wave'));
buttons();
demo();
