// One JSON file per account in the data folder, shared by the server and the import command.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSea } from 'node:sea';

// PACKAGED = running as MayhemStats.exe (Node single executable).
export const PACKAGED = isSea();
export const ROOT = PACKAGED ? path.dirname(process.execPath) : path.dirname(fileURLToPath(import.meta.url));
// The exe keeps everything in %APPDATA%\MayhemStats so it can live anywhere and be replaced to update.
// --local runs through installed Node while sharing the installed app's saved data.
export const LOCAL = !PACKAGED && process.argv.includes('--local');
export const APP_DIR = PACKAGED || LOCAL ? path.join(process.env.APPDATA || ROOT, 'MayhemStats') : ROOT;
export const DATA = path.join(APP_DIR, 'data');
fs.mkdirSync(DATA, { recursive: true });

const storePath = (puuid) => path.join(DATA, `${puuid}.json`);

export function loadStore(puuid) {
  try { return JSON.parse(fs.readFileSync(storePath(puuid), 'utf8')); } catch { return null; }
}

export function saveStore(store) {
  const tmp = storePath(store.account.puuid) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, storePath(store.account.puuid));
}

export function listAccounts() {
  return fs.readdirSync(DATA)
    .filter((f) => f.endsWith('.json') && f !== 'static.json')
    .map((f) => {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
        return { ...s.account, games: Object.keys(s.matches).length, syncedAt: s.syncedAt };
      } catch { return null; }
    })
    .filter(Boolean);
}

// Queue ids to import, from QUEUE_IDS in .env (2400 = ARAM: Mayhem).
export function loadQueues() {
  const envFile = path.join(APP_DIR, '.env');
  const env = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
  return (env.match(/^\s*QUEUE_IDS\s*=\s*(.+)$/m)?.[1] || '2400').split(',').map((s) => s.trim());
}

// App preferences (settings.json next to the data folder).
const SETTINGS_FILE = path.join(APP_DIR, 'settings.json');

export function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; }
}

export function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2));
  return s;
}
