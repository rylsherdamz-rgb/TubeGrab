# TubeGrab

A YouTube downloader for Windows with a built-in Chromium browser. You browse YouTube inside the app, open a video, and click **Download this**.

## Download

**[release/TubeGrab-1.0.0-portable.exe](release/TubeGrab-1.0.0-portable.exe)** is a portable build. There's nothing to install: download it and run it. It's also attached to the [Releases](../../releases) page.

> The exe is unsigned, so Windows SmartScreen may warn you. Click **More info → Run anyway**.

## Features

- **Built-in Chromium browser** with back/forward/reload, an address bar that also searches YouTube, and saved sign-in
- **One-click download** of whatever video you're watching, or right-click any video link
- **Video (MP4)** up to 4K, or **audio (MP3)**
- **Playlist** downloads
- **Download queue** with progress, speed, ETA and cancel
- **Uses your browser sign-in** (optional), so age-restricted videos work
- Installs its own helpers: the latest [yt-dlp](https://github.com/yt-dlp/yt-dlp) downloads on first use, and FFmpeg installs with one click

## FFmpeg

FFmpeg is needed for resolutions above 720p (YouTube serves video and audio separately and they have to be merged) and for MP3 conversion. In the app, click **Install** next to FFmpeg. If `ffmpeg` is already on your PATH (for example from `winget install ffmpeg`), the app uses that.

Without FFmpeg, TubeGrab falls back to single-file MP4 (usually up to 720p) and M4A audio.

## Run from source

```bash
npm install
npm start
```

## Build

```bash
npm run dist:portable   # portable .exe in dist/
npm run dist            # portable + NSIS installer
```

## Project layout

| File | Role |
| --- | --- |
| `src/main.js` | Electron main process: window, yt-dlp/FFmpeg management, download processes, cookie export |
| `src/preload.js` | IPC bridge exposed as `window.api` |
| `src/renderer.js` | Browser controls, download form, queue UI |
| `src/index.html`, `src/styles.css` | UI |

The embedded browser is a `<webview>` with the persistent partition `persist:browser`. Helper binaries live in `%APPDATA%\TubeGrab\bin`, and settings in `%APPDATA%\TubeGrab\settings.json`.

## Legal

Only download videos that you own, that are licensed for download (e.g. Creative Commons), or that you have permission to download. Downloading may violate YouTube's Terms of Service. You are responsible for how you use this tool.

## License

MIT
