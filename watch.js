// Auto-imports Mayhem games: once when League opens, and again shortly after each game ends.
// Started by main.js (the exe / `npm run watch`).
import { loadStore, saveStore, loadQueues, listAccounts } from './store.js';
import { importFromClient, findLockfile, client } from './lcu.js';

const POLL_MS = 5000;
// Phases while a game is being played; leaving them means a game just finished.
const IN_GAME = new Set(['GameStart', 'InProgress', 'Reconnect', 'WaitingForStats', 'PreEndOfGame']);
// Match history can take a little while to include the game that just ended.
const RETRY_DELAYS = [15, 45, 120];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const log = (msg) => console.log(`  [${time()}] ${msg}`);

function totalGames() {
  return listAccounts().reduce((n, a) => n + a.games, 0);
}

async function runImport(reason) {
  try {
    const r = await importFromClient({ loadStore, saveStore, queues: loadQueues() });
    if (r.added) log(`${reason}: imported ${r.added} new game${r.added === 1 ? '' : 's'}. ${r.total} saved in total.`);
    else log(`${reason}: nothing new. ${r.total} saved in total.`);
    if (r.added === 20 && r.total > 20) log('All 20 recent games were new, so some older games may have been missed.');
    return r.added;
  } catch (e) {
    log(`Import failed: ${e.message}`);
    return -1;
  }
}

async function importAfterGame() {
  for (const delay of RETRY_DELAYS) {
    await sleep(delay * 1000);
    if (!findLockfile()) return log('League closed before the game could be imported. It will be picked up next time League opens.');
    if ((await runImport('Game ended')) > 0) return;
  }
}

export async function startWatcher() {
  log(`Auto-import is on. ${totalGames()} games saved so far.`);
  log('Waiting for League to open…');

  let open = false;
  let lastPhase = null;

  for (;;) {
    if (!findLockfile()) {
      if (open) log('League closed. Your games are saved, and it is safe to shut down. Waiting for League to open again…');
      open = false;
      lastPhase = null;
    } else {
      if (!open) {
        open = true;
        log('League opened.');
        // The client takes a while to finish loading after it starts; keep trying for ~2 minutes.
        for (let attempt = 0; attempt < 8; attempt++) {
          await sleep(15000);
          if (!findLockfile()) break;
          try {
            await client()('/lol-summoner/v1/current-summoner');
          } catch {
            continue;
          }
          await runImport('Catching up');
          break;
        }
      }
      try {
        const phase = await client()('/lol-gameflow/v1/gameflow-phase');
        if (phase !== lastPhase) {
          if (phase === 'InProgress') log('Game in progress…');
          if (IN_GAME.has(lastPhase) && !IN_GAME.has(phase)) {
            log('Game finished. Importing shortly…');
            importAfterGame(); // runs in the background while polling continues
          }
          lastPhase = phase;
        }
      } catch {
        // client still starting up or shutting down
      }
    }
    await sleep(POLL_MS);
  }
}
