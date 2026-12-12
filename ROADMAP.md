# Roadmap

## v0.1.1 (now)
- Auto-update: scheduled `git pull` (scripts/auto-update.ps1) + the extension reloads itself on a version bump.

## v0.1.0
- Worker hook: backup-stream swap with fallback to cutting ad segments.
- Ad-host network rules, cosmetic hiding, popup (on/off, player notice, counts).
- Unit + mocked end-to-end tests.
- Not yet seen against a real ad break: the automated browser got no ads on 4 channels.

## v0.2
- Resync the player after a cut-ads break if it stalls (pause/play through the player's own API).
- Optional "use my login for backup tokens" so sub-only streams can use the backup path.
- Popup: last break per tab (mode used, player type that worked).

## Later
- VOD and clip pre-rolls if they show up.
- Firefox port (MV3 main-world scripts work there too).
