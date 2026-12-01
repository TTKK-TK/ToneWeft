# Command-line audio tools

Run the commands from the repository root with Node.js 20 or newer. The CLI reads local WAV files and uses the same FFT, mask processing and color table as the workbench. Each command prints a JSON result to standard output. A failed command exits with code 1 and writes an explanation to standard error.

## Inspect a recording

```sh
node tools/toneweft.mjs inspect assets/demo.wav
node tools/toneweft.mjs inspect assets/demo.wav --time 3.25 --frequency 1500 --fft-size 1024
```

The first command reports the sample rate, frames per channel, number format and duration. Supplying both time in seconds and frequency in hertz adds the nearest analyzed frame and frequency bin, the loudest channel’s amplitude in dBFS and the individual channel levels. Read the returned time and frequency when comparing two probes. For this recording the requested location snaps to 3.253333 s and 1,500 Hz, at frame 305 and bin 64.

## Apply a rectangle and save new audio

To locate candidates in an unannotated recording, run `node tools/toneweft.mjs scan input.wav`. Each candidate includes measured time, frequency, dBFS, local prominence, coverage and one suggested mask. Running a scan leaves the input and the edit list untouched. See the [scan controls and measured example](SCAN.md).

```sh
node tools/toneweft.mjs render assets/demo.wav --masks assets/demo.json --out copper-filtered.wav
node tools/toneweft.mjs inspect copper-filtered.wav --time 3.25 --frequency 1500
```

The mask file accepts a JSON array or an object with a `masks` array. For example, save the following as `mask.json` and pass it to `--masks`.

```json
[
  { "start": 2, "end": 5, "low": 1400, "high": 1600, "gainDb": -30, "fadeTime": 0.06, "fadeHz": 35 }
]
```

`start` and `end` are seconds. `low` and `high` are hertz. `gainDb` ranges from −120 to 0. The optional `fadeTime` and `fadeHz` apply raised-cosine tapers inside the rectangle. An empty array leaves the signal unchanged before PCM16 quantization. The export retains channel count, frame count and sample rate. See the [DSP details](DSP.md) and [WAV format limits](AUDIO.md).

### Demo readback

With the bundled mask and a 1,024-point FFT, the CLI produced a 768,044-byte WAV. FFprobe identified 192,000 frames of stereo PCM16 at 24,000 Hz. FFmpeg independently decoded the output to interleaved float samples; the last two columns below measure a 200 ms sine/cosine projection beginning at 3.25 seconds. The short FFT probe uses a single Hann window.

| Channel | Original FFT bin | Filtered FFT bin | Original 200 ms projection | Filtered 200 ms projection |
| --- | ---: | ---: | ---: | ---: |
| Left | −14.536 dBFS | −44.577 dBFS | −14.434 dBFS | −44.269 dBFS |
| Right | −16.802 dBFS | −46.816 dBFS | −16.775 dBFS | −46.683 dBFS |

```sh
ffprobe -v error -show_entries stream=codec_name,sample_rate,channels,duration_ts -of compact copper-filtered.wav
node --test tests/cli.test.mjs
```

The independent decoder test runs when `ffmpeg` is on PATH or `FFMPEG_BIN` is set. A separate check in `tests/wav.test.mjs` uses `ffprobe` or `FFPROBE_BIN`.

## Export a spectrogram

```sh
node tools/toneweft.mjs spectrogram assets/demo.wav --out copper.png --columns 640 --rows 384
node tools/toneweft.mjs spectrogram copper-filtered.wav --out copper-filtered.png --columns 640 --rows 384
```

The PNG is an 8-bit RGB raster. Time increases to the right. Frequency increases linearly from DC at the bottom to half the sample rate at the top. Each pixel shows the strongest frequency-bin amplitude across its grouped frames, bins and channels. The palette spans −95 to 0 dBFS. The PNG contains the frequency image alone; the adjacent JSON result reports its dimensions, original FFT spacing and duration.

The default upper bounds are 640 columns and 384 rows. Short clips and small FFTs can produce fewer columns or rows. The requested product is limited to 1,048,576 pixels. A fresh render of the demo produces a 640 × 384 RGB24 image with the 1,500 Hz line visible between 2 and 5 seconds.

## Paths and limits

- `--fft-size` accepts powers of two from 16 to 8,192 and defaults to 1,024. The frame hop is one quarter of the FFT size. Probe frequencies run from zero through the Nyquist frequency. Probe times run from zero through the clip duration.
- Input WAV files are limited to 96 MiB and 12,000,000 total sample values. Mask JSON is limited to 1 MiB and 64 rectangles.
- Choose a new output name in an existing directory. Both audio and image writers finish a temporary sibling file, then publish it with a hard link. Existing files, including links to the input, are preserved. The destination filesystem must support hard links, such as NTFS, APFS or ext4.
- Quote filenames with spaces. To read a filename beginning with a dash, place it after `--`, for example `node tools/toneweft.mjs inspect -- -take.wav`.
