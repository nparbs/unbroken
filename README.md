# Unbroken

Chrome extension that keeps Twitch streams playing through ad breaks.

## Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. **Load unpacked** → pick this folder (`Projects/unbroken`).
3. Reload any open Twitch tabs.

## Updates

Install it from a git clone and run this once:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\auto-update.ps1 -Now
```

That adds a Windows scheduled task, **Unbroken auto-update**, which runs `git pull` in the folder at
logon and once a day. The extension checks its `manifest.json` every 15 minutes. When the version
changes, it reloads itself and shows **new** on its toolbar icon. Reload your Twitch tabs to use
the new version. The pull log is in `%LOCALAPPDATA%\Unbroken\update.log`. Run the script with
`-Remove` to stop updates.

Without the task: `git pull`, then press the reload arrow on the extension's card in
`chrome://extensions`.

## How it works

Twitch stitches ads into the video stream on its servers, so there's no ad request to block the
usual way. Unbroken works in three layers, cheapest first:

1. **Ask for the clean stream type.** The page asks Twitch for a playback token with
   `playerType: "site"`, which is the type that carries ads. Unbroken changes that one request to
   `"popout"`, which usually comes back ad-free, so most of the time there's no ad break at all.
2. **Swap or cut during a break.** The player runs in a Web Worker and downloads HLS playlists from
   there. Unbroken wraps that worker (`src/inject.js`, main world, `document_start`). If a playlist
   still contains an ad break, it fetches the same quality from a backup token (`embed`, `popout`,
   `autoplay`, `picture-by-picture`). If every backup has ads too, it cuts the ad segments out. The
   picture holds until the break ends.
3. **Recover.** Feeding the player a different stream mid-break can leave it stuck. After a
   break Unbroken resets Twitch's player (new player instance, fresh token). A watchdog does a
   pause/play when a live stream sits on one frame for over 2 seconds.

Also:

- `rules.json` blocks ad and tracking hosts (Amazon ads, DoubleClick, IMA) on twitch.tv.
- `src/hide.css` hides ad labels and display-ad slots around the player.
- The popup has a switch for each layer, an optional notice on the player during a break, and counts.
- **Copy log** in the popup copies the last 200 lines of what it did: token swaps, each backup
  attempt and why it failed, cuts, player resets. Paste that into a bug report.

## Limits

- Twitch changes this often. When ads get through, the fix is usually a new marker in
  `hasAds()`, a different stream type in `FORCE_TO`, or a different backup list (`BACKUPS`) in
  `src/inject.js`. The copied log shows which one.
- Resetting the player after a break shows black for a second or two.
- The player reset uses Twitch's internal React names (`setSrc`, `mediaPlayerInstance`). If Twitch
  renames them, the log says "player not found for reload" and it falls back to pause/play.

## Develop

- `npm test`: playlist unit tests, plus an end-to-end test that runs `inject.js` in a fake page
  and the wrapped worker against a mocked Twitch.
- `npm run check`: syntax-checks every script, then runs the tests.
- `python scripts/icons.py` redraws the icons.
