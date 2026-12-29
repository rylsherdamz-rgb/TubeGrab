const $ = (id) => document.getElementById(id);

const view = $('view');
const address = $('address');
let state;
let current = null; // videoInfo() of the page in the browser, plus its title
let scope = 'video'; // sheet: this video or the whole playlist
const formats = new Map(); // videoUrl -> summary from the main process (or null while loading)
const jobs = new Map(); // id -> { el, data }
const tools = {}; // 'yt-dlp' | 'ffmpeg' -> { state, percent, error }
const ACTIVE = ['starting', 'downloading', 'processing'];

const icon = (name) => `<svg><use href="#i-${name}" /></svg>`;
const thumbOf = (id) => (id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '');
const qualityLabel = (q) => ({ best: 'Best', 2160: '4K', 1440: '1440p' }[q] || `${q}p`);

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}
function formatDuration(s) {
  if (!s) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// ---------- browser ----------

function toUrl(text) {
  text = text.trim();
  if (/^[a-z]+:\/\//i.test(text)) return text;
  if (/^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(text)) return 'https://' + text;
  return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(text);
}

const pageTitle = () => (view.getTitle() || '').replace(/\s*-\s*YouTube( Music)?$/, '').replace(/^\(\d+\)\s*/, '');
const keyOf = (i) => (i ? `${i.videoUrl}|${i.playlistUrl}` : '');

function syncNav() {
  const url = view.getURL();
  if (document.activeElement !== address) address.value = url === 'about:blank' ? '' : url;
  $('back').disabled = !view.canGoBack();
  $('forward').disabled = !view.canGoForward();

  const info = TG.videoInfo(url);
  const changed = keyOf(info) !== keyOf(current);
  current = info && { ...info, title: pageTitle() || (changed ? '' : current.title) };

  $('detected').hidden = !current;
  $('fab').hidden = !current;
  if (changed) {
    closeSheet();
    if (current) {
      scope = current.kind === 'playlist' ? 'playlist' : 'video';
      $('fab').classList.remove('pop');
      void $('fab').offsetWidth; // restart the entrance animation
      $('fab').classList.add('pop');
      prefetchFormats();
    }
  }
  if (!$('sheet').hidden) renderSheet();
}

view.addEventListener('dom-ready', syncNav);
view.addEventListener('did-navigate', syncNav);
view.addEventListener('did-navigate-in-page', syncNav); // YouTube is a SPA
view.addEventListener('did-start-loading', () => $('loading-bar').classList.add('active'));
view.addEventListener('did-stop-loading', () => {
  $('loading-bar').classList.remove('active');
  syncNav();
});
view.addEventListener('page-title-updated', (e) => {
  document.title = `${e.title} — TubeGrab`;
  syncNav();
});

$('back').onclick = () => view.goBack();
$('forward').onclick = () => view.goForward();
$('reload').onclick = () => view.reload();
$('home').onclick = () => view.loadURL(state.settings.homepage);
$('address-form').onsubmit = (e) => {
  e.preventDefault();
  const url = toUrl(address.value);
  if (TG.isAllowedInBrowser(url)) view.loadURL(url);
  else window.api.openExternal(url); // non-YouTube sites go to the normal browser
  address.blur();
};
address.addEventListener('focus', () => address.select());

// ---------- format sheet ----------

$('sheet-thumb').onerror = () => ($('sheet-thumb').style.visibility = 'hidden');
$('sheet-thumb').onload = () => ($('sheet-thumb').style.visibility = '');

// Fetch sizes in the background as soon as a video opens, so the sheet is instant.
function prefetchFormats() {
  if (!current || !current.videoUrl || formats.has(current.videoUrl) || !state.settings.onboarded) return;
  const key = current.videoUrl;
  formats.set(key, null);
  window.api.probe(key).then((summary) => {
    if (summary) formats.set(key, summary);
    else formats.delete(key); // try again next time the sheet opens
    if (!$('sheet').hidden && current && current.videoUrl === key) renderSheet();
  });
}

function openSheet() {
  if (!current) return;
  closePopovers();
  prefetchFormats();
  renderSheet();
  $('sheet').hidden = false;
  $('fab').classList.add('open');
}
function closeSheet() {
  $('sheet').hidden = true;
  $('fab').classList.remove('open');
}

function renderSheet() {
  if (!current) return closeSheet();
  const playlist = scope === 'playlist';
  const summary = !playlist && current.videoUrl ? formats.get(current.videoUrl) : undefined;
  const loading = !playlist && summary === null;

  $('sheet-thumb').parentElement.hidden = !current.id;
  if (current.id && $('sheet-thumb').dataset.id !== current.id) {
    $('sheet-thumb').dataset.id = current.id;
    $('sheet-thumb').src = thumbOf(current.id);
  }
  $('sheet-title').textContent = playlist ? 'Whole playlist' : (summary && summary.title) || current.title || 'This video';
  $('sheet-sub').textContent = playlist ? current.title || 'Every video in the playlist' : (summary && summary.uploader) || 'YouTube';
  $('sheet-duration').hidden = !(summary && summary.duration);
  if (summary) $('sheet-duration').textContent = formatDuration(summary.duration);

  $('scope').hidden = !(current.list && current.kind === 'video');
  document.querySelectorAll('#scope button').forEach((b) => b.classList.toggle('active', b.dataset.scope === scope));

  const last = state.settings.lastFormat || {};
  const videoRows = summary && summary.video.length ? summary.video : ['1080', '720', '480', '360'].map((quality) => ({ quality }));
  const row = (mode, quality, size) => {
    const li = document.createElement('li');
    const hd = mode === 'video' && Number(quality) >= 720;
    const needsFfmpeg = !state.ffmpeg && (mode === 'audio' || Number(quality) > 720);
    li.innerHTML = `
      <button class="row-btn${last.mode === mode && (mode === 'audio' || last.quality === quality) ? ' last' : ''}">
        <span class="q">${mode === 'audio' ? 'MP3' : qualityLabel(quality)}</span>
        ${hd ? `<span class="tag">${Number(quality) >= 2160 ? '4K' : 'HD'}</span>` : ''}
        <span class="info">${mode === 'audio' ? 'Best quality audio' : 'MP4 video'}${needsFfmpeg ? ' · after setup' : ''}</span>
        <span class="size">${loading ? '<i class="shimmer"></i>' : playlist ? '' : formatSize(size)}</span>
        <span class="go">${icon('download')}</span>
      </button>`;
    li.firstElementChild.onclick = () => pickFormat({ mode, quality });
    return li;
  };
  $('video-rows').replaceChildren(...videoRows.map((r) => row('video', r.quality, r.size)));
  $('audio-rows').replaceChildren(row('audio', 'best', summary && summary.audioSize));

  const busy = Object.values(tools).some((t) => t.state === 'installing') || !state.ytdlp;
  $('sheet-note').textContent = busy
    ? 'TubeGrab is still setting up. Pick a format and it starts as soon as setup finishes.'
    : `Saves to ${state.settings.downloadDir}`;
}

for (const btn of document.querySelectorAll('#scope button')) {
  btn.onclick = () => {
    scope = btn.dataset.scope;
    renderSheet();
  };
}

function pickFormat(fmt) {
  state.settings.lastFormat = fmt;
  window.api.setSetting('lastFormat', fmt);
  closeSheet();
  queue({ url: view.getURL(), ...fmt, title: current.title, playlist: scope === 'playlist' });
}

$('fab').onclick = () => ($('sheet').hidden ? openSheet() : closeSheet());
$('sheet-close').onclick = closeSheet;

// Ctrl+D downloads straight away with the last format used; Ctrl+Shift+D as MP3.
function quickDownload(audio) {
  if (!current) return;
  const fmt = audio ? { mode: 'audio', quality: 'best' } : state.settings.lastFormat || { mode: 'video', quality: '1080' };
  queue({ url: view.getURL(), ...fmt, title: current.title, playlist: current.kind === 'playlist' });
}
window.api.onShortcut((m) => quickDownload(m === 'audio'));
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    quickDownload(e.shiftKey);
  } else if (e.key === 'Escape') {
    closeSheet();
    closePopovers();
  }
});

// ---------- downloads ----------

function queue({ url, mode, quality, title, playlist }) {
  const info = TG.videoInfo(url);
  if (!info) return;
  playlist = !!playlist || info.kind === 'playlist';
  const key = `${mode}|${quality}|${playlist ? info.playlistUrl : info.videoUrl}`;
  const what = mode === 'audio' ? 'MP3' : `${qualityLabel(quality)} MP4`;

  for (const [id, { data }] of jobs) {
    if (data.key === key && ACTIVE.includes(data.state)) {
      toast(`Already downloading “${data.title}”`, 'View', () => openDrawer(id));
      return;
    }
  }

  const opts = { url, mode, quality, playlist };
  const id = crypto.randomUUID();
  const name = title || (playlist ? 'Playlist' : 'Video');
  addJob(id, { key, opts, title: name, what, thumb: thumbOf(info.id), mode, state: 'starting', percent: 0 });
  window.api.download(id, opts);
  toast(`Downloading “${name}” · ${playlist ? 'playlist, ' : ''}${what}`, 'View', () => openDrawer(id));
  $('open-downloads').classList.remove('bump');
  void $('open-downloads').offsetWidth;
  $('open-downloads').classList.add('bump');
}

function addJob(id, data) {
  const el = document.createElement('li');
  el.className = 'job';
  el.innerHTML = `
    <div class="job-thumb"><img alt="" /><span class="job-kind"></span></div>
    <div class="job-body">
      <div class="job-title"></div>
      <div class="bar"><div></div></div>
      <div class="job-meta">
        <span class="job-info"></span>
        <span class="job-actions"></span>
      </div>
      <div class="job-error" hidden></div>
    </div>`;
  const img = el.querySelector('img');
  img.onerror = () => img.remove();
  if (data.thumb) img.src = data.thumb;
  else img.remove();
  $('jobs').prepend(el);
  jobs.set(id, { el, data });
  render(id);
  syncDownloadsChrome();
}

function render(id) {
  const { el, data } = jobs.get(id);
  el.className = `job ${data.state}${el.classList.contains('flash') ? ' flash' : ''}`;
  el.querySelector('.job-kind').innerHTML = icon(data.mode === 'audio' ? 'music' : 'film');
  el.querySelector('.job-title').textContent = data.title;
  el.querySelector('.job-title').title = data.title;
  el.querySelector('.bar > div').style.width = `${data.percent || 0}%`;

  const item = data.item ? `Item ${data.item} · ` : '';
  const info = {
    starting: data.note || 'Starting…',
    downloading: `${item}${(data.percent || 0).toFixed(0)}%${data.speed ? ' · ' + data.speed : ''}${data.eta ? ' · ' + data.eta + ' left' : ''}`,
    processing: item + (data.mode === 'audio' ? 'Converting to MP3…' : 'Finishing up…'),
    done: `Saved · ${data.what}`,
    error: 'Failed',
    cancelled: 'Cancelled',
  }[data.state];
  el.querySelector('.job-info').textContent = info;

  const actions = el.querySelector('.job-actions');
  actions.replaceChildren();
  const action = (label, fn) => {
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = label;
    b.onclick = fn;
    actions.append(b);
  };
  if (ACTIVE.includes(data.state)) action('Cancel', () => window.api.cancel(id));
  if (data.state === 'done') action(data.file ? 'Show file' : 'Open folder', () => (data.file ? window.api.showFile(data.file) : window.api.openFolder()));
  if (['error', 'cancelled'].includes(data.state)) {
    action('Retry', () => {
      Object.assign(data, { state: 'starting', percent: 0, error: '', note: '', item: '' });
      render(id);
      syncDownloadsChrome();
      window.api.download(id, data.opts);
    });
    action('Remove', () => removeJob(id));
  }

  const err = el.querySelector('.job-error');
  err.hidden = !data.error;
  err.textContent = data.error || '';
  err.title = data.detail || '';
}

function removeJob(id) {
  jobs.get(id).el.remove();
  jobs.delete(id);
  syncDownloadsChrome();
}

function syncDownloadsChrome() {
  const all = [...jobs.values()].map((j) => j.data);
  const active = all.filter((d) => ACTIVE.includes(d.state));
  $('empty').hidden = jobs.size > 0;
  $('clear').hidden = !all.some((d) => !ACTIVE.includes(d.state));
  $('badge').hidden = !active.length;
  $('badge').textContent = active.length;
  // Overall progress ring around the downloads button.
  $('ring').hidden = !active.length;
  const pct = active.length ? active.reduce((sum, d) => sum + (d.percent || 0), 0) / active.length : 0;
  $('ring').style.setProperty('--p', pct);
}

window.api.onJobUpdate((patch) => {
  const job = jobs.get(patch.id);
  if (!job) return;
  const before = job.data.state;
  // Keep the "processing" state once merging starts, even if a late progress line arrives.
  if (before === 'processing' && patch.state === 'downloading') delete patch.state;
  // A playlist moves on to its next item after merging.
  if (patch.item && patch.item !== job.data.item && before === 'processing') patch.state = 'downloading';
  Object.assign(job.data, patch);
  render(patch.id);
  syncDownloadsChrome();

  if (patch.state && patch.state !== before) {
    const d = job.data;
    if (d.state === 'done') toast(`Saved “${d.title}”`, d.file ? 'Show' : 'Open', () => (d.file ? window.api.showFile(d.file) : window.api.openFolder()));
    if (d.state === 'error') toast(`Couldn't download “${d.title}”`, 'Details', () => openDrawer(patch.id), 'error');
  }
});

window.api.onQueue((d) =>
  queue({ quality: (state.settings.lastFormat || {}).quality || '1080', ...d, title: d.url === view.getURL() && current ? current.title : '' })
);

$('clear').onclick = () => {
  for (const [id, { data }] of jobs) if (!ACTIVE.includes(data.state)) removeJob(id);
};
$('open-folder').onclick = () => window.api.openFolder();

// ---------- drawer, settings menu, toasts ----------

function closePopovers() {
  $('drawer').hidden = $('settings').hidden = $('scrim').hidden = true;
}
function openDrawer(highlightId) {
  closeSheet();
  $('settings').hidden = true;
  $('drawer').hidden = $('scrim').hidden = false;
  const job = highlightId && jobs.get(highlightId);
  if (job) {
    job.el.scrollIntoView({ block: 'nearest' });
    job.el.classList.remove('flash');
    void job.el.offsetWidth;
    job.el.classList.add('flash');
  }
}
$('open-downloads').onclick = () => ($('drawer').hidden ? openDrawer() : closePopovers());
$('drawer-close').onclick = closePopovers;
$('scrim').onclick = closePopovers;
$('open-settings').onclick = () => {
  const show = $('settings').hidden;
  closePopovers();
  closeSheet();
  $('settings').hidden = !show;
};
view.addEventListener('focus', () => {
  closeSheet();
  $('settings').hidden = true;
});

function toast(text, actionLabel, onAction, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  if (actionLabel) {
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = actionLabel;
    b.onclick = () => {
      onAction();
      el.remove();
    };
    el.append(b);
  }
  $('toasts').append(el);
  while ($('toasts').children.length > 3) $('toasts').firstElementChild.remove();
  setTimeout(() => el.classList.add('out'), 4500);
  setTimeout(() => el.remove(), 5000);
}

// ---------- setup status & settings ----------

function renderTools() {
  $('folder').textContent = state.settings.downloadDir;
  $('folder').title = `${state.settings.downloadDir} (click to change)`;
  $('cookies').checked = state.settings.useBrowserCookies;

  const names = { 'yt-dlp': 'downloader', ffmpeg: 'FFmpeg' };
  const busy = Object.entries(tools).find(([, t]) => t.state === 'installing');
  const failed = Object.entries(tools).find(([, t]) => t.state === 'error');
  let text;
  if (busy) text = `Setting up ${names[busy[0]]}… ${Math.round(busy[1].percent || 0)}%`;
  else if (failed) text = `Couldn't set up ${names[failed[0]]}. Check your internet connection.`;
  else if (!state.ytdlp) text = 'Setting up…';
  else if (!state.ffmpeg) text = state.isWin ? 'Ready (up to 720p until FFmpeg is set up)' : 'Ready (install ffmpeg for HD and MP3)';
  else text = 'Ready';

  $('tools-status').textContent = text;
  $('tools-status').title = failed ? failed[1].error : '';
  $('tools-status').classList.toggle('ok', text === 'Ready');
  $('retry-tools').hidden = !failed;
  $('tools-bar').hidden = !busy;
  if (busy) $('tools-bar').firstElementChild.style.width = `${busy[1].percent || 0}%`;
  $('setup-dot').hidden = !(busy || failed);
  $('setup-dot').classList.toggle('error', !!failed && !busy);
  if (!$('sheet').hidden) renderSheet();
}

window.api.onToolUpdate(({ tool, ...t }) => {
  tools[tool] = t;
  if (t.state === 'ready') state[tool === 'yt-dlp' ? 'ytdlp' : 'ffmpeg'] = t.path;
  if (t.state === 'ready' && tool === 'yt-dlp') prefetchFormats();
  renderTools();
});

$('retry-tools').onclick = () => {
  for (const [tool, t] of Object.entries(tools)) if (t.state === 'error') window.api.installTool(tool);
};
$('folder').onclick = async () => {
  state.settings.downloadDir = await window.api.chooseFolder();
  renderTools();
};
$('cookies').onchange = (e) => {
  state.settings.useBrowserCookies = e.target.checked;
  window.api.setSetting('useBrowserCookies', e.target.checked);
};
$('add-desktop').onclick = async () => {
  const { made, error } = await window.api.createShortcuts({ app: true, folder: true });
  $('desktop-status').textContent = error || (made.length ? 'Added to your desktop' : "Couldn't add shortcuts");
};

// ---------- onboarding ----------

$('get-started').onclick = () => {
  if (state.isWin && ($('sc-app').checked || $('sc-folder').checked)) {
    window.api.createShortcuts({ app: $('sc-app').checked, folder: $('sc-folder').checked });
  }
  $('onboarding').hidden = true;
  $('app').inert = false;
  state.settings.onboarded = true;
  window.api.setSetting('onboarded', true); // kicks off the automatic setup
  prefetchFormats();
  view.focus();
};

// ---------- boot ----------

(async () => {
  state = await window.api.getState();
  for (const tool of state.installing) tools[tool] = { state: 'installing', percent: 0 };
  renderTools();
  $('desktop-opts').hidden = $('desktop-row').hidden = !state.isWin;
  if (!state.settings.onboarded) {
    $('onboarding').hidden = false;
    $('app').inert = true;
    $('get-started').focus();
  }
  view.src = state.settings.homepage;
})();
