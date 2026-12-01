# Browser checks

Run `node tools/browser-smoke.mjs` from the repository with Node.js 20 or later, Playwright 1.48 or later, and a Chromium binary. The script opens a fresh headless browser and starts the included HTTP server on a free loopback port. It exits with a nonzero status on an assertion failure.

| Environment variable | Purpose |
| --- | --- |
| `PLAYWRIGHT_MODULE` | Path to an existing Playwright installation. Defaults to resolving `playwright` from the project. |
| `BROWSER_BIN` | Path to a Chromium or Chrome Headless Shell executable. Defaults to Playwright’s bundled Chromium. |
| `TONEWEFT_TEST_URL` | Existing workbench URL, including its repository prefix and trailing slash. The local server is skipped when supplied. Use a deployment matching the checked-out demo. |
| `TONEWEFT_SCREENSHOT_DIR` | Optional output directory for a full-page desktop capture (`workbench.png`) and a 390 × 844 viewport capture (`mobile.png`). |

## What the checks exercise

- **Playback.** Chromium decodes the eight-second stereo demo and seeks to 2.75 seconds. The script switches from original to edited audio and back while paused, allowing 40 ms of seek variation. It then plays the same excerpt and switches both ways while the native playback clock advances. Audio is muted during automation.
- **Exported signal.** The script downloads the edited WAV and checks its two channels, 24 kHz sample rate and 192,000 frames. A 1500 Hz probe compares the export against the original at 3 seconds (−30 dB) and at 1 second (0 dB), each within 0.03 dB. A separate generated 1 kHz mono WAV exercises the file picker. The imported recipe gives −18 dB attenuation at 0.5 seconds within 0.02 dB. Reimporting the exported recipe produces the same WAV SHA-256.
- **Editing and recovery.** The test reads the actual spectrogram canvas, moves its probe with the keyboard, drags a selection, changes gain, adds and removes masks, undoes and redoes edits, clears masks and changes FFT size. After malformed JSON, an out-of-range mask and an invalid WAV, the previous valid edit can still be downloaded.
- **Mobile and local files.** Fresh 320- and 390-pixel viewports load the demo and verify the chart fits without horizontal page overflow. The request audit permits the workbench’s named static assets from its own origin. It rejects cross-origin requests, query strings, HTTP uploads and WebSockets, and checks that page and console errors remain empty.

The [desktop capture](workbench.png) shows the initial demo with its single attenuation mask and probe reading. Both audio files used in these checks are generated from synthetic signals.
