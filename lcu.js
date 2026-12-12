// Import match history from the running League client (LCU API).
// Riot's public API doesn't expose ARAM: Mayhem, but the client does — for your last 20 games.
import fs from 'node:fs';
import https from 'node:https';

const SETTINGS = 'C:/ProgramData/Riot Games/Metadata/league_of_legends.live/league_of_legends.live.product_settings.yaml';

export function findLockfile() {
  const dirs = [];
  if (process.env.LEAGUE_DIR) dirs.push(process.env.LEAGUE_DIR);
  try {
    const m = fs.readFileSync(SETTINGS, 'utf8').match(/product_install_full_path:\s*"?([^"\r\n]+)"?/);
    if (m) dirs.push(m[1]);
  } catch {}
  dirs.push('C:/Riot Games/League of Legends', 'D:/Riot Games/League of Legends');
  for (const d of dirs) {
    const f = `${d}/lockfile`;
    if (fs.existsSync(f) && lockfileIsLive(f)) return f;
  }
  return null;
}

// The client leaves its lockfile behind if the PC shuts down with League open,
// so check the process it names (name:pid:port:password:protocol) still exists.
function lockfileIsLive(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').split(':')[1]);
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // exists but runs elevated — League usually does
  }
}

export function client() {
  const lockfile = findLockfile();
  if (!lockfile) throw new Error('League client is not running. Open League, log in, then try again.');
  const [, , port, password] = fs.readFileSync(lockfile, 'utf8').split(':');
  const auth = 'Basic ' + Buffer.from(`riot:${password}`).toString('base64');
  return (path) => new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port, path, headers: { Authorization: auth }, rejectUnauthorized: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`League client returned ${res.statusCode} for ${path}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    }).on('error', () => reject(new Error('Could not reach the League client. Is it fully loaded?')));
  });
}

// Convert a client game (match-v4 style) into the same slim shape server.js stores from match-v5.
function slimClientGame(g) {
  const ids = Object.fromEntries(g.participantIdentities.map((x) => [x.participantId, x.player]));
  return {
    id: `${g.platformId}_${g.gameId}`,
    created: g.gameCreation,
    duration: g.gameDuration,
    queue: g.queueId,
    version: g.gameVersion,
    remake: g.participants.some((p) => p.stats.gameEndedInEarlySurrender),
    p: g.participants.map((x) => {
      const s = x.stats, pl = ids[x.participantId] || {};
      return {
        puuid: pl.puuid,
        name: pl.gameName || pl.summonerName || '',
        tag: pl.tagLine || '',
        champ: '',
        champId: x.championId,
        team: x.teamId,
        win: s.win,
        k: s.kills, d: s.deaths, a: s.assists,
        dmg: s.totalDamageDealtToChampions,
        taken: s.totalDamageTaken,
        mitigated: s.damageSelfMitigated,
        heal: s.totalHeal,
        shield: 0,
        gold: s.goldEarned,
        level: s.champLevel,
        cc: s.timeCCingOthers,
        spree: s.largestKillingSpree,
        multi: [s.doubleKills, s.tripleKills, s.quadraKills, s.pentaKills],
        fb: s.firstBloodKill,
        items: [s.item0, s.item1, s.item2, s.item3, s.item4, s.item5],
        aug: [1, 2, 3, 4, 5, 6].map((n) => s[`playerAugment${n}`]).filter((v) => v > 0),
      };
    }),
  };
}

// loadStore/saveStore are passed in so this shares server.js's storage.
export async function importFromClient({ loadStore, saveStore, queues, log = () => {} }) {
  const get = client();
  const me = await get('/lol-summoner/v1/current-summoner');
  const store = loadStore(me.puuid) || { account: {}, matches: {} };
  store.account = { puuid: me.puuid, gameName: me.gameName, tagLine: me.tagLine };

  const list = (await get('/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=19')).games.games || [];
  const wanted = list.filter((g) => queues.includes(String(g.queueId)));
  let added = 0;
  for (const g of wanted) {
    const id = `${g.platformId}_${g.gameId}`;
    if (store.matches[id]) continue;
    store.matches[id] = slimClientGame(await get(`/lol-match-history/v1/games/${g.gameId}`));
    added++;
    log(`  + ${id}`);
  }
  store.syncedAt = Date.now();
  saveStore(store);

  const oldest = list.length ? Math.min(...list.map((g) => g.gameCreation)) : null;
  return {
    puuid: me.puuid,
    riotId: `${me.gameName}#${me.tagLine}`,
    added,
    skipped: wanted.length - added,
    otherModes: list.length - wanted.length,
    total: Object.keys(store.matches).length,
    oldest,
  };
}
