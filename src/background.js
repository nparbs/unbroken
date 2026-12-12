// Self-update for the unpacked install.
//
// scripts/auto-update.ps1 schedules a `git pull` of this folder. Chrome
// serves an unpacked extension's files straight from disk, so reading our own
// manifest.json shows the pulled version; when it differs from the running
// one we reload. Twitch tabs pick up the new code on their next page load.
'use strict';

const ALARM = 'unbroken-update-check';

async function diskVersion() {
  const res = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
  return (await res.json()).version;
}

async function checkForUpdate() {
  try {
    const onDisk = await diskVersion();
    if (onDisk && onDisk !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch (e) {
    // Mid-pull the manifest can be briefly unreadable; the next check retries.
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  chrome.alarms.create(ALARM, { periodInMinutes: 15 });
  if (details.reason === 'update') {
    chrome.storage.local.set({ updatedFrom: details.previousVersion || '' });
    chrome.action.setBadgeBackgroundColor({ color: '#2fd08f' });
    chrome.action.setBadgeText({ text: 'new' });
  }
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 15 });
  checkForUpdate();
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) checkForUpdate();
});

self.checkForUpdate = checkForUpdate; // for tests
