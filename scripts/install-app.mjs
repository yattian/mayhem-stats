// `npm run install-app` — build, then replace your installed copy and restart it.
// Installed copy: %LOCALAPPDATA%\Programs\MayhemStats\MayhemStats.exe (data stays in %APPDATA%\MayhemStats).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const target = path.join(process.env.LOCALAPPDATA, 'Programs', 'MayhemStats', 'MayhemStats.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

execFileSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });

// Ask the running copy to quit (it may be on 5173 or a later port).
for (let port = 5173; port < 5183; port++) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(500) });
    if ((await r.json()).app !== 'mayhem-stats') continue;
    await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    console.log(`• Stopped the running copy (port ${port})`);
  } catch {}
}

// The old exe stays locked for a moment after it exits, so retry the copy.
fs.mkdirSync(path.dirname(target), { recursive: true });
for (let attempt = 1; ; attempt++) {
  try {
    fs.copyFileSync(path.join(root, 'dist', 'MayhemStats.exe'), target);
    break;
  } catch (e) {
    if (attempt === 20) throw new Error(`Could not replace ${target} (${e.code}). Is it still running? Quit it from the tray and try again.`);
    await sleep(500);
  }
}
fs.rmSync(path.join(root, 'dist', 'MayhemStats.exe'));
console.log(`• Installed ${target}`);

spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
console.log('• Started. The dashboard will open in your browser.');
