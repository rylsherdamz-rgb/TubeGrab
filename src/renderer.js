const $ = (id) => document.getElementById(id);

const view = $('view');
const address = $('address');
let state;
let mode = 'video';
let current = null; // videoInfo() of the page in the browser, plus its title
const jobs = new Map(); // id -> { el, data }
const tools = {}; // 'yt-dlp' | 'ffmpeg' -> { state, percent, error }

// ---------- browser ----------

function toUrl(text) {
  text = text.trim();
  if (/^[a-z]+:\/\//i.test(text)) return text;
  if (/^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(text)) return 'https://' + text;
  return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(text);
}

const pageTitle = () => (view.getTitle() || '').replace(/\s*-\s*YouTube( Music)?$/, '').replace(/^\(\d+\)\s*/, '');

function syncNav() {
  const url = view.getURL();
  if (document.activeElement !== address) address.value = url === 'about:blank' ? '' : url;
  $('back').disabled = !view.canGoBack();
  $('forward').disabled = !view.canGoForward();

  const info = TG.videoInfo(url);
  const keyOf = (i) => (i ? `${i.videoUrl}|${i.playlistUrl}` : '');
  const changed = keyOf(info) !== keyOf(current);
  current = info && { ...info, title: pageTitle() || (changed ? '' : current.title) };
  renderCurrent(changed);
}

function renderCurrent(changed) {
  $('grab').disabled = !current;
  $('no-video').hidden = !!current;
  $('video').hidden = !current;
  if (!current) return;

  if (changed) {
    $('thumb').parentElement.hidden = !current.id;
    if (current.id) $('thumb').src = `https://i.ytimg.com/vi/${current.id}/mqdefault.jpg`;
    $('playlist').checked = current.kind === 'playlist';
    $('video').classList.remove('pulse');
    void $('video').offsetWidth; // restart the highlight animation
    $('video').classList.add('pulse');
  }
  $('video-title').textContent = current.title || (current.kind === 'playlist' ? 'Playlist' : 'Loading title…');
  $('playlist-wrap').hidden = !current.list || current.kind === 'playlist';
  renderStartButton();
}

function renderStartButton() {
  const playlist = current && (current.kind === 'playlist' || $('playlist').checked);
  const what = mode === 'audio' ? 'MP3' : 'video';
  $('start').innerHTML = `&#11015; Download ${playlist ? 'playlist as ' + (mode === 'audio' ? 'MP3' : 'videos') : what}`;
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

$('thumb').onerror = () => ($('thumb').parentElement.hidden = true);

// ---------- download controls ----------

function setMode(m) {
  mode = m;
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  $('quality').disabled = m === 'audio';
  renderStartButton();
}
for (const btn of document.querySelectorAll('#mode button')) btn.onclick = () => setMode(btn.dataset.mode);
$('playlist').onchange = renderStartButton;

function downloadCurrent(m = mode) {
  if (!current) return;
  queue({ url: view.getURL(), mode: m, title: current.title, playlist: current.kind === 'playlist' || $('playlist').checked });
}

$('start').onclick = () => downloadCurrent();
$('grab').onclick = () => downloadCurrent();
window.api.onShortcut((m) => downloadCurrent(m));
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    downloadCurrent(e.shiftKey ? 'audio' : 'video');
  }
});

function queue({ url, mode: m, title, playlist }) {
  const info = TG.videoInfo(url);
  if (!info) return;
  playlist = !!playlist || info.kind === 'playlist';
  const key = `${m}|${playlist ? info.playlistUrl : info.videoUrl}`;

  // Already downloading this? Just point at it.
  for (const { el, data } of jobs.values()) {
    if (data.key === key && ['starting', 'downloading', 'processing'].includes(data.state)) {
      el.scrollIntoView({ block: 'nearest' });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
      return;
    }
  }

  const opts = { url, mode: m, quality: $('quality').value, playlist };
  const id = crypto.randomUUID();
  addJob(id, { key, opts, title: title || (playlist ? 'Playlist' : 'Video'), mode: m, state: 'starting', percent: 0 });
  window.api.download(id, opts);
}

// ---------- queue list ----------

function addJob(id, data) {
  const el = document.createElement('li');
  el.className = 'job';
  el.innerHTML = `
    <div class="job-title"></div>
    <div class="bar"><div></div></div>
    <div class="job-meta">
      <span class="job-info"></span>
      <span class="job-actions"></span>
    </div>
    <div class="job-error" hidden></div>`;
  $('jobs').prepend(el);
  jobs.set(id, { el, data });
  render(id);
  syncQueueChrome();
}

function render(id) {
  const { el, data } = jobs.get(id);
  el.className = `job ${data.state}${el.classList.contains('flash') ? ' flash' : ''}`;
  el.querySelector('.job-title').textContent = (data.mode === 'audio' ? '♪ ' : '▶ ') + data.title;
  el.querySelector('.job-title').title = data.title;
  el.querySelector('.bar > div').style.width = `${data.percent || 0}%`;

  const item = data.item ? `Item ${data.item} · ` : '';
  const info = {
    starting: data.note || 'Starting…',
    downloading: `${item}${(data.percent || 0).toFixed(1)}%${data.speed ? ' · ' + data.speed : ''}${data.eta ? ' · ' + data.eta + ' left' : ''}`,
    processing: item + (data.mode === 'audio' ? 'Converting to MP3…' : 'Merging video and audio…'),
    done: 'Done',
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
  if (['starting', 'downloading', 'processing'].includes(data.state)) action('Cancel', () => window.api.cancel(id));
  if (data.state === 'done') action(data.file ? 'Show file' : 'Open folder', () => (data.file ? window.api.showFile(data.file) : window.api.openFolder()));
  if (['error', 'cancelled'].includes(data.state)) {
    action('Retry', () => {
      Object.assign(data, { state: 'starting', percent: 0, error: '', note: '', item: '' });
      render(id);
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
  syncQueueChrome();
}

function syncQueueChrome() {
  $('empty').hidden = jobs.size > 0;
  $('clear').hidden = ![...jobs.values()].some(({ data }) => ['done', 'error', 'cancelled'].includes(data.state));
}

window.api.onJobUpdate((patch) => {
  const job = jobs.get(patch.id);
  if (!job) return;
  // Keep the "processing" state once merging starts, even if a late progress line arrives.
  if (job.data.state === 'processing' && patch.state === 'downloading') delete patch.state;
  // A playlist moves on to its next item after merging.
  if (patch.item && patch.item !== job.data.item && job.data.state === 'processing') patch.state = 'downloading';
  Object.assign(job.data, patch);
  render(patch.id);
  syncQueueChrome();
});

window.api.onQueue((d) => queue({ ...d, title: d.url === view.getURL() && current ? current.title : '' }));

$('clear').onclick = () => {
  for (const [id, { data }] of jobs) if (['done', 'error', 'cancelled'].includes(data.state)) removeJob(id);
};

// ---------- setup status & settings ----------

function renderTools() {
  $('folder').textContent = state.settings.downloadDir;
  $('folder').title = state.settings.downloadDir;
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
}

window.api.onToolUpdate(({ tool, ...t }) => {
  tools[tool] = t;
  if (t.state === 'ready') state[tool === 'yt-dlp' ? 'ytdlp' : 'ffmpeg'] = t.path;
  renderTools();
});

$('retry-tools').onclick = () => {
  for (const [tool, t] of Object.entries(tools)) if (t.state === 'error') window.api.installTool(tool);
};
$('folder').onclick = async () => {
  state.settings.downloadDir = await window.api.chooseFolder();
  renderTools();
};
$('open-folder').onclick = () => window.api.openFolder();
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
