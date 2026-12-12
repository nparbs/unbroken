# Unbroken

Chrome MV3 extension that keeps Twitch streams playing through ad breaks. Public repo (nparbs/unbroken), personal use,
loaded unpacked, never published to the Chrome Web Store. Read README.md (how it works) and
ROADMAP.md first.

- No build step: the repo folder is the extension.
- `src/playlist.js`: pure playlist helpers. It sets `globalThis.__unbrokenPlaylistLib`, which inject.js
  stringifies into the worker and then deletes. Keep it free of DOM and network calls.
- `src/inject.js`: main world. Wraps `window.Worker` for twitch.tv-origin workers. `workerMain` is
  stringified into the worker, so it must not reference anything outside its own body (pass data in
  through `init` or messages tagged `__unbroken: true`).
- `src/background.js`: self-update only. Every 15 min it compares manifest.json on disk with the running
  version and calls `chrome.runtime.reload()`. `scripts/auto-update.ps1` schedules the `git pull`.
- **Bump the version** in manifest.json and package.json for every change pushed to main that should reach
  the installed copy. Without a bump the installed extension never reloads.
- `src/bridge.js`: isolated world, chrome.storage ⇄ page via `window.postMessage`.
- `npm run check` before every commit. Add a fixture playlist to `test/` when Twitch changes a marker.
- The tests never touch the live network. A live check is possible with Playwright + Chrome for Testing
  (Chrome stable ignores `--load-extension`, and Playwright's Chromium can't play H.264).
- Never hide the player or its controls in `hide.css`. Never block `gql.twitch.tv` or `*.ttvnw.net`.
