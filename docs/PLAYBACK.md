# Playing generated audio across media backends

ToneWeft constructs the exact before and after PCM16 WAV in a dedicated worker. Normally these files play through the native audio element using private in-memory Blob URLs. The player preserves the selected time and playing state when switching A/B.

Some system media backends can play an HTTP-served WAV but reject a generated Blob URL. In a Windows WebKit 26.5 test the original sample directly over loopback decoded to eight seconds, whereas the same bytes as a Blob returned media error 4. The page handles that condition in three ways:

1. For the built-in recording only, hash the complete preview PCM16 WAV and look up an **exact** matching original or processed demo file. The generated fallback and the normal edited download must match byte for byte. It never substitutes a pre-rendered result for another mask, FFT size or user recording.
2. For a new edit or user file, decode the same private PCM bytes and play via Web Audio when the browser exposes an AudioContext. Play, pause and seek remain local, and switching the A/B source retains its position.
3. If the system player rejects generated URLs and the browser also lacks Web Audio, provide the current rendered WAV as a download for an external player. The analysis and export still work. This case occurred in the Windows automation build of WebKit; the other backends tested could play generated WAVs directly.

```sh
node tools/build-previews.mjs --check
node tools/playback-smoke.mjs
```

The browser smoke checks a real eight-second A/B swap at 2.75 seconds. A second Chromium pass deliberately rejects only the Blob media load and verifies the real AudioContext play/seek/pause path. Set `BROWSER_ENGINE=firefox` or `webkit` to run the native playback check using the corresponding installed Playwright engine. The WebKit results describe the tested automation build, not a physical Apple device.
