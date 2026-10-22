// YouTube URL helpers shared by the main process (require) and the renderer (<script>).
(function (root) {
  function parse(url) {
    try {
      return new URL(String(url).trim());
    } catch {
      return null;
    }
  }

  const bareHost = (u) => u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const isYoutubeHost = (h) => h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtu.be';
  const ID = /^[\w-]{6,}$/;

  // Describe a YouTube URL, or return null if it isn't something we can download.
  // { kind: 'video' | 'playlist', id, list, videoUrl, playlistUrl }
  function videoInfo(url) {
    const u = parse(url);
    if (!u || !/^https?:$/.test(u.protocol)) return null;
    const host = bareHost(u);
    if (!isYoutubeHost(host)) return null;

    const list = u.searchParams.get('list') || null;
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([^/?#]+)/);
      if (m) id = m[2];
    }

    const playlistUrl = list ? `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}` : null;
    if (id && ID.test(id)) {
      return { kind: 'video', id, list, videoUrl: `https://www.youtube.com/watch?v=${id}`, playlistUrl };
    }
    if (u.pathname === '/playlist' && list) return { kind: 'playlist', id: null, list, videoUrl: null, playlistUrl };
    return null;
  }

  // Sites the built-in browser may show. Everything else (ads, outbound links) opens in
  // the user's normal browser so the app stays a YouTube app.
  function isAllowedInBrowser(url) {
    const u = parse(url);
    if (!u) return false;
    if (u.href === 'about:blank') return true;
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      isYoutubeHost(bareHost(u)) ||
      /(^|\.)youtube-nocookie\.com$/.test(h) ||
      /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h) || // accounts.google.com, consent.google.co.uk…
      /(^|\.)gstatic\.com$/.test(h)
    );
  }

  const api = { videoInfo, isAllowedInBrowser };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TG = api;
})(this);
