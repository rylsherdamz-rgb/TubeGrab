const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

const IS_WIN = process.platform === 'win32';
const BROWSER_PARTITION = 'persist:browser';

const binDir = () => path.join(app.getPath('userData'), 'bin');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

let win;
const jobs = new Map(); // id -> child process

// ---------- settings ----------

function loadSettings() {
  const defaults = {
    downloadDir: path.join(app.getPath('downloads'), 'TubeGrab'),
    useBrowserCookies: true,
    homepage: 'https://www.youtube.com',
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
    sendStatus(`Downloading yt-dlp… ${Math.round(p * 100)}%`)
  );
  if (!IS_WIN) fs.chmodSync(dest, 0o755);
  return dest;
}

async function installFfmpeg() {
  if (!IS_WIN) throw new Error('Automatic FFmpeg install is Windows-only. Install ffmpeg with your package manager.');
  fs.mkdirSync(binDir(), { recursive: true });
  const zip = path.join(binDir(), 'ffmpeg.zip');
  await downloadFile(
    'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    zip,
    (p) => sendStatus(`Downloading FFmpeg… ${Math.round(p * 100)}%`)
  );
  sendStatus('Extracting FFmpeg…');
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
  sendStatus('FFmpeg installed.');
}

function sendStatus(text) {
  win?.webContents.send('status', text);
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

async function startDownload(id, opts) {
  let bin = ytdlpPath();
  if (!bin) bin = await installYtdlp();

  fs.mkdirSync(settings.downloadDir, { recursive: true });
  const cookieFile = settings.useBrowserCookies ? await writeCookieFile() : null;
  const args = buildArgs(opts, cookieFile);

  const child = spawn(bin, args, { windowsHide: true });
  jobs.set(id, child);
  const send = (patch) => win?.webContents.send('job-update', { id, ...patch });
  send({ state: 'downloading' });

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
    else send({ state: 'error', error: errText || `yt-dlp exited with code ${code}` });
  });
}

function cancelJob(id) {
  const child = jobs.get(id);
  if (!child) return;
  child.cancelled = true;
  // yt-dlp may have spawned ffmpeg; kill the whole tree on Windows.
  if (IS_WIN) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill('SIGTERM');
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

  contents.setWindowOpenHandler(({ url }) => {
    contents.loadURL(url); // open popups/new tabs in the same view
    return { action: 'deny' };
  });

  contents.on('context-menu', (_ev, params) => {
    const target = params.linkURL || params.pageURL;
    const items = [];
    if (params.linkURL) items.push({ label: 'Open link', click: () => contents.loadURL(params.linkURL) });
    items.push(
      { label: 'Download video (MP4)', click: () => win.webContents.send('queue', { url: target, mode: 'video' }) },
      { label: 'Download audio (MP3)', click: () => win.webContents.send('queue', { url: target, mode: 'audio' }) },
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
  isWin: IS_WIN,
}));

ipcMain.handle('download', async (_e, id, opts) => {
  try {
    await startDownload(id, opts);
  } catch (err) {
    win.webContents.send('job-update', { id, state: 'error', error: err.message });
  }
});

ipcMain.handle('cancel', (_e, id) => cancelJob(id));

ipcMain.handle('choose-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.downloadDir });
  if (r.canceled || !r.filePaths[0]) return settings.downloadDir;
  settings.downloadDir = r.filePaths[0];
  saveSettings(settings);
  return settings.downloadDir;
});

ipcMain.handle('set-setting', (_e, key, value) => {
  settings[key] = value;
  saveSettings(settings);
});

ipcMain.handle('open-folder', () => {
  fs.mkdirSync(settings.downloadDir, { recursive: true });
  return shell.openPath(settings.downloadDir);
});
ipcMain.handle('show-file', (_e, file) => shell.showItemInFolder(file));

ipcMain.handle('install-ffmpeg', async () => {
  await installFfmpeg();
  return ffmpegPath();
});

ipcMain.handle('update-ytdlp', async () => {
  sendStatus('Updating yt-dlp…');
  const p = await installYtdlp();
  sendStatus('yt-dlp is up to date.');
  return p;
});

// ---------- lifecycle ----------

app.whenReady().then(() => {
  settings = loadSettings();
  createWindow();
});

app.on('window-all-closed', () => {
  for (const id of jobs.keys()) cancelJob(id);
  app.quit();
});
