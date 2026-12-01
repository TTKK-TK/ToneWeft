# Spectrum, probe and resynthesis

ToneWeft edits PCM samples with a short-time Fourier transform. The display, probe and output use the same FFT size and frame grid. They run without external libraries. The display stores a reduced image; the editor always processes the original audio resolution.

## Frame and level conventions

For FFT length `N`, hop size is `N/4`. Frame `f` has its anchor at sample `f × hop` and reads samples from `anchor − N/2` through `anchor + N/2 − 1`. Samples outside the clip are zero. Frames start at anchor 0 and continue while their anchors are inside the clip. Thus even a one-sample recording has one frame.

Both analysis and synthesis use the symmetric half-sample-shifted Hann window, `w[i] = sin²(π(i+½)/N)`. Its sum is `N/2`. The unscaled forward FFT is radix-2; the inverse divides by `N`. A positive-frequency amplitude is `2 × |X[k]| / sum(w)`; DC and Nyquist use `|X[k]| / sum(w)`. The displayed level is `20 log10(amplitude)`, floored at −120 dBFS. A full-scale, bin-centred sinusoid in a fully populated frame reads 0 dBFS. The floor only affects reported levels. Off-bin tones spread across bins, and zero-padded edge frames may read lower. These are peak-amplitude measurements, not RMS loudness or SPL.

## What the mask does

Each mask has `start`, `end` in seconds; `low`, `high` in Hz; and `gainDb` in [−120, 0]. An analysis frame participates when `start ≤ anchorTime < end`. Frequency-bin centres from `low` through `high` are included. Bounds beyond the audio simply do not match any additional frames or bins.

Optional `fadeTime` (seconds) and `fadeHz` (Hz) taper **inside** the rectangle. For distance `d` from the nearer boundary, a fade of width `L>0` uses `sin²(π min(d/L,1)/2)`. Each width is capped at half its mask span. A width of zero gives a hard selection on that axis. Weight in time times weight in frequency scales the requested dB change. Overlapping masks add in dB before conversion to linear gain.

Each channel retains its own complex spectrum. The same real gain applies to a bin and its negative-frequency conjugate, preserving the real signal and the retained bins' phase. After the inverse FFT, the synthesizer overlap-adds the windowed samples in a Float64 ring and divides by the sum of squared windows actually covering each sample. This also normalizes the first and last samples. Output lengths and channel counts match the input. Samples can exceed ±1; clipping or quantization belongs to the output file format. Editing a frame can influence samples on either side of its anchor, even with a hard selection.

## JavaScript API

| Function | Result |
| --- | --- |
| `analyzeSpectrum(channels, sampleRate, {fftSize,maxColumns,maxRows})` | A Float32 `db` matrix, plus `columns`, `rows`, `frames`, `bins`, `fftSize`, `hopSize`, `frameStep` (seconds), `frequencyStep` (Hz), `duration`, `length`, `sampleRate` and `floorDb`. |
| `probeSpectrum(channels, sampleRate, {time,frequency,fftSize})` | Nearest analyzed frame and bin, their actual `time` and `frequency`, and calibrated `perChannelDbFS`. `dbFS` is the strongest channel. |
| `applyMasks(channels, sampleRate, masks, {fftSize})` | A newly allocated Float32Array per channel. An empty mask list still goes through FFT, inverse FFT and overlap-add. |

Default FFT size is 1024, with a 320 × 192 maximum display. Cell `db[row × columns + column]` has low frequency at row 0 and early time at column 0. Positive bin `k` maps to `floor(k × rows / bins)`, and frame `f` to `floor(f × columns / frames)`. Each cell retains its strongest included bin, time and channel. A cursor probe reads one actual frame/bin, so it can differ from the peak of a much larger display cell. Stereo channels are never mixed before measurement.

Inputs are 1–8 nonempty, equal-length Float32Array channels, with a combined limit of 12,000,000 samples. Sample rate is an integer in [1, 384000] Hz. FFT sizes are powers of two in [16, 8192]. At most 64 masks and 1,048,576 actual display cells are supported. FFT scratch and overlap rings scale with FFT size and channel count; no full recording-by-frequency matrix is retained.

## Checks

`node --test tests/spectrum.test.mjs` compares every bin and frame of a small recording against a direct trigonometric DFT. A separate direct inverse-DFT implementation reconstructs a tapered edit sample by sample. Tests also exercise the first and last samples, short clips, partial final hops, opposite-phase stereo, DC, Nyquist and combined attenuation.

For the bundled 24 kHz stereo **Copper Steps** recording, a probe requested at 3.000 s and 1,500 Hz selects 2.997333 s, bin 64, with a 1024-point FFT. The shipped −30 dB mask changes the left channel from −14.40139 to −44.40248 dBFS and the right from −16.76627 to −46.76679 dBFS. At 1.002667 s (outside the selected interval) the same bin remains −68.29228 and −77.32598 dBFS. Values are for this recording and mask.

An additional NumPy 2.5.4 check reconstructed this same masked example using `rfft`, `irfft` and a separately accumulated full-length array of squared windows. Across 2,000 evenly spaced sample positions on each channel, including both clip ends, the largest absolute difference from ToneWeft's Float32 output was `1.45e-8` full scale. This sampled cross-check supplements the exhaustive small-signal DFT test.

The overlap-add normalization convention is described in the [SciPy STFT documentation](https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.stft.html); ToneWeft implements its own FFT, padding, window and bounds.
