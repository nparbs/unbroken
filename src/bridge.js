// Isolated-world content script. Passes settings from chrome.storage to
// inject.js (main world) and records the ad breaks it reports.
(() => {
  'use strict';

  const DEFAULTS = { enabled: true, badge: true };

  function sendSettings() {
    chrome.storage.local.get(DEFAULTS).then((settings) => {
      window.postMessage({ source: 'unbroken-bridge', type: 'settings', settings }, location.origin);
    });
  }

  async function countBreak(mode) {
    const s = await chrome.storage.local.get({ breaks: 0, backup: 0, strip: 0 });
    s.breaks += 1;
    if (mode === 'backup') s.backup += 1;
    else s.strip += 1;
    await chrome.storage.local.set(s);
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== 'unbroken-main') return;
    if (d.type === 'hello') sendSettings();
    if (d.type === 'adBreak') countBreak(d.mode);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('enabled' in changes || 'badge' in changes)) sendSettings();
  });

  sendSettings();
})();
