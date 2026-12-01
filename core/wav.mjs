/** Bounds apply before allocating planar sample buffers. */
export const WAV_LIMITS = Object.freeze({
  channels: 8,
  minSampleRate: 1,
  maxSampleRate: 384000,
  samples: 12000000,
  fileBytes: 96 * 1024 * 1024,
  chunks: 65536,
});

function bytesView(input) {
  if (input instanceof ArrayBuffer) return new DataView(input);
  if (ArrayBuffer.isView(input)) return new DataView(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('Expected an ArrayBuffer or a byte view containing a WAV file.');
}

function code(view, offset) {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function checkLayout(channelCount, sampleRate, frames) {
  if (!Number.isInteger(channelCount) || channelCount < 1 || channelCount > WAV_LIMITS.channels)
    throw new RangeError('Unsupported WAV channel count.');
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < WAV_LIMITS.minSampleRate ||
    sampleRate > WAV_LIMITS.maxSampleRate
  )
    throw new RangeError('Unsupported WAV sample rate.');
  if (!Number.isInteger(frames) || frames < 1 || frames * channelCount > WAV_LIMITS.samples)
    throw new RangeError('Empty or oversized WAV sample data.');
}

function parseFormat(view, offset, size) {
  if (size < 16) throw new Error('Truncated WAV fmt chunk.');
  let tag = view.getUint16(offset, true);
  const channelCount = view.getUint16(offset + 2, true);
  const sampleRate = view.getUint32(offset + 4, true);
  const rateBytes = view.getUint32(offset + 8, true);
  const align = view.getUint16(offset + 12, true);
  const bitsPerSample = view.getUint16(offset + 14, true);
  let validBits = bitsPerSample;
  if (tag === 0xfffe) {
    if (size < 40) throw new Error('Truncated extensible WAV format.');
    const extra = view.getUint16(offset + 16, true);
    if (extra < 22 || 18 + extra > size) throw new Error('Invalid extensible WAV format length.');
    validBits = view.getUint16(offset + 18, true) || bitsPerSample;
    // Tail of the Microsoft waveform subtype GUID in RIFF byte order.
    const tail = [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];
    if (tail.some((b, i) => view.getUint8(offset + 28 + i) !== b))
      throw new Error('Unsupported WAV subtype GUID.');
    tag = view.getUint32(offset + 24, true);
  }
  if (tag !== 1 && tag !== 3) throw new Error('Only uncompressed PCM and IEEE float WAV are supported.');
  if (tag === 1 ? ![8, 16, 24, 32].includes(bitsPerSample) : bitsPerSample !== 32)
    throw new Error('Unsupported WAV bit depth.');
  if (validBits < 1 || validBits > bitsPerSample || (tag === 3 && validBits !== 32))
    throw new Error('Invalid WAV valid-bit count.');
  checkLayout(channelCount, sampleRate, 1);
  if (align !== (channelCount * bitsPerSample) / 8 || rateBytes !== sampleRate * align)
    throw new Error('WAV alignment or byte rate disagrees with its format.');
  return {
    channelCount,
    sampleRate,
    bitsPerSample,
    validBits,
    format: tag === 1 ? 'pcm' : 'float',
    align,
  };
}

function readSample(view, at, bits, format) {
  if (format === 'float') {
    const value = view.getFloat32(at, true);
    if (!Number.isFinite(value)) throw new Error('WAV contains a non-finite float sample.');
    return value;
  }
  if (bits === 8) return (view.getUint8(at) - 128) / 128;
  if (bits === 16) return view.getInt16(at, true) / 32768;
  if (bits === 24) {
    const raw = view.getUint16(at, true) + view.getInt8(at + 2) * 65536;
    return raw / 8388608;
  }
  return view.getInt32(at, true) / 2147483648;
}

/** Read classic RIFF/WAVE. Planar channels retain the stored channel order. */
export function decodeWav(input) {
  const view = bytesView(input);
  if (view.byteLength > WAV_LIMITS.fileBytes) throw new RangeError('WAV file exceeds the byte limit.');
  if (view.byteLength < 12 || code(view, 0) !== 'RIFF' || code(view, 8) !== 'WAVE')
    throw new Error('Expected a little-endian RIFF/WAVE file.');
  if (view.getUint32(4, true) + 8 !== view.byteLength)
    throw new Error('WAV RIFF size disagrees with file size.');
  let fmt,
    payload,
    payloadLength,
    chunks = 0;
  for (let i = 12; i < view.byteLength; ) {
    if (++chunks > WAV_LIMITS.chunks) throw new RangeError('WAV has too many chunks.');
    if (i + 8 > view.byteLength) throw new Error('Truncated WAV chunk header.');
    const name = code(view, i),
      size = view.getUint32(i + 4, true),
      start = i + 8,
      end = start + size;
    if (end > view.byteLength) throw new Error('Truncated WAV ' + name + ' chunk.');
    if (name === 'fmt ') {
      if (fmt) throw new Error('Duplicate WAV fmt chunk.');
      fmt = parseFormat(view, start, size);
    } else if (name === 'data') {
      if (payload !== undefined) throw new Error('Multiple WAV data chunks are unsupported.');
      payload = start;
      payloadLength = size;
    }
    // Some writers omit the pad on the final odd-sized chunk.
    i = end === view.byteLength ? end : end + (size % 2);
  }
  if (!fmt || payload === undefined) throw new Error('WAV requires fmt and data chunks.');
  if (payloadLength % fmt.align !== 0) throw new Error('WAV ends with an incomplete sample frame.');
  const frames = payloadLength / fmt.align;
  checkLayout(fmt.channelCount, fmt.sampleRate, frames);
  const channels = Array.from({ length: fmt.channelCount }, () => new Float32Array(frames));
  const stride = fmt.bitsPerSample / 8;
  const validScale = 2 ** (fmt.validBits - 1);
  let at = payload;
  for (let f = 0; f < frames; f++) {
    for (const channel of channels) {
      const sample = readSample(view, at, fmt.bitsPerSample, fmt.format);
      channel[f] =
        fmt.validBits < fmt.bitsPerSample ? Math.floor(sample * validScale) / validScale : sample;
      at += stride;
    }
  }
  return {
    channels,
    sampleRate: fmt.sampleRate,
    frames,
    duration: frames / fmt.sampleRate,
    channelCount: fmt.channelCount,
    bitsPerSample: fmt.bitsPerSample,
    validBits: fmt.validBits,
    format: fmt.format,
  };
}

/** Quantize to little-endian PCM16, clipping finite samples outside full scale. */
export function encodeWav(channels, sampleRate) {
  if (!Array.isArray(channels)) throw new TypeError('Expected an array of Float32Array channels.');
  const frames = channels[0]?.length;
  checkLayout(channels.length, sampleRate, frames);
  for (const channel of channels) {
    if (!(channel instanceof Float32Array) || channel.length !== frames)
      throw new TypeError('WAV channels must be Float32Arrays of equal length.');
  }
  const align = channels.length * 2,
    size = frames * align;
  const bytes = new Uint8Array(44 + size),
    view = new DataView(bytes.buffer);
  function id(at, name) {
    for (let i = 0; i < 4; i++) bytes[at + i] = name.charCodeAt(i);
  }
  id(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  id(8, 'WAVE');
  id(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * align, true);
  view.setUint16(32, align, true);
  view.setUint16(34, 16, true);
  id(36, 'data');
  view.setUint32(40, size, true);
  let at = 44;
  for (let f = 0; f < frames; f++) {
    for (const channel of channels) {
      const sample = channel[f];
      if (!Number.isFinite(sample)) throw new Error('Cannot export a non-finite sample.');
      // Scaling both signs by 32768 preserves already quantized PCM16 exactly.
      const value = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      view.setInt16(at, value, true);
      at += 2;
    }
  }
  return bytes;
}
