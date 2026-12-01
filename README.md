# ToneWeft · 声音频谱编辑台

在频谱上框住一声尖响，降低它的音量，再切换 A、B 听差别。ToneWeft 在本机处理 WAV，可以把改过的声音导出，也可以把选区交给命令行重用。

**[打开频谱编辑台](https://ttkk-tk.github.io/ToneWeft/)**　·　[下载原创样曲《铜阶》](assets/demo.wav)　·　[频谱算法](docs/DSP.md)　·　[命令行](docs/CLI.md)　·　[浏览器实测](docs/BROWSER.md)

![《铜阶》的频谱编辑界面。选区覆盖第 2 至 5 秒的 1500 Hz 尖音，测量面板显示衰减 30 dB。](docs/workbench.png)

## 先听哪一段

打开默认的 8 秒立体声短曲。在第 2 到第 5 秒，旋律上方有一条持续的 1500 Hz 亮线。播放到第 3 秒左右，用 **原音 A / 处理 B** 来回切换，两种声音从同一时刻接着播放。

换成自己的 WAV 后，可以点 **扫描原音**。结果按持续时间和出现比例排序，列出起止秒数、频率和电平。点“预览选区”会把播放器定位到那一段，听过后再决定要不要加入处理。《铜阶》的首个候选为 1.989–5.008 秒、1499.98 Hz；两个较短候选来自贝斯。[持续音检测方法与实测](docs/SCAN.md)

| 可以验证什么 | 实际结果 |
| --- | --- |
| 亮线衰减了多少 | 在约 2.9973 秒、1500 Hz 的分析帧，左声道从 −14.40 降至 −44.40 dBFS。右声道从 −16.77 降至 −46.77 dBFS。 |
| 导出的文件是否真的变了 | 用 FFmpeg 重新解码导出的 PCM16，再在 3.25–3.45 秒独立测量。该窄带分量在左、右声道分别降低 29.84 和 29.91 dB。[窗口与方法](docs/CLI.md) |
| 选区外怎样 | 在约 1.0027 秒，同一频率的两个声道读数与原稿相同。试听和下载均保留原采样率与声道数。[边界和重合成](docs/DSP.md) |

想试另一种改法，可以点「清空」，在频谱上重新框选时间和频带，调节衰减后点「加入处理」。点一下频谱可测量一个频点，用方向键可细调位置。文件和选区都在浏览器本地处理。

## 从本机运行

需要 Node.js 20 或更新版本。下载源码后在项目目录运行：

```sh
node tools/serve.mjs
node tools/toneweft.mjs inspect assets/demo.wav --time 3 --frequency 1500
node tools/toneweft.mjs render assets/demo.wav --masks assets/demo.json --out edited.wav
node tools/toneweft.mjs spectrogram assets/demo.wav --out spectrum.png
node --test
```

浏览器打开 <http://127.0.0.1:4178>。在网页中试听和从命令行导出共用同一份 JavaScript 信号处理代码。示例由[本项目的合成器](tools/make-demo.mjs)生成。[音频格式说明](docs/AUDIO.md)列出了支持的采样编码、声道数和输入上限。

**English.** A local-first spectral audio editor with rectangular time–frequency masks, stereo A/B playback, calibrated spectral probes and PCM WAV export. The browser and CLI use identical FFT and overlap-add resynthesis. The original synthetic recording, annotated interference and independent decoding checks are included.
