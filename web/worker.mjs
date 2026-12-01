import { decodeWav, encodeWav, WAV_LIMITS } from '../core/wav.mjs';
import { analyzeSpectrum, applyMasks, probeSpectrum } from '../core/spectrum.mjs';
import { scanTones } from '../core/scan.mjs';

let audio, processed, originalSpectrum, lastFFT;
function waveform(channels, width = 800) {
  const n = channels[0].length,
    cols = Math.min(width, n),
    peaks = new Float32Array(cols * 2);
  for (let c = 0; c < cols; c++) {
    let lo = Infinity,
      hi = -Infinity;
    const from = Math.floor((c * n) / cols),
      to = Math.floor(((c + 1) * n) / cols);
    for (const channel of channels)
      for (let i = from; i < to; i++) {
        lo = Math.min(lo, channel[i]);
        hi = Math.max(hi, channel[i]);
      }
    peaks[2 * c] = lo;
    peaks[2 * c + 1] = hi;
  }
  return peaks;
}
function probe(p, fftSize) {
  if (!p) return null;
  const { channels, sampleRate } = audio;
  const options = { ...p, fftSize };
  return {
    before: probeSpectrum(channels, sampleRate, options),
    after: probeSpectrum(processed, sampleRate, options),
  };
}
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      if (m.file.size > WAV_LIMITS.fileBytes) throw RangeError('WAV 文件超过 96 MiB。');
      audio = decodeWav(await m.file.arrayBuffer());
      processed = null;
      originalSpectrum = null;
      lastFFT = null;
      const { sampleRate, channelCount, frames, duration, bitsPerSample, format, channels } = audio;
      const peaks = waveform(channels);
      // Re-encode previews so browsers can play 24-bit and IEEE-float input uniformly.
      const preview = encodeWav(channels, sampleRate);
      self.postMessage(
        {
          type: 'loaded',
          meta: { sampleRate, channelCount, frames, duration, bitsPerSample, format },
          peaks,
          preview,
        },
        [peaks.buffer, preview.buffer]
      );
    } else if (m.type === 'render') {
      if (!audio) throw Error('先载入一段录音。');
      const options = { fftSize: m.fftSize, maxColumns: 680, maxRows: 513 };
      const beforeChanged = lastFFT !== m.fftSize || !originalSpectrum;
      if (beforeChanged) {
        originalSpectrum = analyzeSpectrum(audio.channels, audio.sampleRate, options);
        lastFFT = m.fftSize;
      }
      processed = m.masks.length
        ? applyMasks(audio.channels, audio.sampleRate, m.masks, options)
        : audio.channels;
      const after = m.masks.length
        ? analyzeSpectrum(processed, audio.sampleRate, options)
        : originalSpectrum;
      const preview = encodeWav(processed, audio.sampleRate);
      // Keep the original matrix for later edits that only change masks.
      self.postMessage(
        {
          type: 'rendered',
          id: m.id,
          before: beforeChanged ? originalSpectrum : null,
          after,
          preview,
          point: probe(m.point, m.fftSize),
        },
        [preview.buffer]
      );
    } else if (m.type === 'scan' && audio) {
      const result = scanTones(audio.channels, audio.sampleRate, {
        fftSize: m.fftSize, minDuration: m.minDuration,
      });
      self.postMessage({ type: 'scanned', id: m.id, result });
    } else if (m.type === 'probe' && audio && processed) {
      self.postMessage({ type: 'probe', id: m.id, point: probe(m.point, m.fftSize) });
    }
  } catch (e) {
    self.postMessage({ type: 'error', operation: m.type, id: m.id, message: e.message });
  }
};
