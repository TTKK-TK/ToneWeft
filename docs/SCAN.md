# Scan an unannotated recording for sustained tones

Open a WAV and click **扫描原音**. The list estimates where a prominent, nearly stationary frequency persists in the original audio. Select **预览选区** to seek the original player, position the spectral probe and outline a draft rectangle. **将预览选区加入处理** applies the suggested −18 dB mask. The existing A/B controls, export and undo work with the resulting edit.

![Three candidates measured from the original eight-second recording](scan.png)

## Measured example

The CLI received the decoded PCM from *Copper Steps* with the default settings and **no time or frequency hint**. The authored reference places one interference tone at 1,500 Hz from 2.00 to 5.00 seconds. The detector also picks up parts of the intentional bass line.

| Rank | Detected time | Mean frequency | Mean peak-bin level | Source in this composition |
| --- | --- | ---: | ---: | --- |
| 1 | 1.989–5.008 s | 1,499.98 Hz | −14.51 dBFS | Added interference |
| 2 | 2.992–3.984 s | 75.98 Hz | −20.94 dBFS | Bass notes |
| 3 | 1.488–2.480 s | 97.83 Hz | −20.94 dBFS | Bass notes |

A second measurement projected the stored left-channel audio onto sine and cosine at the authored 1,500 Hz. Its 20 ms windows advanced by 10 ms. All 299 windows centred from 2.01 through 4.99 seconds exceeded −25 dBFS, and no other window crossed that threshold. This check uses direct sums and the reference frequency. The blind detector uses neither those window sizes nor that frequency.

## Detector

1. Compute centred Hann-windowed Fourier frames, with the same calibration and quarter-window hop used by the editing engine. At each frequency take the greatest channel power. An opposite-phase stereo tone remains detectable.
2. Find peaks above the absolute level threshold. Compare each with the median power in available bins 3 through 9 positions to either side. A qualifying peak must exceed that local background by the requested prominence. Skip DC, Nyquist and their immediate neighbor bins. Estimate sub-bin frequency by fitting a parabola to the three log-power samples around the peak.
3. Link nearby peaks between frames. Stronger peaks get the first choice, and a track may move by up to 1.25 bins per observation. A gap can be bridged up to the configured duration. Keep an interval with at least four observations, 75% observed-frame coverage, sufficient duration and a total frequency excursion of at most 1.5 bins.
4. Rank qualified intervals by duration multiplied by coverage, then mean peak-bin power. The mask extends two frequency bins beyond the observed frequency range. Its edges include short time and frequency tapers. For a terminal workflow, choose an individual candidate after inspection and put its `mask` in the list passed to `render`.

`meanDbFS` converts the arithmetic mean of the observed peak-bin powers to dBFS. `peakDbFS` is the greatest observed bin level; `meanProminenceDb` averages the observed peak-to-local-background differences in dB. The signal frequency is the mean of sub-bin estimates. Clip boundaries and window overlap limit timing precision. In the default demo the FFT window spans 42.67 ms and observations are 10.67 ms apart.

## Controls

```sh
node tools/toneweft.mjs scan assets/demo.wav
node tools/toneweft.mjs scan recording.wav --fft-size 4096 --min-duration 1.5 --gap 0.1 --prominence 18 --min-db=-58 --limit 8
node --test tests/scan.test.mjs
```

| CLI switch | Default | Accepted values |
| --- | ---: | --- |
| `--fft-size` | 1024 | Powers of two, 16–8192 |
| `--min-duration` | 0.7 s | 0.05–3600 s |
| `--gap` | 0.08 s | 0–1 s |
| `--prominence` | 15 dB | 3–90 dB |
| `--min-db` | −55 dBFS | −110 to 0 dBFS |
| `--limit` | 12 | 1–32 results |

Browser controls use the current FFT and the minimum duration under **查找持续音**. For 50/60 Hz hum in 48 kHz audio, try 4096 samples. At 1024 samples the spectral bins are 46.875 Hz apart and the detector skips the first neighbor of DC. Larger FFTs improve separation in frequency and smear short changes in time.

## Limits and tests

The scanner caps coverage at 8,192 observations and six million bin positions. Longer inputs are sampled evenly from first to last frame. The JSON reports `analysisFrames`, `availableFrames` and the mean `observationStep`; signals between sparse observations may be missed. It retains up to 32 peaks per frame and 64 active tracks. `droppedPeaks` and `evictedTracks` count budget pressure. The strongest peak from a nearby note can take over a track. Broad interference, short clicks, and fast sweeps require other methods.

The tests include an off-bin tone, independent and opposite-phase channels, simultaneous lines, a small pitch wobble, a chirp, short and long interruptions, 60 Hz hum at 48 kHz, isolated impulses, noise, silence, DC and the Nyquist limit. The annotated demo tests frequency and timing on a known mixture. These fixtures do not establish detection rates on speech, field recordings or arbitrary music. Listen before editing, especially when long bass notes or synth pads appear in the list.
