const $ = (id) => document.getElementById(id);

const view = $('view');
const address = $('address');
let state;
let mode = 'video';
const jobs = new Map(); // id -> { el, data }

// ---------- browser ----------

function isDownloadable(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, '');
    if (host === 'youtu.be') return u.pathname.length > 1;
    if (host === 'youtube.com' || host === 'music.youtube.com') {
      return u.pathname === '/watch' || u.pathname.startsWith('/shorts/') || u.pathname === '/playlist' || u.pathname.startsWith('/live/');
    }
  } catch {}
  return false;
}

function toUrl(text) {
  text = text.trim();
  if (/^[a-z]+:\/\//i.test(text)) return text;
  if (/^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(text)) return 'https://' + text;
  return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(text);
}

function syncNav() {
  const url = view.getURL();
  if (document.activeElement !== address) address.value = url === 'about:blank' ? '' : url;
  $('back').disabled = !view.canGoBack();
  $('forward').disabled = !view.canGoForward();
  $('grab').disabled = !isDownloadable(url);
  if (isDownloadable(url)) $('url').value = url;
}

view.addEventListener('dom-ready', syncNav);
view.addEventListener('did-navigate', syncNav);
view.addEventListener('did-navigate-in-page', syncNav); // YouTube is a SPA
view.addEventListener('did-start-loading', () => $('loading-bar').classList.add('active'));
view.addEventListener('did-stop-loading', () => {
  $('loading-bar').classList.remove('active');
  syncNav();
});
view.addEventListener('page-title-updated', (e) => (document.title = `${e.title} — TubeGrab`));

$('back').onclick = () => view.goBack();
$('forward').onclick = () => view.goForward();
$('reload').onclick = () => view.reload();
$('home').onclick = () => view.loadURL(state.settings.homepage);
$('address-form').onsubmit = (e) => {
  e.preventDefault();
  view.loadURL(toUrl(address.value));
  address.blur();
};
address.addEventListener('focus', () => address.select());

$('grab').onclick = () => queue({ url: view.getURL(), mode });

// ---------- download form ----------

for (const btn of document.querySelectorAll('#mode button')) {
  btn.onclick = () => {
    mode = btn.dataset.mode;
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('active', b === btn));
    $('quality').disabled = mode === 'audio';
  };
}

$('start').onclick = () => {
  const url = $('url').value.trim();
  if (!url) return $('url').focus();
  queue({ url, mode });
};
$('url').addEventListener('keydown', (e) => e.key === 'Enter' && $('start').click());

function queue({ url, mode: m }) {
  let isPlaylistPage = false;
  try {
    isPlaylistPage = new URL(url).pathname === '/playlist';
  } catch {}
  const opts = { url, mode: m, quality: $('quality').value, playlist: $('playlist').checked || isPlaylistPage };
  const id = crypto.randomUUID();
  addJob(id, { title: url, mode: m, state: 'starting', percent: 0 });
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
  $('empty').hidden = true;
}

function render(id) {
  const { el, data } = jobs.get(id);
  el.className = `job ${data.state}`;
  el.querySelector('.job-title').textContent = (data.mode === 'audio' ? '♪ ' : '▶ ') + data.title;
  el.querySelector('.bar > div').style.width = `${data.percent || 0}%`;

  const info = {
    starting: 'Starting…',
    downloading: `${(data.percent || 0).toFixed(1)}%${data.speed ? ' · ' + data.speed : ''}${data.eta ? ' · ETA ' + data.eta : ''}`,
    processing: data.mode === 'audio' ? 'Converting to MP3…' : 'Merging video + audio…',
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
  if (data.state === 'done' && data.file) action('Show', () => window.api.showFile(data.file));

  const err = el.querySelector('.job-error');
  err.hidden = !data.error;
  err.textContent = data.error || '';
}

window.api.onJobUpdate((patch) => {
  const job = jobs.get(patch.id);
  if (!job) return;
  // Keep the "processing" state once merging starts, even if a late progress line arrives.
  if (job.data.state === 'processing' && patch.state === 'downloading') delete patch.state;
  Object.assign(job.data, patch);
  render(patch.id);
});

window.api.onQueue(queue);

$('clear').onclick = () => {
  for (const [id, { el, data }] of jobs) {
    if (['done', 'error', 'cancelled'].includes(data.state)) {
      el.remove();
      jobs.delete(id);
    }
  }
  $('empty').hidden = jobs.size > 0;
};

// ---------- settings ----------

let statusTimer;
window.api.onStatus((text) => {
  $('status').textContent = text;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => ($('status').textContent = ''), 6000);
});

function renderTools() {
  $('folder').textContent = state.settings.downloadDir;
  $('folder').title = state.settings.downloadDir;
  $('cookies').checked = state.settings.useBrowserCookies;
  $('ffmpeg-status').textContent = state.ffmpeg ? 'Installed' : 'Missing — max 720p, no MP3';
  $('install-ffmpeg').hidden = !!state.ffmpeg || !state.isWin;
  $('ytdlp-status').textContent = state.ytdlp ? 'Ready' : 'Downloads on first use';
}

$('folder').onclick = async () => {
  state.settings.downloadDir = await window.api.chooseFolder();
  renderTools();
};
$('open-folder').onclick = () => window.api.openFolder();
$('cookies').onchange = (e) => {
  state.settings.useBrowserCookies = e.target.checked;
  window.api.setSetting('useBrowserCookies', e.target.checked);
};
$('install-ffmpeg').onclick = async (e) => {
  e.target.disabled = true;
  try {
    state.ffmpeg = await window.api.installFfmpeg();
  } catch (err) {
    $('status').textContent = 'FFmpeg install failed: ' + err.message;
  }
  e.target.disabled = false;
  renderTools();
};
$('update-ytdlp').onclick = async (e) => {
  e.target.disabled = true;
  try {
    state.ytdlp = await window.api.updateYtdlp();
  } catch (err) {
    $('status').textContent = 'Update failed: ' + err.message;
  }
  e.target.disabled = false;
  renderTools();
};

// ---------- boot ----------

(async () => {
  state = await window.api.getState();
  renderTools();
  view.src = state.settings.homepage;
})();
