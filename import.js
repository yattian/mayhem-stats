// `npm run import` — pull your last 20 games from the open League client into data/.
import { loadStore, saveStore, loadQueues } from './store.js';
import { importFromClient } from './lcu.js';

const queues = loadQueues();

try {
  const r = await importFromClient({ loadStore, saveStore, queues, log: console.log });
  console.log(`\n${r.riotId}: added ${r.added} new game${r.added === 1 ? '' : 's'}, ${r.skipped} already saved, ${r.total} total.`);
  if (r.otherModes) console.log(`(${r.otherModes} of your last 20 games were other modes and were skipped.)`);
  if (r.added === 20) console.log('All 20 were new, so some older games may have been missed. Import more often to avoid gaps.');
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
