// Entry point for MayhemStats.exe and `npm run watch`: dashboard + auto-import + tray icon.
//   --startup   launched at Windows login: stay in the tray, don't open the browser
//   --no-tray   no tray icon (keeps running until the window is closed)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PACKAGED, LOCAL, APP_DIR, loadSettings } from './store.js';
import { startServer } from './server.js';
import { startWatcher } from './watch.js';
import { startTray } from './tray.js';
import { repairStartup } from './startup.js';

const args = process.argv.slice(2);
const atLogin = args.includes('--startup');
const isRestart = args.includes('--restart');
const PORT = Number(process.env.PORT) || 5173;

// The exe has no console window, so logs go to a file (cleared when it gets big).
if (PACKAGED || LOCAL) {
  const logFile = path.join(APP_DIR, 'log.txt');
  try { if (fs.statSync(logFile).size > 1_000_000) fs.rmSync(logFile); } catch {}
  const write = (...a) => { try { fs.appendFileSync(logFile, a.map(String).join(' ') + '\n'); } catch {} };
  console.log = write;
  console.error = write;
}
const time = () => new Date().toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
const log = (msg) => console.log(`  [${time()}] ${msg}`);

const openBrowser = (url) =>
  spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();

// Already running? Just bring up the dashboard instead of starting a second copy.
async function existingInstance() {
  for (let port = PORT; port < PORT + 10; port++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(800) });
      if ((await r.json()).app === 'mayhem-stats') return `http://localhost:${port}`;
    } catch {}
  }
  return null;
}

async function main() {
  if (isRestart) await new Promise((r) => setTimeout(r, 1200));
  const running = await existingInstance();
  if (running) {
    if (!atLogin && !isRestart) openBrowser(running);
    process.exit(0);
  }

  let tray = null;
  const quit = () => {
    log('Quitting.');
    tray?.kill();
    process.exit(0);
  };

  const port = await startServer({ onQuit: quit });
  const url = `http://localhost:${port}`;
  log(`Mayhem Stats ${PACKAGED ? '' : '(from source) '}started at ${url}`);
  if (!PACKAGED) console.log(`\n  Dashboard → ${url}\n  Close this window, or right-click the tray icon → Quit, to stop.\n`);

  await repairStartup();
  const firstRun = !loadSettings().askedStartup;
  if (!args.includes('--no-tray')) tray = startTray({ url, hello: firstRun && !atLogin && !isRestart, onQuit: quit, log });
  if (!atLogin && !isRestart) openBrowser(url);

  await startWatcher();
}

main().catch((e) => {
  log(`Fatal: ${e.stack || e.message}`);
  process.exit(1);
});
