'use strict';

const TOGGLES = { enabled: true, forceType: true, recover: true, badge: true };
const DEFAULTS = Object.assign({}, TOGGLES, { breaks: 0, backup: 0, strip: 0 });
const $ = (id) => document.getElementById(id);
const version = chrome.runtime.getManifest().version;

$('version').textContent = 'v' + version;

async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  for (const k of Object.keys(TOGGLES)) $(k).checked = s[k];
  for (const k of ['breaks', 'backup', 'strip']) $(k).textContent = s[k].toLocaleString();
}

for (const k of Object.keys(TOGGLES)) {
  $(k).addEventListener('change', (e) => chrome.storage.local.set({ [k]: e.target.checked }));
}

$('reset').addEventListener('click', () => chrome.storage.local.set({ breaks: 0, backup: 0, strip: 0, log: [] }));

$('copylog').addEventListener('click', async () => {
  const s = await chrome.storage.local.get(Object.assign({ log: [] }, TOGGLES));
  const flags = Object.keys(TOGGLES).map((k) => `${k}=${s[k]}`).join(' ');
  const text = [`Unbroken v${version} (${navigator.userAgent.match(/Chrome\/[\d.]+/) || ''}) ${flags}`]
    .concat(s.log.length ? s.log : ['(log is empty: no breaks or player fixes yet)'])
    .join('\n');
  await navigator.clipboard.writeText(text);
  $('copylog').textContent = 'Copied';
  setTimeout(() => { $('copylog').textContent = 'Copy log'; }, 1500);
});

$('reload').addEventListener('click', async () => {
  const tabs = await chrome.tabs.query({ url: '*://*.twitch.tv/*' });
  for (const t of tabs) chrome.tabs.reload(t.id);
  window.close();
});

// After a self-update: say so once, then clear the toolbar badge.
chrome.action.setBadgeText({ text: '' });
chrome.storage.local.get({ updatedFrom: null }).then(({ updatedFrom }) => {
  if (updatedFrom === null) return;
  $('updated').textContent = `Updated${updatedFrom ? ` from v${updatedFrom}` : ''} to v${version}. Reload Twitch tabs to use it.`;
  $('updated').hidden = false;
  chrome.storage.local.remove('updatedFrom');
});

chrome.storage.onChanged.addListener(render);
render();
