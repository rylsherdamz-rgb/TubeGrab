# TubeGrab

A YouTube browser for Windows with a download button on every video. Browse YouTube like normal, press the red **Download** button on the video you're watching, and pick a quality or MP3. You don't need to copy or paste links.

## Download

Get the latest version from the **[Releases](../../releases/latest)** page:

- **TubeGrab-x.y.z-setup.exe** installs the app with Start menu and desktop shortcuts.
- **TubeGrab-x.y.z-portable.exe** runs directly, with nothing to install.

> The exe is unsigned, so Windows SmartScreen may warn you. Click **More info → Run anyway**.

## Features

- **First-run welcome** that explains the app in three steps, then sets everything up on its own
- **Full-window browser** for YouTube with back/forward/reload, an address bar that searches YouTube, and saved sign-in. Ads and links to other sites open in your normal browser.
- **Floating Download button** on every video. It opens a format picker that lists each available quality (4K down to 360p) and MP3 with file sizes. One click starts the download.
- **Shortcuts**: `Ctrl+D` downloads straight away in the last format you picked, `Ctrl+Shift+D` as MP3, or right-click any video link
- **Playlist** downloads, offered when the video is part of a playlist
- **Downloads panel** with thumbnails, progress, speed, time left, cancel, retry and plain-language errors, plus pop-up messages when a download starts or finishes
- **Uses your browser sign-in** (optional), so age-restricted videos work
- **Saves automatically** to a `TubeGrab` folder in your Downloads, with no save dialog. The welcome screen asks whether to put the app and that folder on your desktop.
- **Hands-off setup**: [yt-dlp](https://github.com/yt-dlp/yt-dlp) and FFmpeg install automatically, yt-dlp updates itself weekly, and when YouTube changes and downloads start failing

## FFmpeg

FFmpeg is needed for resolutions above 720p (YouTube serves video and audio separately and they have to be merged) and for MP3 conversion. On Windows the app installs it automatically after the welcome screen. Downloads started during setup wait for it to finish. If `ffmpeg` is already on your PATH (for example from `winget install ffmpeg`), the app uses that.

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
npm run dist:store      # .appx package for the Microsoft Store
```

### Releasing

Bump `version` in `package.json` and update `.github/RELEASE_NOTES.md`. When that lands on `main`, the **Release** workflow builds both exes on Windows and publishes them as release `v<version>`. Pushes that don't change the version are skipped.

### Microsoft Store

Before running `npm run dist:store`, open `package.json` and replace the `build.appx.identityName` and `build.appx.publisher` placeholders with the **Package/Identity/Name** and **Package/Identity/Publisher** values from Partner Center (*Product management → Product identity*). The Store signs the package itself, so you don't need your own certificate. Store tiles are in `build/appx/`.

### Icon

The app icon lives in `build/icon.ico` / `build/icon.png` (used for the exe, installer and Store package) and `src/assets/` (window and shortcuts). `python3 build/make-icons.py build` regenerates all of them.

## Project layout

| File | Role |
| --- | --- |
| `src/main.js` | Electron main process: window, yt-dlp/FFmpeg management, download processes, cookie export |
| `src/preload.js` | IPC bridge exposed as `window.api` |
| `src/renderer.js` | Browser controls, Now watching panel, downloads list, onboarding |
| `src/shared.js` | YouTube URL parsing and the in-app browser's allowed sites (used by both processes) |
| `src/index.html`, `src/styles.css` | UI |

The embedded browser is a `<webview>` with the persistent partition `persist:browser`. Helper binaries live in `%APPDATA%\TubeGrab\bin`, and settings in `%APPDATA%\TubeGrab\settings.json`.

## Legal

Only download videos that you own, that are licensed for download (e.g. Creative Commons), or that you have permission to download. Downloading may violate YouTube's Terms of Service. You are responsible for how you use this tool.

## License

MIT
