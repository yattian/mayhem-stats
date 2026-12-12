// Local ARAM Mayhem stats server. No dependencies — Node 18+ (uses global fetch).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getAsset } from 'node:sea';
import { PACKAGED, LOCAL, ROOT, APP_DIR, DATA, loadStore, saveStore, listAccounts, loadSettings, saveSettings } from './store.js';
import { importFromClient } from './lcu.js';
import { getStartup, setStartup } from './startup.js';
import { checkForUpdate, applyUpdate, canSelfUpdate, readLocalVersion } from './updater.js';

const PUBLIC = path.join(ROOT, 'public');
const ENV_FILE = path.join(APP_DIR, '.env');
const PORT = Number(process.env.PORT) || 5173;
// APP_VERSION is filled in by the build script; from source, read package.json.
const VERSION = typeof APP_VERSION !== 'undefined' ? APP_VERSION : JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

// ---------- config (.env is re-read on every use so a new daily key works without restart) ----------
export function loadEnv() {
  const env = {};
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return {
    key: env.RIOT_API_KEY || '',
    accountHost: `https://${env.ACCOUNT_REGION || 'asia'}.api.riotgames.com`,
    matchHost: `https://${env.MATCH_REGION || 'sea'}.api.riotgames.com`,
    queues: (env.QUEUE_IDS || '2400').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

function saveKey(key) {
  let text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  if (/^\s*RIOT_API_KEY\s*=.*$/m.test(text)) text = text.replace(/^\s*RIOT_API_KEY\s*=.*$/m, `RIOT_API_KEY=${key}`);
  else text = `RIOT_API_KEY=${key}\n` + text;
  fs.writeFileSync(ENV_FILE, text);
}

// ---------- Riot API client with dev-key rate limiting (20/1s, 100/2min) ----------
const sent = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function throttle() {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] > 120_000) sent.shift();
    const lastSecond = sent.filter((t) => now - t < 1000).length;
    if (sent.length < 98 && lastSecond < 18) break;
    const wait = sent.length >= 98 ? 120_000 - (now - sent[0]) + 50 : 1000;
    await sleep(Math.max(wait, 50));
  }
  sent.push(Date.now());
}

class RiotError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function riot(url, onWait) {
  const { key } = loadEnv();
  if (!key) throw new RiotError(401, 'No API key set. Click "API key" in the top right and paste your key.');
  for (let attempt = 0; attempt < 5; attempt++) {
    await throttle();
    const res = await fetch(url, { headers: { 'X-Riot-Token': key } });
    if (res.ok) return res.json();
    if (res.status === 429) {
      const wait = (Number(res.headers.get('retry-after')) || 10) * 1000;
      onWait?.(wait);
      await sleep(wait);
      continue;
    }
    if (res.status >= 500) { await sleep(2000); continue; }
    if (res.status === 401 || res.status === 403)
      throw new RiotError(res.status, 'Riot rejected the API key (dev keys expire every 24h). Paste a fresh one from developer.riotgames.com.');
    if (res.status === 404) throw new RiotError(404, 'Not found. Check the Riot ID (Name#TAG).');
    throw new RiotError(res.status, `Riot API error ${res.status}`);
  }
  throw new RiotError(503, 'Riot API kept failing, try again in a minute.');
}

// Keep only what the dashboard uses — full match JSON is ~40KB each.
function slimMatch(m) {
  const i = m.info;
  return {
    id: m.metadata.matchId,
    created: i.gameStartTimestamp || i.gameCreation,
    duration: i.gameEndTimestamp ? i.gameDuration : Math.round(i.gameDuration / 1000),
    queue: i.queueId,
    version: i.gameVersion,
    remake: i.participants.some((p) => p.gameEndedInEarlySurrender),
    p: i.participants.map((x) => ({
      puuid: x.puuid,
      name: x.riotIdGameName || x.summonerName || '',
      tag: x.riotIdTagline || '',
      champ: x.championName,
      champId: x.championId,
      team: x.teamId,
      win: x.win,
      k: x.kills, d: x.deaths, a: x.assists,
      dmg: x.totalDamageDealtToChampions,
      taken: x.totalDamageTaken,
      mitigated: x.damageSelfMitigated,
      heal: x.totalHealsOnTeammates,
      shield: x.totalDamageShieldedOnTeammates,
      gold: x.goldEarned,
      level: x.champLevel,
      cc: x.timeCCingOthers,
      spree: x.largestKillingSpree,
      multi: [x.doubleKills, x.tripleKills, x.quadraKills, x.pentaKills],
      fb: x.firstBloodKill,
      items: [x.item0, x.item1, x.item2, x.item3, x.item4, x.item5],
      aug: [1, 2, 3, 4, 5, 6].map((n) => x[`playerAugment${n}`]).filter((v) => v > 0),
    })),
  };
}

// ---------- sync ----------
let syncing = false;

async function sync(riotId, send, isClosed) {
  const cfg = loadEnv();
  const [gameName, tagLine] = riotId.split('#').map((s) => s?.trim());
  if (!gameName || !tagLine) throw new RiotError(400, 'Enter your Riot ID as Name#TAG');

  send('status', { message: 'Looking up account…' });
  const acc = await riot(`${cfg.accountHost}/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`);
  const store = loadStore(acc.puuid) || { account: {}, matches: {} };
  store.account = { puuid: acc.puuid, gameName: acc.gameName, tagLine: acc.tagLine };

  const ids = [];
  for (const queue of cfg.queues) {
    for (let start = 0; ; start += 100) {
      if (isClosed()) return;
      send('status', { message: `Listing matches… ${ids.length} found` });
      const page = await riot(`${cfg.matchHost}/lol/match/v5/matches/by-puuid/${acc.puuid}/ids?queue=${queue}&start=${start}&count=100`);
      ids.push(...page);
      if (page.length < 100) break;
    }
  }

  const missing = ids.filter((id) => !store.matches[id]);
  send('progress', { done: 0, total: missing.length, known: ids.length - missing.length });

  if (ids.length === 0) {
    // Help diagnose a wrong queue id / region: show what queues recent games are in.
    const recent = await riot(`${cfg.matchHost}/lol/match/v5/matches/by-puuid/${acc.puuid}/ids?start=0&count=5`);
    send('status', { message: recent.length ? `No games found in queue ${cfg.queues.join(',')}, but the account has other recent games.` : 'No games found for this account in this region.' });
  }

  const started = Date.now();
  for (let n = 0; n < missing.length; n++) {
    if (isClosed()) break;
    try {
      const m = await riot(`${cfg.matchHost}/lol/match/v5/matches/${missing[n]}`, (ms) =>
        send('status', { message: `Rate limited by Riot, waiting ${Math.ceil(ms / 1000)}s…` }));
      store.matches[missing[n]] = slimMatch(m);
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
      // skip individual broken matches
    }
    const done = n + 1;
    const rate = (Date.now() - started) / done;
    send('progress', { done, total: missing.length, etaSec: Math.round(((missing.length - done) * rate) / 1000) });
    if (done % 10 === 0) { store.syncedAt = Date.now(); saveStore(store); }
  }
  store.syncedAt = Date.now();
  saveStore(store);
  send('done', { puuid: acc.puuid, games: Object.keys(store.matches).length });
}

// ---------- static data (champion icons/classes, augment names/descriptions, item icons/names), cached for a day ----------
const STATIC_SCHEMA = 2;

function cleanAugDesc(raw, dataValues = {}) {
  if (!raw) return '';
  let text = String(raw);
  // Resolve @Key@ or @Key*100@ placeholders when present in dataValues.
  text = text.replace(/@([^@]+)@/g, (_, expr) => {
    const m = expr.match(/^([A-Za-z0-9_]+)(?:\*(\d+(?:\.\d+)?))?$/);
    if (!m) return '';
    const v = dataValues?.[m[1]];
    if (v == null) return '';
    const num = Array.isArray(v) ? v[0] : v;
    if (typeof num !== 'number' || !isFinite(num)) return '';
    const scaled = m[2] ? num * Number(m[2]) : num;
    return Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1).replace(/\.0$/, '');
  });
  text = text
    .replace(/%i:[^%]+%/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,%:])/g, '$1')
    .trim();
  return text;
}

let staticCache = null;
async function getStatic() {
  const file = path.join(DATA, 'static.json');
  if (!staticCache && fs.existsSync(file)) {
    try { staticCache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  }
  if (staticCache && staticCache.schema === STATIC_SCHEMA && Date.now() - staticCache.fetchedAt < 86_400_000) return staticCache;
  try {
    const CD = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/';
    const [versions, augList, itemList, arenaData] = await Promise.all([
      fetch('https://ddragon.leagueoflegends.com/api/versions.json').then((r) => r.json()),
      fetch(CD + 'v1/cherry-augments.json').then((r) => r.json()),
      fetch(CD + 'v1/items.json').then((r) => r.ok ? r.json() : []).catch(() => []),
      fetch('https://raw.communitydragon.org/latest/cdragon/arena/en_us.json').then((r) => r.ok ? r.json() : null).catch(() => null),
    ]);
    const [version] = versions;
    const champs = (await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/champion.json`)).json()).data;
    const champById = {};
    for (const c of Object.values(champs)) champById[c.key] = { id: c.id, name: c.name, tags: c.tags || [] };

    const arenaDescByName = {};
    for (const a of arenaData?.augments || []) {
      const key = (a.name || '').trim().toLowerCase();
      if (!key) continue;
      const d = cleanAugDesc(a.desc || a.tooltip, a.dataValues);
      if (d) arenaDescByName[key] = d;
    }

    const augments = {};
    for (const a of augList) {
      const name = (a.nameTRA || '').trim();
      const desc = cleanAugDesc(a.summaryDescription) || arenaDescByName[name.toLowerCase()] || '';
      augments[a.id] = {
        name,
        rarity: a.rarity,
        tags: (a.augmentDisplayTags || []).map((t) => t.replace(/^k/, '')),
        icon: a.augmentSmallIconPath ? CD + a.augmentSmallIconPath.replace('/lol-game-data/assets/', '').toLowerCase() : null,
        ...(desc ? { desc } : {}),
      };
    }

    const items = {};
    for (const it of itemList || []) {
      if (!it.id || !it.name) continue;
      items[it.id] = {
        name: it.name,
        icon: it.iconPath ? CD + it.iconPath.replace('/lol-game-data/assets/', '').toLowerCase() : null,
      };
    }

    staticCache = { schema: STATIC_SCHEMA, fetchedAt: Date.now(), version, champById, augments, items };
    fs.writeFileSync(file, JSON.stringify(staticCache));
  } catch (e) {
    if (!staticCache) throw e;
  }
  return staticCache;
}

// ---------- http ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

// Static files: from disk when run from source, from inside the exe when packaged.
function readPublic(rel) {
  if (PACKAGED) {
    try { return Buffer.from(getAsset(rel)); } catch { return null; }
  }
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return null;
  return fs.readFileSync(file);
}

// Set by main.js: how to shut the whole app down (stops the tray icon too).
let quitHandler = () => process.exit(0);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  // Only the dashboard itself may change things — not some other website open in the browser.
  if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
    return json(res, 403, { error: 'Forbidden' });
  }
  try {
    if (url.pathname === '/api/status') {
      const localVer = readLocalVersion();
      return json(res, 200, {
        app: 'mayhem-stats',
        version: VERSION,
        commit: localVer.sha ? localVer.sha.slice(0, 7) : null,
        packaged: PACKAGED,
        local: LOCAL,
        canUpdate: canSelfUpdate(),
        hasKey: Boolean(loadEnv().key),
        accounts: listAccounts(),
        syncing,
      });
    }
    if (url.pathname === '/api/update/check' && req.method === 'GET') {
      try {
        return json(res, 200, await checkForUpdate({ force: url.searchParams.get('force') === '1' }));
      } catch (e) {
        return json(res, 502, { error: e.message });
      }
    }
    if (url.pathname === '/api/update/apply' && req.method === 'POST') {
      try {
        return json(res, 200, await applyUpdate({ onRestart: quitHandler }));
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      return json(res, 200, { startup: await getStartup(), askedStartup: Boolean(loadSettings().askedStartup), dataDir: DATA });
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const body = await readJson(req);
      if (typeof body.startup === 'boolean') {
        await setStartup(body.startup);
        saveSettings({ askedStartup: true });
      }
      if (body.askedStartup === true) saveSettings({ askedStartup: true });
      return json(res, 200, { startup: await getStartup(), askedStartup: Boolean(loadSettings().askedStartup), dataDir: DATA });
    }
    if (url.pathname === '/api/open-data' && req.method === 'POST') {
      spawn('explorer.exe', [DATA], { detached: true, stdio: 'ignore' }).unref();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/quit' && req.method === 'POST') {
      json(res, 200, { ok: true });
      setTimeout(() => quitHandler(), 200);
      return;
    }
    if (url.pathname === '/api/key' && req.method === 'POST') {
      const key = String((await readJson(req)).key || '').trim();
      if (!/^RGAPI-[\w-]+$/.test(key)) return json(res, 400, { error: 'That does not look like a Riot key (should start with RGAPI-).' });
      saveKey(key);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/matches') {
      const store = loadStore(url.searchParams.get('puuid') || '');
      if (!store) return json(res, 404, { error: 'No data for that account yet. Sync first.' });
      return json(res, 200, { account: store.account, syncedAt: store.syncedAt, matches: Object.values(store.matches) });
    }
    if (url.pathname === '/api/import-client' && req.method === 'POST') {
      if (syncing) return json(res, 409, { error: 'A sync is already running.' });
      syncing = true;
      try {
        return json(res, 200, await importFromClient({ loadStore, saveStore, queues: loadEnv().queues }));
      } catch (e) {
        return json(res, 400, { error: e.message });
      } finally {
        syncing = false;
      }
    }
    if (url.pathname === '/api/static') return json(res, 200, await getStatic());
    if (url.pathname === '/api/sync') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (syncing) { send('fail', { message: 'A sync is already running.' }); return res.end(); }
      let closed = false;
      req.on('close', () => { closed = true; });
      syncing = true;
      try {
        await sync(url.searchParams.get('riotId') || '', send, () => closed);
      } catch (e) {
        send('fail', { message: e.message });
      } finally {
        syncing = false;
        res.end();
      }
      return;
    }

    // static files
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const body = readPublic(rel);
    if (!body) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream' });
    res.end(body);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: e.message });
    else res.end();
  }
});

// Listens on PORT, or the next free port if something else already uses it. Resolves to the port used.
export function startServer({ onQuit } = {}) {
  if (onQuit) quitHandler = onQuit;
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && port < PORT + 10) tryPort(port + 1);
        else reject(e);
      });
      server.listen(port, '127.0.0.1', () => resolve(port));
    };
    tryPort(PORT);
  });
}

// `npm start`: just the dashboard, no auto-import or tray.
if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'server.js')) {
  startServer().then((port) => console.log(`\n  ARAM Mayhem dashboard → http://localhost:${port}\n`));
}
