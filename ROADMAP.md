# Roadmap

## v0.2.0 (now)
- Fix for freezes during breaks (user report 2026-12-12; a probe showed "site" tokens had ads on 2 of 4 channels, every backup type was clean):
  - The page's own token request asks for "popout" instead of "site", so most breaks never happen.
  - Player reset after a break (React `setSrc`), plus a stall watchdog (pause/play).
  - Cutting ads from the front of a playlist keeps the media sequence right.
  - `parent_domains` is dropped from usher URLs. `autoplay` backup uses platform "android".
  - Popup: toggles per layer, **Copy log** (last 200 actions).

## v0.1.1
- Auto-update: scheduled `git pull` (scripts/auto-update.ps1) + the extension reloads itself on a version bump.

## v0.1.0
- Worker hook: backup-stream swap with fallback to cutting ad segments.
- Ad-host network rules, cosmetic hiding, popup (on/off, player notice, counts).
- Unit + mocked end-to-end tests.
- Not yet seen against a real ad break: the automated browser got no ads on 4 channels.

## v0.3
- Optional "use my login for backup tokens" so sub-only streams can use the backup path.
- Popup: last break per tab (mode used, player type that worked).

## Later
- VOD and clip pre-rolls if they show up.
- Firefox port (MV3 main-world scripts work there too).
