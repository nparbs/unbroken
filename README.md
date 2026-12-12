# Unbroken

Private Chrome extension that keeps Twitch streams playing through ad breaks.

## Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. **Load unpacked** → pick this folder (`Projects/unbroken`).
3. Reload any open Twitch tabs.

After pulling changes, press the reload arrow on the extension's card and reload Twitch.

## How it works

Twitch stitches ads into the video stream on its servers, so there's no ad request to block the
usual way. The player runs in a Web Worker and downloads HLS playlists from there. Unbroken wraps
that worker (`src/inject.js`, main world, `document_start`) and filters its playlist requests:

1. **Backup stream.** When a media playlist has an ad break, it asks for a fresh access token with a
   different `playerType` (`embed`, `popout`, `autoplay`, `picture-by-picture`). Those are often
   served without ads. It hands the player the same quality from that copy until the break ends.
2. **Cut the ads.** If every backup also has ads, it removes the ad segments from the playlist. The
   picture holds on the last frame until the stream comes back.

Also:

- `rules.json` blocks ad and tracking hosts (Amazon ads, DoubleClick, IMA) on twitch.tv.
- `src/hide.css` hides ad labels and display-ad slots around the player.
- The popup has an on/off switch, an optional notice on the player during a break, and counts.
- DevTools console shows `[unbroken] adStart / mode / adEnd` lines when it handles a break.

## Limits

- Twitch changes this often. When ads get through, the fix is usually a new marker in
  `hasAds()` or a different backup `playerType` list in `src/inject.js`.
- During a break the backup copy can be a lower quality, and when it switches back the player may
  skip a second or two.
- If cutting ads leaves the player stalled, pause and play once.

## Develop

- `npm test`: playlist unit tests, plus an end-to-end test that runs `inject.js` in a fake page
  and the wrapped worker against a mocked Twitch.
- `npm run check`: syntax-checks every script, then runs the tests.
- `python scripts/icons.py` redraws the icons.
