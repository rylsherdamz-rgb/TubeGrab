const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { videoInfo, isAllowedInBrowser } = require('./shared');

const IS_WIN = process.platform === 'win32';
const BROWSER_PARTITION = 'persist:browser';

const binDir = () => path.join(app.getPath('userData'), 'bin');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

let win;
const jobs = new Map(); // id -> child process
const cancelled = new Set(); // ids cancelled before their process started

// ---------- settings ----------

function loadSettings() {
  const defaults = {
    downloadDir: path.join(app.getPath('downloads'), 'TubeGrab'),
    useBrowserCookies: true,
    homepage: 'https://www.youtube.com',
    onboarded: false,
    ytdlpCheckedAt: 0,
    lastFormat: { mode: 'video', quality: '1080' },
  };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    return defaults;
  }
}

function saveSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}

let settings;

// ---------- binaries (yt-dlp / ffmpeg) ----------

function findOnPath(name) {
  const exts = IS_WIN ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function localBin(name) {
  const p = path.join(binDir(), IS_WIN ? `${name}.exe` : name);
  return fs.existsSync(p) ? p : null;
}

const ytdlpPath = () => localBin('yt-dlp') || findOnPath('yt-dlp');
const ffmpegPath = () => localBin('ffmpeg') || findOnPath('ffmpeg');

async function downloadFile(url, dest, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  let got = 0;
  for await (const chunk of res.body) {
    out.write(chunk);
    got += chunk.length;
    if (total && onProgress) onProgress(got / total);
  }
  await new Promise((r) => out.end(r));
  fs.renameSync(tmp, dest);
}

async function installYtdlp() {
  fs.mkdirSync(binDir(), { recursive: true });
  const asset = IS_WIN ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp_linux';
  const dest = path.join(binDir(), IS_WIN ? 'yt-dlp.exe' : 'yt-dlp');
  await downloadFile(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`, dest, (p) =>
    sendTool('yt-dlp', { state: 'installing', percent: p * 100 })
  );
  if (!IS_WIN) fs.chmodSync(dest, 0o755);
  settings.ytdlpCheckedAt = Date.now();
  saveSettings(settings);
  return dest;
}

async function installFfmpeg() {
  if (!IS_WIN) throw new Error('Automatic FFmpeg install is Windows-only. Install ffmpeg with your package manager.');
  fs.mkdirSync(binDir(), { recursive: true });
  const zip = path.join(binDir(), 'ffmpeg.zip');
  await downloadFile(
    'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    zip,
    (p) => sendTool('ffmpeg', { state: 'installing', percent: p * 90 })
  );
  sendTool('ffmpeg', { state: 'installing', percent: 95 });
  const extractDir = path.join(binDir(), 'ffmpeg-extract');
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir);
  // Windows 10+ ships bsdtar, which can read zip files.
  await new Promise((resolve, reject) =>
    execFile('tar', ['-xf', zip, '-C', extractDir], (err) => (err ? reject(err) : resolve()))
  );
  const inner = fs.readdirSync(extractDir).find((d) => d.startsWith('ffmpeg'));
  for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
    fs.copyFileSync(path.join(extractDir, inner, 'bin', exe), path.join(binDir(), exe));
  }
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.rmSync(zip, { force: true });
  return ffmpegPath();
}

function sendTool(tool, patch) {
  win?.webContents.send('tool-update', { tool, ...patch });
}

// One install per tool at a time; downloads wait on it instead of racing it.
const installs = {};
function ensureTool(tool, { force = false } = {}) {
  if (installs[tool]) return installs[tool];
  const existing = tool === 'yt-dlp' ? ytdlpPath() : ffmpegPath();
  if (existing && !force) return Promise.resolve(existing);
  sendTool(tool, { state: 'installing', percent: 0 });
  installs[tool] = (tool === 'yt-dlp' ? installYtdlp() : installFfmpeg())
    .then((p) => {
      sendTool(tool, { state: 'ready', path: p });
      return p;
    })
    .catch((err) => {
      sendTool(tool, { state: existing ? 'ready' : 'error', path: existing, error: err.message });
      if (!existing) throw err;
      return existing; // a failed update keeps the old binary
    })
    .finally(() => delete installs[tool]);
  return installs[tool];
}

// Called once the window is up: install anything missing, keep yt-dlp fresh.
function autoSetup() {
  if (!settings.onboarded) return;
  ensureTool('yt-dlp').catch(() => {});
  if (IS_WIN) ensureTool('ffmpeg').catch(() => {});
  const WEEK = 7 * 24 * 3600 * 1000;
  if (ytdlpPath() && Date.now() - (settings.ytdlpCheckedAt || 0) > WEEK) ensureTool('yt-dlp', { force: true }).catch(() => {});
}

// ---------- cookies from the embedded browser ----------

// Export the embedded browser's YouTube/Google cookies in Netscape format so
// yt-dlp can access age-restricted or members-only videos you're signed in for.
async function writeCookieFile() {
  const ses = session.fromPartition(BROWSER_PARTITION);
  const all = await ses.cookies.get({});
  const wanted = all.filter((c) => /(^|\.)(youtube\.com|google\.com)$/.test(c.domain.replace(/^\./, '')));
  if (!wanted.length) return null;
  const lines = ['# Netscape HTTP Cookie File'];
  for (const c of wanted) {
    const domain = c.hostOnly ? c.domain : c.domain.startsWith('.') ? c.domain : '.' + c.domain;
    lines.push(
      [
        domain,
        domain.startsWith('.') ? 'TRUE' : 'FALSE',
        c.path || '/',
        c.secure ? 'TRUE' : 'FALSE',
        Math.floor(c.expirationDate || 0),
        c.name,
        c.value,
      ].join('\t')
    );
  }
  const file = path.join(app.getPath('temp'), `tubegrab-cookies-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  return file;
}

// ---------- formats for the download sheet ----------

const TIERS = [2160, 1440, 1080, 720, 480, 360];

// Reduce yt-dlp's format list to what the sheet shows: one row per resolution tier with
// an approximate size (video + best audio, as the download merges them), plus MP3.
function summarize(j) {
  const fmts = j.formats || [];
  const size = (f) => (f && (f.filesize || f.filesize_approx || (f.tbr && j.duration ? f.tbr * 125 * j.duration : 0))) || 0;
  const audio = fmts.filter((f) => f.vcodec === 'none' && f.acodec !== 'none').sort((a, b) => (b.abr || 0) - (a.abr || 0))[0];
  const video = [];
  TIERS.forEach((tier, i) => {
    const lower = TIERS[i + 1] || 0;
    const inTier = fmts.filter((f) => f.vcodec !== 'none' && f.height > lower && f.height <= tier);
    if (!inTier.length) return;
    const pick = inTier.sort((a, b) => (b.ext === 'mp4') - (a.ext === 'mp4') || (b.tbr || 0) - (a.tbr || 0))[0];
    video.push({ quality: String(tier), size: size(pick) + (pick.acodec === 'none' ? size(audio) : 0) });
  });
  return {
    title: j.title,
    uploader: j.uploader || j.channel || '',
    duration: j.duration || 0,
    video,
    // MP3 at --audio-quality 0 averages about 245 kb/s.
    audioSize: j.duration ? Math.round((j.duration * 245000) / 8) : 0,
  };
}

const probes = new Map(); // videoUrl -> Promise<summary>
function probeFormats(url) {
  const info = videoInfo(url);
  if (!info || !info.videoUrl) return Promise.resolve(null);
  if (probes.has(info.videoUrl)) return probes.get(info.videoUrl);
  const p = (async () => {
    const bin = await ensureTool('yt-dlp');
    const cookieFile = settings.useBrowserCookies ? await writeCookieFile() : null;
    const args = ['-J', '--no-playlist', '--no-warnings'];
    if (cookieFile) args.push('--cookies', cookieFile);
    args.push('--', info.videoUrl);
    try {
      const out = await new Promise((resolve, reject) =>
        execFile(bin, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000 }, (err, stdout) =>
          err ? reject(err) : resolve(stdout)
        )
      );
      return summarize(JSON.parse(out));
    } finally {
      if (cookieFile) fs.rmSync(cookieFile, { force: true });
    }
  })();
  probes.set(info.videoUrl, p);
  p.catch(() => probes.delete(info.videoUrl));
  return p;
}

// ---------- downloading ----------

function buildArgs({ url, mode, quality, playlist }, cookieFile) {
  const ff = ffmpegPath();
  const args = [
    '--newline',
    '--no-simulate',
    '--no-mtime',
    '-P', settings.downloadDir,
    '-o', playlist ? '%(playlist_title)s/%(playlist_index)03d - %(title)s.%(ext)s' : '%(title)s.%(ext)s',
    '--progress-template', 'download:PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print', 'before_dl:TITLE|%(title)s',
    '--print', 'after_move:FILE|%(filepath)s',
    playlist ? '--yes-playlist' : '--no-playlist',
  ];

  if (ff) args.push('--ffmpeg-location', ff);
  if (cookieFile) args.push('--cookies', cookieFile);

  if (mode === 'audio') {
    if (ff) args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0', '--embed-thumbnail');
    else args.push('-f', 'ba[ext=m4a]/ba');
  } else {
    const h = quality === 'best' ? '' : `res:${quality},`;
    if (ff) args.push('-f', 'bv*+ba/b', '-S', `${h}ext:mp4:m4a`, '--merge-output-format', 'mp4');
    // Without ffmpeg we can only take single-file formats (usually up to 720p).
    else args.push('-f', 'b[ext=mp4]/b', '-S', `${h}ext:mp4`);
  }

  args.push('--', url);
  return args;
}

// Turn yt-dlp's error output into something a person can act on.
function friendlyError(text) {
  const rules = [
    [/Unsupported URL/i, "This page isn't a video TubeGrab can download."],
    [/confirm your age|age.restricted|inappropriate for some users/i, 'This video is age-restricted. Sign in to YouTube in the browser, keep "Use browser sign-in" on, then retry.'],
    [/not a bot|Sign in to confirm/i, 'YouTube asked for a sign-in. Sign in to YouTube in the browser, keep "Use browser sign-in" on, then retry.'],
    [/Private video/i, 'This video is private.'],
    [/members.only|Join this channel/i, 'This video is for channel members only.'],
    [/Video unavailable|This video is not available|has been removed/i, 'This video is unavailable.'],
    [/Premieres in|live event will begin/i, "This video hasn't started yet."],
    [/No space left/i, 'Your disk is full.'],
    [/getaddrinfo|Unable to download (webpage|API page)|connect to proxy|timed out|Connection reset/i, 'Network problem. Check your connection and retry.'],
    [/HTTP Error 403|Requested format is not available|nsig|Signature|Precondition/i, 'YouTube changed something. TubeGrab is updating its downloader, retry in a moment.'],
  ];
  for (const [re, msg] of rules) if (re.test(text)) return msg;
  return (
    text
      .replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '')
      .replace(/;?\s*please report this issue.*$/is, '')
      .trim() || 'Download failed.'
  );
}

async function startDownload(id, opts) {
  const send = (patch) => win?.webContents.send('job-update', { id, ...patch });
  const info = videoInfo(opts.url);
  if (!info) throw new Error("This page isn't a YouTube video.");
  opts = { ...opts, url: opts.playlist && info.playlistUrl ? info.playlistUrl : info.videoUrl || info.playlistUrl };

  if (!ytdlpPath() || installs['yt-dlp']) send({ state: 'starting', note: 'Setting up the downloader…' });
  const bin = await ensureTool('yt-dlp');
  if (installs.ffmpeg) {
    send({ state: 'starting', note: 'Waiting for FFmpeg setup…' });
    await installs.ffmpeg.catch(() => {});
  }
  if (cancelled.delete(id)) return send({ state: 'cancelled' });

  fs.mkdirSync(settings.downloadDir, { recursive: true });
  const cookieFile = settings.useBrowserCookies ? await writeCookieFile() : null;
  const args = buildArgs(opts, cookieFile);

  const child = spawn(bin, args, { windowsHide: true });
  jobs.set(id, child);
  send({ state: 'starting', note: 'Getting video info…' });

  let lastFile = null;
  let errText = '';
  const onLine = (line) => {
    line = line.trim();
    if (!line) return;
    if (line.startsWith('PROG|')) {
      const [, pct, speed, eta] = line.split('|');
      send({ state: 'downloading', percent: parseFloat(pct) || 0, speed: (speed || '').trim(), eta: (eta || '').trim() });
    } else if (line.startsWith('TITLE|')) {
      send({ title: line.slice(6) });
    } else if (line.startsWith('FILE|')) {
      lastFile = line.slice(5);
      send({ file: lastFile });
    } else if (line.includes('[ExtractAudio]') || line.includes('[Merger]')) {
      send({ state: 'processing' });
    } else if (/Downloading item (\d+) of (\d+)/.test(line)) {
      const [, n, total] = line.match(/Downloading item (\d+) of (\d+)/);
      send({ item: `${n} of ${total}` });
    } else if (line.startsWith('ERROR')) {
      errText = line;
    }
  };

  const lineReader = (stream) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d.toString();
      const parts = buf.split(/\r?\n/);
      buf = parts.pop();
      parts.forEach(onLine);
    });
  };
  lineReader(child.stdout);
  lineReader(child.stderr);

  child.on('error', (err) => {
    errText = err.message;
  });

  child.on('close', (code) => {
    jobs.delete(id);
    if (cookieFile) fs.rmSync(cookieFile, { force: true });
    if (child.cancelled) send({ state: 'cancelled' });
    else if (code === 0) send({ state: 'done', percent: 100, file: lastFile });
    else {
      send({ state: 'error', error: friendlyError(errText || `yt-dlp exited with code ${code}`), detail: errText });
      // Breakage on YouTube's side is usually fixed by a newer yt-dlp.
      if (/HTTP Error 403|Requested format is not available|nsig|Signature|Precondition/i.test(errText)) {
        ensureTool('yt-dlp', { force: true }).catch(() => {});
      }
    }
  });
}

function cancelJob(id) {
  const child = jobs.get(id);
  if (!child) return cancelled.add(id);
  child.cancelled = true;
  // yt-dlp may have spawned ffmpeg; kill the whole tree on Windows.
  if (IS_WIN) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill('SIGTERM');
}

// ---------- desktop shortcuts ----------

// The Windows shell can't read icons inside app.asar, so keep a copy beside the settings.
function iconFile() {
  const dest = path.join(app.getPath('userData'), 'TubeGrab.ico');
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, fs.readFileSync(path.join(__dirname, 'assets', 'icon.ico')));
  return dest;
}

function appShortcutTarget() {
  if (!app.isPackaged) return { target: process.execPath, args: `"${app.getAppPath()}"` };
  if (process.windowsStore) {
    // Store apps live in <WindowsApps>\<Name>_<Version>_<Arch>_<Resource>_<PublisherId>\ and can
    // only be launched through their AppUserModelID.
    const full = process.execPath.split(path.sep).find((p) => /^[^_]+_[^_]+_[^_]+_[^_]*_[a-z0-9]{13}$/i.test(p));
    if (!full) return null;
    const parts = full.split('_');
    return {
      target: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'),
      args: `shell:AppsFolder\\${parts[0]}_${parts[parts.length - 1]}!TubeGrab`,
    };
  }
  // The portable build runs from a temp folder; point at the real .exe.
  return { target: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: '' };
}

const desktopLink = (name) => path.join(app.getPath('desktop'), `${name}.lnk`);

function createDesktopShortcuts({ app: wantApp, folder }) {
  if (!IS_WIN) return { made: [], error: 'Desktop shortcuts are only available on Windows.' };
  const icon = iconFile();
  const made = [];
  if (folder) {
    fs.mkdirSync(settings.downloadDir, { recursive: true });
    const ok = shell.writeShortcutLink(desktopLink('TubeGrab Downloads'), {
      target: settings.downloadDir,
      icon,
      iconIndex: 0,
      description: 'Videos and music saved by TubeGrab',
    });
    if (ok) made.push('folder');
  }
  const t = wantApp && appShortcutTarget();
  if (t && shell.writeShortcutLink(desktopLink('TubeGrab'), { ...t, icon, iconIndex: 0, description: 'TubeGrab' })) {
    made.push('app');
  }
  return { made };
}

// ---------- window ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0f1115',
    title: 'TubeGrab',
    icon: path.join(__dirname, 'assets', IS_WIN ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}

// Lock down the embedded browser and give it a right-click "Download" option.
app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;

  // YouTube (and Google sign-in) stays in the app; ads and outbound links open in the
  // user's normal browser instead of hijacking the downloader.
  const openOutside = (url) => /^https?:/i.test(url) && shell.openExternal(url);
  const guard = (e, url) => {
    if (e.isMainFrame === false || isAllowedInBrowser(url)) return;
    e.preventDefault();
    openOutside(url);
  };
  contents.on('will-navigate', (e, url) => guard(e, e.url || url));
  contents.on('will-redirect', (e, url) => guard(e, e.url || url));
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedInBrowser(url)) contents.loadURL(url); // popups/new tabs open in the same view
    else openOutside(url);
    return { action: 'deny' };
  });

  // Ctrl+D downloads the current video even while the page has focus.
  contents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && input.key.toLowerCase() === 'd') {
      e.preventDefault();
      win.webContents.send('shortcut', input.shift ? 'audio' : 'video');
    }
  });

  contents.on('context-menu', (_ev, params) => {
    const target = videoInfo(params.linkURL) ? params.linkURL : params.pageURL;
    const items = [];
    if (params.linkURL) items.push({ label: 'Open link', click: () => contents.loadURL(params.linkURL) });
    if (videoInfo(target)) {
      items.push(
        { label: 'Download video (MP4)', click: () => win.webContents.send('queue', { url: target, mode: 'video' }) },
        { label: 'Download audio (MP3)', click: () => win.webContents.send('queue', { url: target, mode: 'audio' }) }
      );
    }
    items.push(
      { type: 'separator' },
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Reload', click: () => contents.reload() },
      { type: 'separator' },
      { role: 'copy' },
      { role: 'paste' },
      { label: 'Inspect', click: () => contents.inspectElement(params.x, params.y) }
    );
    Menu.buildFromTemplate(items).popup();
  });
});

// ---------- IPC ----------

ipcMain.handle('get-state', () => ({
  settings,
  ytdlp: ytdlpPath(),
  ffmpeg: ffmpegPath(),
  installing: Object.keys(installs),
  isWin: IS_WIN,
}));

ipcMain.handle('download', async (_e, id, opts) => {
  try {
    await startDownload(id, opts);
  } catch (err) {
    cancelled.delete(id);
    win.webContents.send('job-update', { id, state: 'error', error: err.message });
  }
});

ipcMain.handle('cancel', (_e, id) => cancelJob(id));
ipcMain.handle('probe', (_e, url) => probeFormats(url).catch(() => null));

ipcMain.handle('choose-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.downloadDir });
  if (r.canceled || !r.filePaths[0]) return settings.downloadDir;
  settings.downloadDir = r.filePaths[0];
  saveSettings(settings);
  // Keep the desktop folder shortcut pointing at the new folder.
  if (IS_WIN && fs.existsSync(desktopLink('TubeGrab Downloads'))) {
    shell.writeShortcutLink(desktopLink('TubeGrab Downloads'), 'update', { target: settings.downloadDir });
  }
  return settings.downloadDir;
});

ipcMain.handle('set-setting', (_e, key, value) => {
  if (!['useBrowserCookies', 'onboarded', 'lastFormat'].includes(key)) return;
  settings[key] = value;
  saveSettings(settings);
  if (key === 'onboarded' && value) autoSetup();
});

ipcMain.handle('create-shortcuts', (_e, which) => {
  try {
    return createDesktopShortcuts(which);
  } catch (err) {
    return { made: [], error: err.message };
  }
});

ipcMain.handle('open-external', (_e, url) => /^https?:/i.test(url) && shell.openExternal(url));

ipcMain.handle('open-folder', () => {
  fs.mkdirSync(settings.downloadDir, { recursive: true });
  return shell.openPath(settings.downloadDir);
});
ipcMain.handle('show-file', (_e, file) => shell.showItemInFolder(file));

ipcMain.handle('install-tool', (_e, tool, force) => ensureTool(tool, { force }).catch(() => null));

// ---------- lifecycle ----------

app.whenReady().then(() => {
  settings = loadSettings();
  createWindow();
  win.webContents.once('did-finish-load', autoSetup);
});

app.on('window-all-closed', () => {
  for (const id of jobs.keys()) cancelJob(id);
  app.quit();
});
