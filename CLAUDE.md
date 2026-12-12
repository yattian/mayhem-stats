# Mayhem Stats

Local ARAM: Mayhem dashboard, shipped as a single Windows exe (Node SEA) that runs in the tray.

## After changing app code

Run `npm run install-app` when you've finished a change to anything that ends up in the exe (`*.js` in the root, `public/`, `build/icon.ico`). It builds, quits the running app, replaces `%LOCALAPPDATA%\Programs\MayhemStats\MayhemStats.exe`, and restarts it. The user's data in `%APPDATA%\MayhemStats` is not touched. Afterwards, confirm `curl http://127.0.0.1:5173/api/status` reports `"packaged":true` and the expected accounts.

Bump `version` in `package.json` for changes meant for friends. The new `dist/MayhemStats.zip` is what gets shared (Google Drive). Update `FRIENDS-README.txt` if user-facing behavior changes.

## Layout

- `main.js`: entry point for the exe and `npm run watch` (single-instance check, log file, server, tray, auto-import)
- `server.js`: HTTP API + dashboard files (read from SEA assets when packaged)
- `watch.js`: auto-import loop. `lcu.js`: League client API. `store.js`: data paths + settings
- `tray.js`: tray icon (PowerShell NotifyIcon, script embedded as a string)
- `startup.js`: start-on-login via the `HKCU\...\Run` value `MayhemStats`
- `scripts/build.mjs`: esbuild → CommonJS bundle → `node --build-sea` → rcedit icon → PE subsystem patched to GUI (no console)

## Gotchas

- The bundle is CommonJS, so no top-level `await` in code that ends up in the exe.
- `PACKAGED` (from `node:sea` `isSea()`) switches data to `%APPDATA%\MayhemStats`. From source, data is the repo's `data/`, which is now just an old backup, not the live data.
- `npm run build` wipes `dist/`, so never point anything at `dist/MayhemStats.exe`.
- For a test run alongside the installed app, use another port (`PORT=5190 node main.js --no-tray --startup`), and clean up any `%APPDATA%` / registry state the test creates.
