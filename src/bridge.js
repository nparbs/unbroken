// Isolated-world content script. Passes settings from chrome.storage to
// inject.js (main world), records the ad breaks it reports and keeps a short
// debug log the popup can copy.
(() => {
  'use strict';

  const DEFAULTS = { enabled: true, badge: true, forceType: true, recover: true };
  const SETTING_KEYS = Object.keys(DEFAULTS);
  const LOG_MAX = 200;

  function sendSettings() {
    chrome.storage.local.get(DEFAULTS).then((settings) => {
      window.postMessage({ source: 'unbroken-bridge', type: 'settings', settings }, location.origin);
    });
  }

  // Serialise storage writes so log lines and counts don't overwrite each other.
  let queue = Promise.resolve();
  const serial = (fn) => { queue = queue.then(fn).catch(() => {}); };

  function countBreak(mode) {
    serial(async () => {
      const s = await chrome.storage.local.get({ breaks: 0, backup: 0, strip: 0 });
      s.breaks += 1;
      if (mode === 'backup') s.backup += 1;
      else s.strip += 1;
      await chrome.storage.local.set(s);
    });
  }

  function addLog(msg) {
    const line = `${new Date().toISOString().slice(5, 19).replace('T', ' ')} ${location.pathname.split('/')[1] || '/'}: ${msg}`;
    serial(async () => {
      const { log } = await chrome.storage.local.get({ log: [] });
      log.push(line);
      await chrome.storage.local.set({ log: log.slice(-LOG_MAX) });
    });
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== 'unbroken-main') return;
    if (d.type === 'hello') sendSettings();
    if (d.type === 'adBreak') countBreak(d.mode);
    if (d.type === 'log' && typeof d.msg === 'string') addLog(d.msg);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SETTING_KEYS.some((k) => k in changes)) sendSettings();
  });

  sendSettings();
})();
