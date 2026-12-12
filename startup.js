// "Start when I log in" = a value under HKCU\...\Run (per-user, no admin needed).
// The tray icon (tray.js) reads and writes the same value, so both always agree.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { PACKAGED, LOCAL, ROOT } from './store.js';

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_NAME = 'MayhemStats';

const CONHOST = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe');
const NO_TRAY = process.argv.includes('--no-tray');

// --startup tells main.js it was launched at login, so it stays in the tray instead of opening the browser.
// Running from source via conhost.exe --headless keeps it windowless while using only signed Windows/Node binaries.
const NODE_COMMAND = `"${process.execPath}" "${path.join(ROOT, 'main.js')}"${LOCAL ? ' --local' : ''}${NO_TRAY ? ' --no-tray' : ''} --startup`;
export const RUN_COMMAND = PACKAGED
  ? `"${process.execPath}" --startup`
  : (NO_TRAY ? NODE_COMMAND : `"${CONHOST}" --headless ${NODE_COMMAND}`);

const reg = (args) => new Promise((resolve) => {
  execFile('reg', args, { windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
});

// Returns the registered command, or null if start-on-login is off.
async function current() {
  const out = await reg(['query', RUN_KEY, '/v', RUN_NAME]);
  return out?.match(/REG_SZ\s+(.*)/)?.[1].trim() ?? null;
}

export async function getStartup() {
  return (await current()) !== null;
}

export async function setStartup(on) {
  if (on) await reg(['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', RUN_COMMAND, '/f']);
  else await reg(['delete', RUN_KEY, '/v', RUN_NAME, '/f']);
  return getStartup();
}

// If the exe was moved since start-on-login was turned on, point the entry at the new location.
export async function repairStartup() {
  const cmd = await current();
  if (cmd !== null && cmd !== RUN_COMMAND) await setStartup(true);
}
