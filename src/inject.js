// Main-world content script, document_start, on every twitch.tv frame.
//
// Twitch stitches ads into the HLS stream on the server, so there is no ad
// request to block. Three layers, cheapest first:
//   1. Ask for a clean stream type. The page's own access token request asks
//      for playerType "site", which carries ads; we change it to "popout",
//      which usually doesn't. Most of the time there is then no break at all.
//   2. The video player runs in a Web Worker and fetches playlists from there.
//      We wrap that worker and replace its fetch. If a media playlist still has
//      an ad break we fetch the same quality from a backup stream (another
//      playerType token) or, failing that, cut the ad segments out.
//   3. Recovery: switching playlists mid-stream can leave the player stuck, so
//      after a break we reload the player, and a watchdog nudges stalls.
(() => {
  'use strict';

  const playlistLib = globalThis.__unbrokenPlaylistLib;
  try { delete globalThis.__unbrokenPlaylistLib; } catch (e) { /* ignore */ }
  const HOOKED = Symbol.for('unbroken.hooked');
  if (typeof playlistLib !== 'function' || window[HOOKED]) return;
  Object.defineProperty(window, HOOKED, { value: true });

  const PL = playlistLib();
  const FORCE_FROM = 'site';
  const FORCE_TO = 'popout';
  const settings = { enabled: true, badge: true, forceType: true, recover: true };
  const headers = {};
  const workers = new Set();

  function log(msg) {
    console.debug('[unbroken]', msg);
    window.postMessage({ source: 'unbroken-main', type: 'log', msg: String(msg).slice(0, 300) }, location.origin);
  }

  // ---------------------------------------------------------------- worker side
  // Stringified into the worker. Must not reference anything outside itself.
  function workerMain(PL, init) {
    const BACKUPS = [
      { type: 'embed', platform: 'web' },
      { type: 'popout', platform: 'web' },
      { type: 'autoplay', platform: 'android' },
      { type: 'picture-by-picture', platform: 'web' },
    ];
    const SKIP_MS = 15000; // a backup type that also had ads is skipped this long
    const realFetch = self.fetch.bind(self);
    const state = { enabled: init.enabled, headers: Object.assign({}, init.headers) };
    const channels = new Map(); // login -> { usherUrl, inAd, goodType, backups: Map(type -> {variants}|null), skip: Map(type -> until) }
    const media = new Map(); // media playlist url (no query) -> { login, variant }

    const tell = (type, extra) => self.postMessage(Object.assign({ __unbroken: true, type }, extra));
    const log = (msg) => tell('log', { msg });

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
      const clean = PL.cleanUsherUrl(url);
      const res = await realFetch(typeof input === 'string' ? clean : input, init);
      if (!res.ok) return res;
      const text = await res.text();
      const prev = channels.get(login);
      channels.set(login, {
        usherUrl: clean,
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

    async function loadBackup(login, info, b) {
      const r = await realFetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: gqlHeaders(),
        body: PL.accessTokenBody(login, b.type, b.platform),
      });
      if (!r.ok) { log(`backup ${b.type}: token HTTP ${r.status}`); return null; }
      const j = await r.json();
      const tok = j && j.data && j.data.streamPlaybackAccessToken;
      if (!tok || !tok.value || !tok.signature) {
        log(`backup ${b.type}: no token ${JSON.stringify((j && j.errors) || '').slice(0, 120)}`);
        return null;
      }
      const masterUrl = PL.buildUsherUrl(info.usherUrl, tok);
      const m = await realFetch(masterUrl);
      if (!m.ok) { log(`backup ${b.type}: usher HTTP ${m.status}`); return null; }
      const variants = PL.parseMaster(await m.text(), masterUrl);
      if (!variants.length) log(`backup ${b.type}: empty master`);
      return variants.length ? { variants } : null;
    }

    async function tryBackups(login, info, want) {
      const now = Date.now();
      const order = info.goodType
        ? BACKUPS.filter((b) => b.type === info.goodType).concat(BACKUPS.filter((b) => b.type !== info.goodType))
        : BACKUPS;
      for (const b of order) {
        if ((info.skip.get(b.type) || 0) > now) continue;
        try {
          if (!info.backups.has(b.type)) info.backups.set(b.type, await loadBackup(login, info, b));
          const bk = info.backups.get(b.type);
          if (!bk) { info.skip.set(b.type, now + SKIP_MS * 4); continue; }
          const v = PL.pickVariant(bk.variants, want);
          const r = v && (await realFetch(v.url));
          if (!r || !r.ok) {
            log(`backup ${b.type}: playlist HTTP ${r ? r.status : 'none'}`);
            info.backups.delete(b.type);
            info.skip.set(b.type, now + SKIP_MS);
            continue;
          }
          const text = await r.text();
          if (PL.hasAds(text)) {
            log(`backup ${b.type}: has ads too`);
            info.skip.set(b.type, now + SKIP_MS);
            continue;
          }
          if (info.goodType !== b.type) log(`backup ${b.type}: clean, using ${v.resolution || 'audio'}`);
          info.goodType = b.type;
          return { type: b.type, text };
        } catch (e) {
          log(`backup ${b.type}: ${e && e.message}`);
          info.backups.delete(b.type);
          info.skip.set(b.type, now + SKIP_MS);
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
        tell('adStart', { login: entry.login, midroll: /midroll/i.test(text) });
      }
      if (!info) log('ad playlist from an unknown stream, cutting');
      if (info) {
        const alt = await tryBackups(entry.login, info, entry.variant);
        if (alt) {
          tell('mode', { mode: 'backup', playerType: alt.type });
          return respond(res, alt.text);
        }
      }
      const cut = PL.stripAds(text);
      tell('mode', { mode: 'strip', removed: cut.removed });
      return respond(res, cut.text);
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

  // ------------------------------------- GQL: headers for the worker, clean type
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
        if (settings.enabled && settings.forceType && init && typeof init.body === 'string') {
          const body = PL.forcePlayerType(init.body, FORCE_FROM, FORCE_TO);
          if (body) {
            init = Object.assign({}, init, { body });
            log(`asked for the "${FORCE_TO}" stream instead of "${FORCE_FROM}"`);
          }
        }
      }
    } catch (e) { /* never break the site's own requests */ }
    return nativeFetch.call(this, input, init);
  };
  Object.defineProperty(window.fetch, 'toString', { value: () => 'function fetch() { [native code] }' });

  // ---------------------------------------------------------- player control
  function reactRoot() {
    const el = document.querySelector('#root');
    if (!el) return null;
    const c = el._reactRootContainer;
    if (c && c._internalRoot && c._internalRoot.current) return c._internalRoot.current;
    const key = Object.keys(el).find((k) => k.startsWith('__reactContainer'));
    return key ? el[key] : null;
  }

  function findStateNode(root, test) {
    const stack = [root];
    for (let n = 0; stack.length && n < 200000; n++) {
      const f = stack.pop();
      if (!f) continue;
      const s = f.stateNode;
      try { if (s && typeof s === 'object' && test(s)) return s; } catch (e) { /* ignore */ }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return null;
  }

  // Twitch's player instance and the component that owns its source.
  function twitchPlayer() {
    const root = reactRoot();
    if (!root) return {};
    const holder = findStateNode(root, (s) => s.setPlayerActive && s.props && s.props.mediaPlayerInstance);
    let player = holder && holder.props.mediaPlayerInstance;
    if (player && player.playerInstance) player = player.playerInstance;
    const owner = findStateNode(root, (s) => s.setSrc && s.setInitialPlaybackSettings);
    return { player, owner };
  }

  function pausePlay(reason) {
    try {
      const { player } = twitchPlayer();
      if (player && typeof player.pause === 'function' && typeof player.play === 'function') {
        player.pause();
        player.play();
      } else {
        const v = document.querySelector('video');
        if (!v) return;
        v.pause();
        v.play().catch(() => {});
      }
      log(`pause/play (${reason})`);
    } catch (e) {
      log(`pause/play failed: ${e.message}`);
    }
  }

  // Fresh player instance + fresh token: drops whatever playlist mix-up the
  // break left behind. The new token request goes through the clean-type swap.
  function reloadPlayer(reason) {
    try {
      const { player, owner } = twitchPlayer();
      if (player && typeof player.isPaused === 'function' && player.isPaused()) return; // user paused
      if (owner) {
        owner.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
        log(`player reloaded (${reason})`);
        return;
      }
      log('player not found for reload');
    } catch (e) {
      log(`reload failed: ${e.message}`);
    }
    pausePlay(reason);
  }

  // Stall watchdog: live video playing but stuck on one frame.
  const watch = { last: -1, same: 0, lastFix: 0 };
  setInterval(() => {
    if (!settings.enabled || !settings.recover) return;
    const v = document.querySelector('video');
    const live = !/^\/videos\/|\/clip\//.test(location.pathname);
    if (!v || !live || v.paused || v.ended || v.currentTime === 0 || (inBreak && breakMode === 'strip')) {
      watch.same = 0;
      watch.last = -1;
      return;
    }
    if (v.currentTime === watch.last) watch.same++;
    else watch.same = 0;
    watch.last = v.currentTime;
    if (watch.same >= 4 && Date.now() - watch.lastFix > 8000) {
      watch.same = 0;
      watch.lastFix = Date.now();
      pausePlay('stalled');
    }
  }, 600);

  // ------------------------------------------------------------ player notice
  let badge = null;
  let inBreak = false;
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
    if (d.type === 'log') {
      log(d.msg);
    } else if (d.type === 'adStart') {
      inBreak = true;
      breakMode = null;
      log(`ad break started (${d.midroll ? 'midroll' : 'preroll'}) on ${d.login}`);
      showBadge('Ad break: blocking…');
    } else if (d.type === 'mode') {
      if (breakMode !== d.mode) {
        breakMode = d.mode;
        log(d.mode === 'backup' ? `showing backup stream (${d.playerType})` : `no clean backup, cut ${d.removed} ad segments`);
        showBadge(d.mode === 'backup' ? 'Ad break: showing an ad-free stream' : 'Ad break: ads cut, back soon');
      }
    } else if (d.type === 'adEnd') {
      const mode = breakMode || 'strip';
      inBreak = false;
      breakMode = null;
      hideBadge();
      log(`ad break ended (${mode})`);
      window.postMessage({ source: 'unbroken-main', type: 'adBreak', mode }, location.origin);
      if (settings.recover) setTimeout(() => reloadPlayer('after ad break'), 400);
    }
  }

  // ------------------------------------------------- settings from bridge.js
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== 'unbroken-bridge' || d.type !== 'settings') return;
    settings.enabled = d.settings.enabled !== false;
    settings.badge = d.settings.badge !== false;
    settings.forceType = d.settings.forceType !== false;
    settings.recover = d.settings.recover !== false;
    if (!settings.badge) hideBadge();
    workers.forEach((w) => post(w, { type: 'settings', enabled: settings.enabled }));
  });
  window.postMessage({ source: 'unbroken-main', type: 'hello' }, location.origin);
})();
