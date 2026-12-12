// Main-world content script, document_start, on every twitch.tv frame.
//
// Twitch stitches ads into the HLS stream on the server, so there is no ad
// request to block. The video player runs in a Web Worker and fetches the
// playlists from there. We wrap that worker: our code runs first inside it and
// replaces fetch. When a media playlist contains an ad break we either
//   1. fetch the same quality from a backup stream (a different playerType
//      token, which is often ad-free) and hand that to the player, or
//   2. cut the ad segments out (the picture holds until the break ends).
(() => {
  'use strict';

  const playlistLib = globalThis.__unbrokenPlaylistLib;
  try { delete globalThis.__unbrokenPlaylistLib; } catch (e) { /* ignore */ }
  const HOOKED = Symbol.for('unbroken.hooked');
  if (typeof playlistLib !== 'function' || window[HOOKED]) return;
  Object.defineProperty(window, HOOKED, { value: true });

  const settings = { enabled: true, badge: true };
  const headers = {};
  const workers = new Set();

  // ---------------------------------------------------------------- worker side
  // Stringified into the worker. Must not reference anything outside itself.
  function workerMain(PL, init) {
    const BACKUP_TYPES = ['embed', 'popout', 'autoplay', 'picture-by-picture'];
    const SKIP_MS = 15000; // a backup type that also had ads is skipped this long
    const realFetch = self.fetch.bind(self);
    const state = { enabled: init.enabled, headers: Object.assign({}, init.headers) };
    const channels = new Map(); // login -> { usherUrl, inAd, goodType, backups: Map(type -> {variants}|null), skip: Map(type -> until) }
    const media = new Map(); // media playlist url (no query) -> { login, variant }

    const tell = (type, extra) => self.postMessage(Object.assign({ __unbroken: true, type }, extra));

    self.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.__unbroken !== true) return;
      e.stopImmediatePropagation(); // keep our messages away from Twitch's handler
      if (d.type === 'headers') Object.assign(state.headers, d.headers);
      if (d.type === 'settings') state.enabled = !!d.enabled;
    });

    const noQuery = (url) => url.split('?')[0];

    function respond(res, text) {
      const h = new Headers(res.headers);
      h.delete('content-length');
      h.delete('content-encoding');
      return new Response(text, { status: res.status, statusText: res.statusText, headers: h });
    }

    async function onMaster(login, input, init, url) {
      const res = await realFetch(input, init);
      if (!res.ok) return res;
      const text = await res.text();
      const prev = channels.get(login);
      channels.set(login, {
        usherUrl: url,
        inAd: prev ? prev.inAd : false,
        goodType: prev ? prev.goodType : null,
        backups: new Map(),
        skip: new Map(),
      });
      for (const v of PL.parseMaster(text, url)) media.set(noQuery(v.url), { login, variant: v });
      return respond(res, text);
    }

    function gqlHeaders() {
      const h = { 'Client-ID': state.headers['Client-ID'] || PL.CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' };
      for (const k of ['X-Device-Id', 'Client-Integrity', 'Client-Version', 'Client-Session-Id']) {
        if (state.headers[k]) h[k] = state.headers[k];
      }
      return h;
    }

    async function loadBackup(login, info, type) {
      const r = await realFetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: gqlHeaders(),
        body: PL.accessTokenBody(login, type),
      });
      if (!r.ok) return null;
      const j = await r.json();
      const tok = j && j.data && j.data.streamPlaybackAccessToken;
      if (!tok || !tok.value || !tok.signature) return null;
      const masterUrl = PL.buildUsherUrl(info.usherUrl, tok);
      const m = await realFetch(masterUrl);
      if (!m.ok) return null;
      const variants = PL.parseMaster(await m.text(), masterUrl);
      return variants.length ? { variants } : null;
    }

    async function tryBackups(login, info, want) {
      const now = Date.now();
      const order = info.goodType ? [info.goodType].concat(BACKUP_TYPES.filter((t) => t !== info.goodType)) : BACKUP_TYPES;
      for (const type of order) {
        if ((info.skip.get(type) || 0) > now) continue;
        try {
          if (!info.backups.has(type)) info.backups.set(type, await loadBackup(login, info, type));
          const b = info.backups.get(type);
          if (!b) { info.skip.set(type, now + SKIP_MS * 4); continue; }
          const v = PL.pickVariant(b.variants, want);
          const r = v && (await realFetch(v.url));
          if (!r || !r.ok) { info.backups.delete(type); info.skip.set(type, now + SKIP_MS); continue; }
          const text = await r.text();
          if (PL.hasAds(text)) { info.skip.set(type, now + SKIP_MS); continue; }
          info.goodType = type;
          return { type, text };
        } catch (e) {
          info.backups.delete(type);
          info.skip.set(type, now + SKIP_MS);
        }
      }
      return null;
    }

    async function onMedia(input, init, url) {
      const res = await realFetch(input, init);
      if (!res.ok) return res;
      const text = await res.text();
      const entry = media.get(noQuery(url));
      const info = entry && channels.get(entry.login);

      if (!PL.hasAds(text)) {
        if (info && info.inAd) {
          info.inAd = false;
          info.backups.clear(); // tokens are fresh next break
          info.skip.clear();
          tell('adEnd', { login: entry.login });
        }
        return respond(res, text);
      }

      if (info && !info.inAd) {
        info.inAd = true;
        tell('adStart', { login: entry.login });
      }
      if (info) {
        const alt = await tryBackups(entry.login, info, entry.variant);
        if (alt) {
          tell('mode', { mode: 'backup', playerType: alt.type });
          return respond(res, alt.text);
        }
      }
      tell('mode', { mode: 'strip' });
      return respond(res, PL.stripAds(text).text);
    }

    self.fetch = function (input, init) {
      let url = '';
      try {
        url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
      } catch (e) { /* ignore */ }
      if (state.enabled && url) {
        const login = PL.masterChannel(url);
        if (login) return onMaster(login, input, init, url).catch(() => realFetch(input, init));
        if (PL.isMediaPlaylist(url)) return onMedia(input, init, url).catch(() => realFetch(input, init));
      }
      return realFetch(input, init);
    };
  }

  // ---------------------------------------------------------------- page side
  function workerSource(original) {
    const init = JSON.stringify({ enabled: settings.enabled, headers });
    return `(${workerMain.toString()})((${playlistLib.toString()})(), ${init});\n${original}`;
  }

  function readSync(url) {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    xhr.send();
    return xhr.status === 200 || xhr.status === 0 ? xhr.responseText : null;
  }

  function isTwitchOrigin(u) {
    try { return /(^|\.)twitch\.tv$/.test(new URL(u.origin).hostname); } catch (e) { return false; }
  }

  function post(worker, msg) {
    try { worker.postMessage(Object.assign({ __unbroken: true }, msg)); } catch (e) { workers.delete(worker); }
  }

  const NativeWorker = window.Worker;

  class Worker extends NativeWorker {
    constructor(scriptURL, options) {
      let wrapped = null;
      try {
        const u = new URL(String(scriptURL instanceof URL ? scriptURL.href : scriptURL), location.href);
        if (isTwitchOrigin(u) && !(options && options.type === 'module')) {
          // Twitch revokes its blob URL right after this call, so read it now.
          const original = u.protocol === 'blob:' ? readSync(u.href) : `importScripts(${JSON.stringify(u.href)});`;
          if (original != null) {
            wrapped = URL.createObjectURL(new Blob([workerSource(original)], { type: 'text/javascript' }));
          }
        }
      } catch (e) {
        wrapped = null;
      }
      super(wrapped || scriptURL, options);
      if (wrapped) {
        workers.add(this);
        this.addEventListener('message', onWorkerMessage); // added before Twitch sets onmessage
      }
    }
  }
  Object.defineProperty(Worker, 'toString', { value: () => 'function Worker() { [native code] }' });

  // Keep our wrapper in place if the page tries to put the original back.
  Object.defineProperty(window, 'Worker', {
    configurable: true,
    enumerable: false,
    get: () => Worker,
    set: () => {},
  });

  // ------------------------------------------------ GQL headers for the worker
  // The worker asks GQL for backup tokens; sending the same device and
  // integrity headers as the site makes those requests look normal.
  const KEEP = {
    'client-id': 'Client-ID',
    'client-integrity': 'Client-Integrity',
    'x-device-id': 'X-Device-Id',
    'device-id': 'X-Device-Id',
    'client-version': 'Client-Version',
    'client-session-id': 'Client-Session-Id',
  };

  function capture(h) {
    if (!h) return false;
    let changed = false;
    const take = (k, v) => {
      const name = KEEP[String(k).toLowerCase()];
      if (name && v && headers[name] !== v) { headers[name] = String(v); changed = true; }
    };
    if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach((v, k) => take(k, v));
    else if (Array.isArray(h)) h.forEach(([k, v]) => take(k, v));
    else Object.keys(h).forEach((k) => take(k, h[k]));
    return changed;
  }

  const deviceCookie = /(?:^|;\s*)unique_id=([^;]+)/.exec(document.cookie || '');
  if (deviceCookie) headers['X-Device-Id'] = decodeURIComponent(deviceCookie[1]);

  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('gql.twitch.tv')) {
        const a = capture(input instanceof Request ? input.headers : null);
        const b = capture(init && init.headers);
        if (a || b) workers.forEach((w) => post(w, { type: 'headers', headers }));
      }
    } catch (e) { /* never break the site's own requests */ }
    return nativeFetch.apply(this, arguments);
  };
  Object.defineProperty(window.fetch, 'toString', { value: () => 'function fetch() { [native code] }' });

  // ------------------------------------------------------------ player notice
  let badge = null;
  let breakMode = null;

  function showBadge(text) {
    if (!settings.badge) return hideBadge();
    const video = document.querySelector('video');
    const host = (video && video.closest('.video-player__container, .video-player')) || (video && video.parentElement);
    if (!host) return;
    if (!badge) {
      badge = document.createElement('div');
      badge.setAttribute('style', [
        'position:absolute', 'top:10px', 'left:10px', 'z-index:2147483000', 'pointer-events:none',
        'padding:4px 10px', 'border-radius:999px', 'background:rgba(10,12,16,.82)', 'color:#e8f7f0',
        'font:600 12px/1.4 system-ui,sans-serif', 'box-shadow:0 1px 4px rgba(0,0,0,.4)',
      ].join(';'));
    }
    if (badge.parentElement !== host) {
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      host.appendChild(badge);
    }
    badge.textContent = text;
  }

  function hideBadge() {
    if (badge) badge.remove();
  }

  function onWorkerMessage(e) {
    const d = e.data;
    if (!d || d.__unbroken !== true) return;
    e.stopImmediatePropagation();
    console.debug('[unbroken]', d.type, d.mode || d.login || '', d.playerType || '');
    if (d.type === 'adStart') {
      breakMode = null;
      showBadge('Ad break: blocking…');
    } else if (d.type === 'mode') {
      if (breakMode !== d.mode) {
        breakMode = d.mode;
        showBadge(d.mode === 'backup' ? 'Ad break: showing an ad-free stream' : 'Ad break: ads cut, back soon');
      }
    } else if (d.type === 'adEnd') {
      hideBadge();
      window.postMessage({ source: 'unbroken-main', type: 'adBreak', mode: breakMode || 'strip' }, location.origin);
      breakMode = null;
    }
  }

  // ------------------------------------------------- settings from bridge.js
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== 'unbroken-bridge' || d.type !== 'settings') return;
    settings.enabled = d.settings.enabled !== false;
    settings.badge = d.settings.badge !== false;
    if (!settings.badge) hideBadge();
    workers.forEach((w) => post(w, { type: 'settings', enabled: settings.enabled }));
  });
  window.postMessage({ source: 'unbroken-main', type: 'hello' }, location.origin);
})();
