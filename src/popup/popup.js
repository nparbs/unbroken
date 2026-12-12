'use strict';

const DEFAULTS = { enabled: true, badge: true, breaks: 0, backup: 0, strip: 0 };
const $ = (id) => document.getElementById(id);

document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version;

async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  $('enabled').checked = s.enabled;
  $('badge').checked = s.badge;
  for (const k of ['breaks', 'backup', 'strip']) $(k).textContent = s[k].toLocaleString();
}

for (const k of ['enabled', 'badge']) {
  $(k).addEventListener('change', (e) => chrome.storage.local.set({ [k]: e.target.checked }));
}

$('reset').addEventListener('click', () => chrome.storage.local.set({ breaks: 0, backup: 0, strip: 0 }));

$('reload').addEventListener('click', async () => {
  const tabs = await chrome.tabs.query({ url: '*://*.twitch.tv/*' });
  for (const t of tabs) chrome.tabs.reload(t.id);
  window.close();
});

chrome.storage.onChanged.addListener(render);
render();
