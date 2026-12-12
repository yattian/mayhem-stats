# Mayhem Stats

Local dashboard for your ARAM: Mayhem games.

Riot's public API doesn't include Mayhem, so games are imported from the League client running on your PC.

## Usage

1. Open League and log in.
2. Import your recent games, either way:
   - `npm run import` (works whether or not the dashboard is running)
   - or the **Import from League client** button in the dashboard
3. View the dashboard: `npm start`, then open http://localhost:5173

**The client only keeps your last 20 games, so import at least once every 20 Mayhem games.** Each import adds new games to `data/` and skips ones already saved, so running it too often is harmless. If the command says all 20 games were new, some older ones may have been missed.

## Auto-import (recommended)

Double-click `watch.cmd` (or run `npm run watch`). It serves the dashboard, puts an icon in the system tray, and imports your games when League opens and shortly after each game ends. Right-click the tray icon for Import now / Start when I log in / Quit. The same options are under the gear icon in the dashboard.

## Sharing with friends (MayhemStats.exe)

### Local use with Smart App Control

If Windows blocks the unsigned `MayhemStats.exe`, run `npm run local` from this folder, or double-click `local.cmd`. This runs the source using your installed Node.js and keeps using the installed app's data and settings in `%APPDATA%\MayhemStats`. An existing start-at-login entry is updated to use Node and this folder. Keep Node and this folder installed. Smart App Control can remain enabled.

`npm run watch` and `npm start` still use the separate repository data folder. Use `npm run local` for your current installed-app history. Logs are in `%APPDATA%\MayhemStats\log.txt`.

### Building the standalone executable

`npm run build` (needs Node 25.5+ for `--build-sea`) produces:

- `dist/MayhemStats.exe`: a single file with Node built in, so friends don't need anything installed. There's no console window; it runs in the tray.
- `dist/MayhemStats.zip`: the exe plus `READ ME.txt` (from `FRIENDS-README.txt`). Share this one.

The exe keeps data, settings and `log.txt` in `%APPDATA%\MayhemStats`, not next to the exe, so updating means replacing the exe. Launching it again while it's running just opens the dashboard. "Start when I log in" is a per-user `HKCU\...\Run` entry that runs it with `--startup` (tray only, no browser).

The exe isn't code-signed. SmartScreen may offer "More info" then "Run anyway", but Smart App Control has no per-app exception and may block it entirely. For local use, use `npm run local` as described above.

**Updating your own copy:** `npm run install-app` builds, quits the running app, replaces `%LOCALAPPDATA%\Programs\MayhemStats\MayhemStats.exe` and restarts it. Your data isn't touched.

To regenerate the icon: `node scripts/make-icon.mjs`.

## Notes

- Back up the `data/` folder. It's the only copy of your history, because the client forgets older games.
- `QUEUE_IDS` in `.env` (in `%APPDATA%\MayhemStats` for the exe) controls which modes get imported (2400 = Mayhem, 450 = regular ARAM).
- `server.js` also still has the Riot API sync code (needs `RIOT_API_KEY`). It's unused because the API has no Mayhem games.
