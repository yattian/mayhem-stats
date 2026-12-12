// Mayhem Stats — client-side aggregation over cached local matches.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 0) => (isFinite(x) ? `${(x * 100).toFixed(d)}%` : '0%');
const fmt = (n) => {
  if (!isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return Math.round(n).toString();
};
const kdaRatio = (k, d, a) => (d === 0 ? k + a : (k + a) / d);
const mins = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const fmtDurationLong = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
};
const DAY = 86_400_000;
const WIN = '#38bdf8', LOSS = '#fb7185';

const state = {
  status: null,
  stat: { champById: {}, augments: {}, items: {}, version: '' },
  puuid: null,
  account: null,
  matches: [],
  tab: 'overview',
  filters: { champId: null, augId: null, duoPuuid: null, period: 'all', patch: '' },
  sort: { key: 'games', dir: -1 },
  champView: 'cards',
  champMinGames: 1,
  champChartSort: 'games',
  aug: { query: '', rarity: 'all', minPicks: 1, sort: 'picks', showAll: false },
  matchupMode: { allies: 'best', enemies: 'worst' },
  historyFilter: 'all',
  expandedMatches: new Set(),
  historyLimit: 20,
  charts: {},
};

// ---------- Riot asset helpers ----------
const champInfo = (id) => state.stat.champById?.[id] || null;
const champName = (id) => champInfo(id)?.name || `#${id}`;
const champClass = (id) => champInfo(id)?.tags?.[0] || 'Other';
const champIcon = (id) => {
  const c = champInfo(id);
  return c ? `https://ddragon.leagueoflegends.com/cdn/${state.stat.version}/img/champion/${c.id}.png` : '';
};
const champSplash = (id) => {
  const c = champInfo(id);
  return c ? `https://ddragon.leagueoflegends.com/cdn/img/champion/centered/${c.id}_0.jpg` : '';
};
const champLoading = (id) => {
  const c = champInfo(id);
  return c ? `https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${c.id}_0.jpg` : '';
};

const itemInfo = (id) => {
  if (!id) return null;
  const it = state.stat.items?.[id];
  if (it) return it;
  return {
    name: `Item ${id}`,
    icon: state.stat.version ? `https://ddragon.leagueoflegends.com/cdn/${state.stat.version}/img/item/${id}.png` : '',
  };
};

const augInfo = (id) => state.stat.augments?.[id] || null;
const isVisibleAug = (id) => {
  const a = augInfo(id);
  return !(a && !(a.name || '').trim());
};
const augTierClass = (rarity) => (rarity === 'kPrismatic' ? 'prismatic' : rarity === 'kGold' ? 'gold' : 'silver');
const augTierLabel = (rarity) => (rarity === 'kPrismatic' ? 'Prismatic' : rarity === 'kGold' ? 'Gold' : 'Silver');
const augTierRank = (rarity) => (rarity === 'kPrismatic' ? 3 : rarity === 'kGold' ? 2 : 1);

const img = (src, cls = '', attrs = '') =>
  src
    ? `<img src="${esc(src)}" alt="" ${cls ? `class="${cls}"` : ''} ${attrs} loading="lazy" onerror="this.style.visibility='hidden'">`
    : `<span class="ph ${cls}"></span>`;

const tip = (text) => `data-tip="${esc(text)}"`;
const tipRich = ({ title = '', meta = '', body = '' }) =>
  `${title ? `data-tip-title="${esc(title)}"` : ''} ${meta ? `data-tip-meta="${esc(meta)}"` : ''} ${body ? `data-tip-body="${esc(body)}"` : ''}`;

const patchOf = (v) => (v || '').split('.').slice(0, 2).join('.');
const ago = (t) => {
  const d = (Date.now() - t) / DAY;
  if (d < 1 / 24) return `${Math.max(1, Math.round(d * 1440))}m`;
  if (d < 1) return `${Math.round(d * 24)}h`;
  if (d < 30) return `${Math.round(d)}d`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
const dateStr = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const dateTimeStr = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function toast(msg, isErr = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4500);
}

// ---------- stats math ----------
function wilson(w, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = w / n, d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n), r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - r) / d, (c + r) / d];
}
function normCdf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
function twoPropP(w1, n1, w2, n2) {
  if (!n1 || !n2) return 1;
  const p = (w1 + w2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return 1;
  const z = (w1 / n1 - w2 / n2) / se;
  return 2 * (1 - normCdf(Math.abs(z)));
}
const wrColor = (wr) => (wr >= 0.5 ? WIN : LOSS);

// ---------- data shaping ----------
function allGames() {
  return state.matches
    .filter((m) => !m.remake)
    .map((m) => {
      const me = m.p.find((p) => p.puuid === state.puuid);
      if (!me) return null;
      const allies = m.p.filter((p) => p.team === me.team && p !== me);
      const enemies = m.p.filter((p) => p.team !== me.team);
      const totalKills = m.p.reduce((s, p) => s + (p.k || 0), 0);
      return { m, me, win: me.win, allies, enemies, totalKills };
    })
    .filter(Boolean)
    .sort((a, b) => a.m.created - b.m.created);
}

function periodGames() {
  const { period, patch, augId, duoPuuid } = state.filters;
  const cutoff = period === 'all' ? 0 : Date.now() - Number(period) * DAY;
  return allGames().filter((g) => {
    if (g.m.created < cutoff) return false;
    if (patch && patchOf(g.m.version) !== patch) return false;
    if (augId && !(g.me.aug || []).includes(augId)) return false;
    if (duoPuuid && !g.allies.some((p) => p.puuid === duoPuuid)) return false;
    return true;
  });
}

function summarize(games) {
  const n = games.length, w = games.filter((g) => g.win).length;
  const sum = (f) => games.reduce((s, g) => s + f(g), 0);
  const k = sum((g) => g.me.k), d = sum((g) => g.me.d), a = sum((g) => g.me.a);
  const secs = sum((g) => g.m.duration);
  return {
    n, w, l: n - w, wr: n ? w / n : NaN,
    k: n ? k / n : 0, d: n ? d / n : 0, a: n ? a / n : 0, kda: kdaRatio(k, d, a),
    dmg: n ? sum((g) => g.me.dmg) / n : 0,
    dpm: secs ? sum((g) => g.me.dmg) / (secs / 60) : 0,
    dur: n ? secs / n : 0,
    totalSecs: secs,
    doubles: sum((g) => g.me.multi?.[0] || 0),
    triples: sum((g) => g.me.multi?.[1] || 0),
    quadras: sum((g) => g.me.multi?.[2] || 0),
    pentas: sum((g) => g.me.multi?.[3] || 0),
    last: n ? games[n - 1].m.created : 0,
  };
}

function groupBy(arr, keyFn) {
  const map = new Map();
  for (const x of arr) {
    const k = keyFn(x);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(x);
  }
  return map;
}
function tally(map, key, win) {
  const v = map.get(key) || { n: 0, w: 0 };
  v.n++; if (win) v.w++;
  map.set(key, v);
  return v;
}

function findPlayerName(puuid) {
  for (let i = state.matches.length - 1; i >= 0; i--) {
    const p = state.matches[i].p.find((x) => x.puuid === puuid);
    if (p && p.name) return p.name;
  }
  return 'Duo';
}

// ---------- main render ----------
function render() {
  const base = periodGames();
  const champId = state.filters.champId;
  const games = champId ? base.filter((g) => g.me.champId === champId) : base;

  renderTabs(games, base);
  renderFilters();
  renderVerdict(games, base);

  if (state.tab === 'overview') {
    renderHero(games, base);
    renderTopChamps(base);
    renderFunStats(games);
    renderTrend(games);
    renderHeatmap(games);
    renderSideLuck(games);
    renderLength(games);
    renderRecords(games);
  } else if (state.tab === 'champions') {
    renderClassStats(base);
    renderChamps(base);
  } else if (state.tab === 'augments') {
    renderAugments(games);
  } else if (state.tab === 'matchups') {
    renderDuos(games);
    renderMatchups(games);
  } else if (state.tab === 'history') {
    renderHistory(games);
  }
}

function renderTabs(games, base) {
  document.querySelectorAll('#mainTabs .tab').forEach((btn) => {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.hidden = p.dataset.panel !== state.tab;
  });

  const uniqueChamps = new Set(base.map((g) => g.me.champId)).size;
  const uniqueAugs = new Set();
  for (const g of games) for (const id of g.me.aug || []) if (isVisibleAug(id)) uniqueAugs.add(id);

  $('tabChampCount').textContent = uniqueChamps || '';
  $('tabAugCount').textContent = uniqueAugs.size || '';
  $('tabHistoryCount').textContent = games.length || '';
}

function renderFilters() {
  const { champId, augId, duoPuuid } = state.filters;
  const chips = [];
  if (champId) chips.push(`<span class="chip">${img(champIcon(champId))}${esc(champName(champId))}<button data-clear="champ" aria-label="Clear">×</button></span>`);
  if (augId) {
    const a = augInfo(augId) || {};
    chips.push(`<span class="chip aug-chip">${img(a.icon)}${esc(a.name || `Aug ${augId}`)}<button data-clear="aug" aria-label="Clear">×</button></span>`);
  }
  if (duoPuuid) chips.push(`<span class="chip duo-chip">${esc(findPlayerName(duoPuuid))}<button data-clear="duo" aria-label="Clear">×</button></span>`);

  const wrap = $('activeFilters');
  wrap.hidden = !chips.length;
  wrap.innerHTML = chips.join('') + (chips.length > 1 ? '<button class="clear-all-btn" id="clearAllFilters">Reset</button>' : '');

  wrap.querySelector('[data-clear="champ"]')?.addEventListener('click', () => setChamp(null));
  wrap.querySelector('[data-clear="aug"]')?.addEventListener('click', () => setAug(null));
  wrap.querySelector('[data-clear="duo"]')?.addEventListener('click', () => setDuo(null));
  $('clearAllFilters')?.addEventListener('click', () => {
    state.filters.champId = null; state.filters.augId = null; state.filters.duoPuuid = null;
    state.historyLimit = 20; render();
  });

  document.querySelectorAll('#periodChips button').forEach((c) => c.classList.toggle('active', c.dataset.period === state.filters.period));
}

// ---------- OVERVIEW: Cinematic Splash Hero ----------
function computeStreaks(games) {
  let curLen = 0, curWin = null, bestW = 0, bestL = 0, runW = 0, runL = 0;
  let afterLossW = 0, afterLossN = 0;
  for (let i = 0; i < games.length; i++) {
    const w = games[i].win;
    if (i > 0 && !games[i - 1].win) { afterLossN++; if (w) afterLossW++; }
    if (w) { runW++; runL = 0; bestW = Math.max(bestW, runW); }
    else { runL++; runW = 0; bestL = Math.max(bestL, runL); }
  }
  if (games.length) {
    curWin = games[games.length - 1].win;
    for (let i = games.length - 1; i >= 0 && games[i].win === curWin; i--) curLen++;
  }
  return { curLen, curWin, bestW, bestL, afterLossW, afterLossN };
}

function renderHero(games, base) {
  const s = summarize(games);
  const st = computeStreaks(games);
  const R = 68, C = 2 * Math.PI * R, gap = s.n && s.w && s.l ? 5 : 0;
  const wLen = s.n ? (s.w / s.n) * C : 0;
  const recent = games.slice(-25);

  // Pick splash champion: active filter champ, or most-played champ
  let heroChampId = state.filters.champId;
  if (!heroChampId && base.length) {
    const byChamp = [...groupBy(base, (g) => g.me.champId)].sort((a, b) => b[1].length - a[1].length);
    heroChampId = byChamp[0]?.[0];
  }
  const splashUrl = heroChampId ? champSplash(heroChampId) : '';

  const streakHtml = st.curLen >= 2
    ? `<div class="streak-badge ${st.curWin ? 'hot' : 'cold'} num">${st.curLen}${st.curWin ? 'W' : 'L'} <span>STREAK</span></div>`
    : (st.bestW >= 3 ? `<div class="streak-badge hot num">${st.bestW}W <span>PEAK</span></div>` : '');

  $('hero').innerHTML = `
    ${splashUrl ? `<img class="hero-splash" src="${esc(splashUrl)}" alt="">` : ''}
    <div class="hero-main">
      <div class="hero-left">
        <div class="ring" ${tipRich({ title: 'Win Rate', body: `${s.w}W ${s.l}L` })}>
          <svg viewBox="0 0 164 164">
            <circle cx="82" cy="82" r="${R}" fill="none" stroke="${s.n ? LOSS : '#1e2d45'}" stroke-width="13" />
            ${s.w ? `<circle class="arc" cx="82" cy="82" r="${R}" fill="none" stroke="${WIN}" stroke-width="13" stroke-dasharray="${Math.max(0, wLen - gap)} ${C}" stroke-linecap="butt" />` : ''}
          </svg>
          <div class="ring-center">
            <div class="ring-pct num">${pct(s.wr)}</div>
            <div class="ring-wl num"><span style="color:${WIN}">${s.w}W</span><span style="color:${LOSS}">${s.l}L</span></div>
          </div>
        </div>
        <div class="hero-metrics">
          <div class="hstat"><b class="num">${s.n}</b><span>GAMES</span></div>
          <div class="hstat"><b class="num">${s.n ? s.kda.toFixed(2) : '0'}</b><span>KDA<small class="num">${s.k.toFixed(1)}/${s.d.toFixed(1)}/${s.a.toFixed(1)}</small></span></div>
          <div class="hstat"><b class="num">${fmt(s.dpm)}</b><span>DMG / MIN</span></div>
          <div class="hstat"><b class="num">${s.n ? mins(s.dur) : '0:00'}</b><span>AVG TIME</span></div>
        </div>
      </div>
      <div class="hero-badges">${streakHtml}</div>
    </div>
    <div class="hero-strip">
      <div class="strip-head"><span>LAST ${recent.length}</span><span>NEWEST →</span></div>
      <div class="form">${recent.map((g) => `
        <div class="form-game ${g.win ? 'w' : 'l'}" data-jump-match="${esc(g.m.id)}"
          ${tipRich({
            title: `${champName(g.me.champId)} ${g.win ? 'WIN' : 'LOSS'}`,
            meta: `${g.me.k}/${g.me.d}/${g.me.a}  ${fmt(g.me.dmg)} dmg`,
            body: `${mins(g.m.duration)}  ${dateStr(g.m.created)}`,
          })}>${img(champIcon(g.me.champId))}</div>`).join('')}
      </div>
    </div>`;

  $('hero').querySelectorAll('[data-jump-match]').forEach((el) =>
    el.addEventListener('click', () => jumpToMatch(el.dataset.jumpMatch)));
}

// ---------- OVERVIEW: Top 3 Loading Poster Trio ----------
function renderTopChamps(base) {
  const rows = [...groupBy(base, (g) => g.me.champId)]
    .map(([id, gs]) => ({ id: +id, ...summarize(gs) }))
    .sort((a, b) => b.n - a.n || b.wr - a.wr)
    .slice(0, 3);

  $('topChamps').innerHTML = rows.length
    ? rows.map((r, i) => `
      <div class="poster-card" data-champ="${r.id}" ${tipRich({ title: champName(r.id), meta: `${r.w}W ${r.l}L`, body: `${r.kda.toFixed(2)} KDA  ${fmt(r.dpm)} DPM` })}>
        <img class="poster-art" src="${esc(champLoading(r.id))}" alt="" loading="lazy">
        <span class="poster-rank">#${i + 1}</span>
        <div class="poster-info">
          <div class="poster-wr num" style="color:${wrColor(r.wr)}">${pct(r.wr)}</div>
          <div class="poster-name">${esc(champName(r.id))}</div>
          <div class="poster-sub num"><span>${r.w}W ${r.l}L</span><span>${r.kda.toFixed(1)} KDA</span></div>
        </div>
      </div>`).join('')
    : '<div class="empty">No games</div>';

  bindChampClicks($('topChamps'));
}

// ---------- OVERVIEW: Mayhem Highlights Graphic Tiles ----------
function renderFunStats(games) {
  const shelf = $('multiShelf');
  const grid = $('funStats');
  if (!games.length) {
    shelf.innerHTML = '';
    grid.innerHTML = '<div class="empty">No games</div>';
    return;
  }

  const s = summarize(games);
  const st = computeStreaks(games);
  const top = (list, fn) => list.reduce((b, g) => (fn(g) > fn(b) ? g : b));
  const minBy = (list, fn) => list.reduce((b, g) => (fn(g) < fn(b) ? g : b));

  const bestSpree = top(games, (g) => g.me.spree || 0);
  const pills = [];
  if (s.pentas) pills.push(`<span class="multi-pill penta"><b>${s.pentas}</b> PENTA</span>`);
  if (s.quadras) pills.push(`<span class="multi-pill"><b>${s.quadras}</b> QUADRA</span>`);
  if (s.triples) pills.push(`<span class="multi-pill"><b>${s.triples}</b> TRIPLE</span>`);
  if (s.doubles) pills.push(`<span class="multi-pill"><b>${s.doubles}</b> DOUBLE</span>`);
  if (bestSpree.me.spree >= 3) pills.push(`<span class="multi-pill"><b>${bestSpree.me.spree}</b> SPREE</span>`);
  shelf.innerHTML = pills.join('');

  const totalDeaths = games.reduce((a, g) => a + g.me.d, 0);
  const wins = games.filter((g) => g.win);
  const intWin = wins.length ? top(wins, (g) => g.me.d) : top(games, (g) => g.me.d);

  const totalCC = games.reduce((a, g) => a + (g.me.cc || 0), 0);
  const bestCC = top(games, (g) => g.me.cc || 0);

  const totalAbsorbed = games.reduce((a, g) => a + (g.me.taken || 0) + (g.me.mitigated || 0), 0);
  const bestTank = top(games, (g) => g.me.mitigated || 0);

  const fiesta = top(games, (g) => g.totalKills);
  const fMy = fiesta.m.p.filter((p) => p.team === fiesta.me.team).reduce((a, p) => a + p.k, 0);
  const fEn = fiesta.totalKills - fMy;

  const longest = top(games, (g) => g.m.duration);
  const shortest = minBy(games, (g) => g.m.duration);

  const fbGames = games.filter((g) => g.me.fb);
  const fbWins = fbGames.filter((g) => g.win).length;
  const fbWr = fbGames.length ? fbWins / fbGames.length : 0;

  const afterWr = st.afterLossN ? st.afterLossW / st.afterLossN : 1;

  const bestHeal = top(games, (g) => g.me.heal || 0);
  const totalHeal = games.reduce((a, g) => a + (g.me.heal || 0), 0);

  const tiles = [
    {
      label: 'DEATHS',
      chip: `${(totalDeaths / games.length).toFixed(1)} / G`,
      chipCls: '',
      val: totalDeaths.toLocaleString(),
      art: intWin.me.champId,
      matchId: intWin.m.id,
      bot: `${img(champIcon(intWin.me.champId))}<span class="num">${intWin.me.d} IN A ${intWin.win ? 'WIN' : 'GAME'}</span>`,
    },
    {
      label: 'CC JAIL',
      chip: `${bestCC.me.cc || 0}s PEAK`,
      chipCls: 'gold',
      val: fmtDurationLong(totalCC),
      art: bestCC.me.champId,
      matchId: bestCC.m.id,
      bot: `${img(champIcon(bestCC.me.champId))}<span>${esc(champName(bestCC.me.champId))}</span>`,
    },
    {
      label: 'ABSORBED',
      chip: `${fmt(bestTank.me.mitigated || 0)} MIT`,
      chipCls: '',
      val: fmt(totalAbsorbed),
      art: bestTank.me.champId,
      matchId: bestTank.m.id,
      bot: `${img(champIcon(bestTank.me.champId))}<span>${esc(champName(bestTank.me.champId))}</span>`,
    },
    {
      label: 'BLOODBATH',
      chip: fiesta.win ? 'WIN' : 'LOSS',
      chipCls: fiesta.win ? 'win' : 'loss',
      val: `${fiesta.totalKills}`,
      art: fiesta.me.champId,
      matchId: fiesta.m.id,
      bot: `${img(champIcon(fiesta.me.champId))}<span class="num">${fMy} / ${fEn}  ${mins(fiesta.m.duration)}</span>`,
    },
    {
      label: 'HOSTAGE',
      chip: `${(s.totalSecs / 3600).toFixed(1)}h ALL`,
      chipCls: '',
      val: mins(longest.m.duration),
      art: longest.me.champId,
      matchId: longest.m.id,
      bot: `${img(champIcon(longest.me.champId))}<span class="num">FAST ${mins(shortest.m.duration)}</span>`,
    },
    {
      label: 'FIRST BLOOD',
      chip: fbGames.length ? `${pct(fbWr)} WR` : '0',
      chipCls: fbGames.length ? (fbWr >= 0.5 ? 'win' : 'loss') : '',
      val: `${fbGames.length}`,
      art: fbGames[fbGames.length - 1]?.me.champId,
      matchId: fbGames[fbGames.length - 1]?.m.id,
      bot: fbGames.length
        ? `<div class="fun-mini-bar"><span class="w" style="flex:${fbWins}"></span><span class="l" style="flex:${fbGames.length - fbWins}"></span></div><span class="num">${fbWins}W ${fbGames.length - fbWins}L</span>`
        : '<span>NONE</span>',
    },
    {
      label: 'STREAKS',
      chip: `${pct(afterWr)} NEXT`,
      chipCls: afterWr >= 0.5 ? 'win' : 'loss',
      val: `<span style="color:${WIN}">${st.bestW}W</span> <span style="color:var(--text-3)">/</span> <span style="color:${LOSS}">${st.bestL}L</span>`,
      art: null,
      matchId: null,
      bot: st.afterLossN
        ? `<div class="fun-mini-bar"><span class="w" style="flex:${st.afterLossW}"></span><span class="l" style="flex:${st.afterLossN - st.afterLossW}"></span></div><span class="num">POST LOSS</span>`
        : '<span>UNDEFEATED</span>',
    },
    {
      label: 'HEALED',
      chip: `${fmt(totalHeal)} ALL`,
      chipCls: '',
      val: fmt(bestHeal.me.heal || 0),
      art: bestHeal.me.champId,
      matchId: bestHeal.m.id,
      bot: `${img(champIcon(bestHeal.me.champId))}<span>${esc(champName(bestHeal.me.champId))}</span>`,
    },
  ];

  grid.innerHTML = tiles.map((t) => `
    <div class="fun-tile ${t.matchId ? 'clickable' : ''}" ${t.matchId ? `data-jump-match="${esc(t.matchId)}"` : ''}>
      ${t.art ? `<img class="tile-art" src="${esc(champSplash(t.art))}" alt="" loading="lazy">` : ''}
      <div class="fun-top">
        <span class="fun-label">${t.label}</span>
        <span class="fun-chip ${t.chipCls} num">${t.chip}</span>
      </div>
      <div class="fun-mid"><div class="fun-val num">${t.val}</div></div>
      <div class="fun-bot">${t.bot}</div>
    </div>`).join('');

  grid.querySelectorAll('[data-jump-match]').forEach((el) =>
    el.addEventListener('click', () => jumpToMatch(el.dataset.jumpMatch)));
}

// ---------- OVERVIEW: Side Luck & Peak Games ----------
function renderSideLuck(games) {
  const blue = games.filter((g) => g.me.team === 100);
  const red = games.filter((g) => g.me.team === 200);
  const bw = blue.filter((g) => g.win).length, rw = red.filter((g) => g.win).length;
  const bwr = blue.length ? bw / blue.length : 0;
  const rwr = red.length ? rw / red.length : 0;

  $('sideLuck').innerHTML = `
    <div class="side-nums">
      <div class="side-col">
        <b class="num" style="color:${WIN}">${pct(bwr)}</b>
        <span class="num">BLUE  ${bw}W ${blue.length - bw}L</span>
      </div>
      <div class="side-col right">
        <b class="num" style="color:${LOSS}">${pct(rwr)}</b>
        <span class="num">RED  ${rw}W ${red.length - rw}L</span>
      </div>
    </div>
    <div class="side-bar">
      <div class="side-blue" style="flex:${Math.max(10, bwr * 100)}"></div>
      <div class="side-red" style="flex:${Math.max(10, rwr * 100)}"></div>
    </div>`;
}

function renderRecords(games) {
  if (!games.length) { $('records').innerHTML = '<div class="empty">No games</div>'; return; }
  const top = (f) => games.reduce((b, g) => (f(g) > f(b) ? g : b));
  const recs = [
    ['KILLS', top((g) => g.me.k), (g) => g.me.k],
    ['DAMAGE', top((g) => g.me.dmg), (g) => fmt(g.me.dmg)],
    ['MITIGATED', top((g) => g.me.mitigated || 0), (g) => fmt(g.me.mitigated || 0)],
    ['HEALED', top((g) => g.me.heal || 0), (g) => fmt(g.me.heal || 0)],
    ['CC TIME', top((g) => g.me.cc || 0), (g) => `${g.me.cc || 0}s`],
    ['BEST KDA', top((g) => kdaRatio(g.me.k, g.me.d, g.me.a)), (g) => kdaRatio(g.me.k, g.me.d, g.me.a).toFixed(1)],
  ];
  $('records').innerHTML = recs.map(([label, g, val]) => `
    <div class="record" data-jump-match="${esc(g.m.id)}"
      ${tipRich({ title: `${champName(g.me.champId)} ${g.win ? 'WIN' : 'LOSS'}`, meta: `${g.me.k}/${g.me.d}/${g.me.a}`, body: dateStr(g.m.created) })}>
      <img class="rec-art" src="${esc(champSplash(g.me.champId))}" alt="" loading="lazy">
      <span class="record-k">${label}</span>
      <b class="record-v num">${val(g)}</b>
      <span class="record-c">${esc(champName(g.me.champId))}</span>
    </div>`).join('');

  $('records').querySelectorAll('[data-jump-match]').forEach((el) =>
    el.addEventListener('click', () => jumpToMatch(el.dataset.jumpMatch)));
}

// ---------- Champion Verdict Banner (Graphic, zero prose) ----------
function renderVerdict(games, base) {
  const el = $('verdict');
  const champId = state.filters.champId;
  el.hidden = !champId;
  if (!champId) return;

  const name = esc(champName(champId));
  const s = summarize(games);
  const r = summarize(base.filter((g) => g.me.champId !== champId));
  const p = twoPropP(s.w, s.n, r.w, r.n);
  const [lo, hi] = wilson(s.w, s.n);
  const gap = s.wr - r.wr;

  let ow = 0, on = 0;
  for (const g of base) for (const x of [...g.allies, ...g.enemies]) if (x.champId === champId) { on++; if (x.win) ow++; }

  let stamp = 'AVERAGE', stampCls = '';
  if (s.n < 8) { stamp = 'LOW SAMPLE'; stampCls = 'gold'; }
  else if (p < 0.05 && gap < 0) { stamp = 'CURSED PICK'; stampCls = 'cursed'; }
  else if (p < 0.05) { stamp = 'CARRY PICK'; stampCls = 'carry'; }
  else if (gap >= 0.08) { stamp = 'HOT PICK'; stampCls = 'carry'; }

  const bar = (label, wr, ci) => `
    <div class="cmp-label">${label}</div>
    <div class="cmp-track">
      <div class="cmp-fill" style="width:${(isFinite(wr) ? wr : 0) * 100}%;background:${wrColor(wr)}"></div>
      ${ci ? `<div class="cmp-ci" style="left:${ci[0] * 100}%;width:${(ci[1] - ci[0]) * 100}%"></div>` : ''}
      <div class="cmp-mid"></div>
    </div>
    <div class="cmp-val num" style="color:${isFinite(wr) ? wrColor(wr) : 'var(--text-3)'}">${pct(wr)}</div>`;

  el.innerHTML = `
    <img class="v-splash" src="${esc(champSplash(champId))}" alt="">
    <div class="v-id">
      ${img(champIcon(champId))}
      <div>
        <span class="v-stamp ${stampCls}">${stamp}</span>
        <div class="v-name">${name}</div>
      </div>
    </div>
    <div class="cmp">
      ${bar('YOU', s.wr, s.n ? [lo, hi] : null)}
      ${bar('OTHER CHAMPS', r.wr)}
      ${on ? bar('LOBBY AVG', ow / on) : ''}
    </div>
    <div class="v-kpis">
      <div class="v-kpi"><b class="num">${s.w}W ${s.l}L</b><span>RECORD</span></div>
      <div class="v-kpi"><b class="num">${s.n ? s.kda.toFixed(2) : '0'}</b><span>KDA</span></div>
      <div class="v-kpi"><b class="num">${fmt(s.dpm)}</b><span>DPM</span></div>
    </div>`;
}

// ---------- Diverging bars ----------
function dvRows(rows, { compact = false, selectable = true, minN = 1 } = {}) {
  if (!rows.length) return '<div class="empty">No data</div>';
  return `<div class="dv ${compact ? 'compact' : ''}">
    ${compact ? '' : '<div class="dv-axis"><span></span><span></span><div><span>0%</span><span>50%</span><span>100%</span></div><span></span><span></span></div>'}
    ${rows.map((r) => {
      const wr = r.w / r.n, half = Math.abs(wr - 0.5) * 100;
      return `<div class="dv-row ${r.id === state.filters.champId ? 'sel' : ''} ${r.n < minN ? 'thin' : ''}" ${selectable ? `data-champ="${r.id}"` : ''}
        ${tipRich({ title: champName(r.id), meta: `${pct(wr)}  ${r.w}W ${r.n - r.w}L` })}>
        ${img(champIcon(r.id))}
        <span class="dv-name">${esc(champName(r.id))}</span>
        <div class="dv-track"><div class="dv-bar ${wr >= 0.5 ? 'w' : 'l'}" style="width:${Math.max(half, wr === 0.5 ? 0 : 1)}%"></div></div>
        <span class="dv-wr num" style="color:${wrColor(wr)}">${pct(wr)}</span>
        <span class="dv-n num">${r.n}G</span>
      </div>`;
    }).join('')}
  </div>`;
}

function bindChampClicks(root) {
  root.querySelectorAll('[data-champ]').forEach((el) => el.addEventListener('click', () => {
    const id = +el.dataset.champ;
    setChamp(state.filters.champId === id ? null : id);
  }));
}

// ---------- CHAMPIONS TAB ----------
function renderClassStats(base) {
  const byClass = groupBy(base, (g) => champClass(g.me.champId));
  const rows = [...byClass]
    .map(([cls, gs]) => ({ cls, ...summarize(gs) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n);

  $('classStats').innerHTML = rows.map((r) => `
    <div class="class-card">
      <div class="class-top">
        <span class="class-name">${esc(r.cls)}</span>
        <span class="class-wr num" style="color:${wrColor(r.wr)}">${pct(r.wr)}</span>
      </div>
      <div class="aug-split">${r.w ? `<span class="w" style="flex:${r.w}"></span>` : ''}${r.l ? `<span class="l" style="flex:${r.l}"></span>` : ''}</div>
      <div class="class-meta num"><span>${r.w}W ${r.l}L</span><span>${r.n}G</span></div>
    </div>`).join('');
}

const CHAMP_COLS = [
  ['champ', 'Champion', (r) => champName(r.id)],
  ['games', 'Games', (r) => r.n],
  ['wr', 'Win rate', (r) => r.wr],
  ['kda', 'KDA', (r) => r.kda],
  ['kills', 'K / D / A', (r) => r.k],
  ['dpm', 'DPM', (r) => r.dpm],
  ['dmg', 'Avg dmg', (r) => r.dmg],
  ['pentas', 'Pentas', (r) => r.pentas],
  ['last', 'Last', (r) => r.last],
];

function renderChamps(base) {
  const allRows = [...groupBy(base, (g) => g.me.champId)]
    .map(([id, gs]) => ({ id: +id, ...summarize(gs) }))
    .filter((r) => r.n >= state.champMinGames);

  document.querySelectorAll('#champMinGames button').forEach((b) => b.classList.toggle('active', +b.dataset.min === state.champMinGames));
  document.querySelectorAll('#champChartSort button').forEach((b) => b.classList.toggle('active', b.dataset.csort === state.champChartSort));
  document.querySelectorAll('#champView button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.champView));

  $('champChartSort').hidden = state.champView === 'table';
  $('champCards').hidden = state.champView !== 'cards';
  $('champChart').hidden = state.champView !== 'chart';
  $('champTableWrap').hidden = state.champView !== 'table';

  const sorted = [...allRows].sort((a, b) => {
    if (state.champChartSort === 'wr') return b.wr - a.wr || b.n - a.n;
    if (state.champChartSort === 'wrAsc') return a.wr - b.wr || b.n - a.n;
    return b.n - a.n || b.wr - a.wr;
  });

  // Cards (Splash Gallery)
  $('champCards').innerHTML = sorted.length
    ? sorted.map((r) => `
      <div class="champ-card ${r.id === state.filters.champId ? 'sel' : ''}" data-champ="${r.id}">
        <img class="cc-art" src="${esc(champSplash(r.id))}" alt="" loading="lazy">
        <div class="cc-top">
          <div class="cc-wr num" style="color:${wrColor(r.wr)}">${pct(r.wr)}</div>
          <span class="cc-games num">${r.n}G</span>
        </div>
        <div class="cc-bot">
          <div class="cc-name">${esc(champName(r.id))}</div>
          <div class="cc-meta num"><span>${r.w}W ${r.l}L</span><span>${r.kda.toFixed(2)} KDA</span><span>${fmt(r.dpm)} DPM</span></div>
          <div class="cc-bar">${r.w ? `<span class="w" style="flex:${r.w}"></span>` : ''}${r.l ? `<span class="l" style="flex:${r.l}"></span>` : ''}</div>
        </div>
      </div>`).join('')
    : '<div class="empty">No champions</div>';
  bindChampClicks($('champCards'));

  // Bars view
  $('champChart').innerHTML = dvRows(sorted, { minN: 3 });
  bindChampClicks($('champChart'));

  // Table view
  const col = CHAMP_COLS.find((c) => c[0] === state.sort.key);
  const tableRows = [...allRows].sort((a, b) => {
    const va = col[2](a), vb = col[2](b);
    return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * state.sort.dir || b.n - a.n;
  });
  const head = CHAMP_COLS.map(([k, l]) => `<th data-key="${k}" class="${state.sort.key === k ? 'sorted' : ''}">${l}${state.sort.key === k ? (state.sort.dir > 0 ? ' ↑' : ' ↓') : ''}</th>`).join('');
  const body = tableRows.map((r) => `
    <tr data-champ="${r.id}" class="${r.id === state.filters.champId ? 'sel' : ''}">
      <td><div class="champ-cell">${img(champIcon(r.id))}${esc(champName(r.id))}</div></td>
      <td class="num">${r.n}</td>
      <td><div class="wr-cell"><span class="num" style="width:42px;color:${wrColor(r.wr)};font-weight:700">${pct(r.wr)}</span><div class="wr-bar"><div style="width:${r.wr * 100}%;background:${wrColor(r.wr)}"></div></div><span class="t3 num">${r.w}W ${r.l}L</span></div></td>
      <td class="num">${r.kda.toFixed(2)}</td>
      <td class="num t2">${r.k.toFixed(1)} / ${r.d.toFixed(1)} / ${r.a.toFixed(1)}</td>
      <td class="num">${fmt(r.dpm)}</td>
      <td class="num">${fmt(r.dmg)}</td>
      <td class="num">${r.pentas || ''}</td>
      <td class="t3">${ago(r.last)}</td>
    </tr>`).join('');
  $('champTable').innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body || '<tr><td colspan="9" class="empty">No data</td></tr>'}</tbody>`;
  $('champTable').querySelectorAll('th').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.key;
    state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : k === 'champ' ? 1 : -1 };
    render();
  }));
  bindChampClicks($('champTable'));
}

// ---------- CHARTS ----------
Chart.defaults.color = '#9fb2cc';
Chart.defaults.borderColor = 'rgba(255,255,255,0.07)';
Chart.defaults.font.family = "'Plus Jakarta Sans', system-ui, sans-serif";
Chart.defaults.font.size = 13;
Chart.defaults.plugins.tooltip.backgroundColor = '#070b12';
Chart.defaults.plugins.tooltip.borderColor = 'rgba(255,255,255,0.16)';
Chart.defaults.plugins.tooltip.borderWidth = 1;
Chart.defaults.plugins.tooltip.padding = 10;

function chart(id, config) {
  state.charts[id]?.destroy();
  state.charts[id] = new Chart($(id), config);
}

function renderTrend(games) {
  const win = Math.max(5, Math.min(20, Math.round(games.length / 3)));
  $('trendNote').textContent = games.length >= win ? `${win}G ROLLING` : '';
  let w = 0;
  const cum = [], roll = [], labels = [];
  games.forEach((g, i) => {
    if (g.win) w++;
    cum.push(+((w / (i + 1)) * 100).toFixed(1));
    const slice = games.slice(Math.max(0, i - win + 1), i + 1);
    roll.push(i >= win - 1 ? +((slice.filter((x) => x.win).length / slice.length) * 100).toFixed(1) : null);
    labels.push(dateStr(g.m.created));
  });
  chart('trendChart', {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: `${win}G`, data: roll, borderColor: WIN, backgroundColor: 'rgba(56,189,248,.14)', fill: 'origin', borderWidth: 2.4, pointRadius: 0, pointHoverRadius: 5, tension: 0.35, spanGaps: true },
        { label: 'ALL', data: cum, borderColor: '#f5c469', borderWidth: 1.8, borderDash: [5, 4], pointRadius: 0, pointHoverRadius: 5, tension: 0.2 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'top', align: 'end', labels: { boxWidth: 12, boxHeight: 2 } }, tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw}%` } } },
      scales: {
        y: { min: 0, max: 100, ticks: { stepSize: 25, callback: (v) => v + '%' }, grid: { color: (c) => (c.tick.value === 50 ? 'rgba(245,196,105,.28)' : 'rgba(255,255,255,.05)') } },
        x: { ticks: { maxTicksLimit: 6, maxRotation: 0 }, grid: { display: false } },
      },
    },
  });
}

function renderLength(games) {
  const edges = [0, 12, 15, 18, 21, 24, Infinity];
  const labels = ['<12m', '12m', '15m', '18m', '21m', '24m+'];
  const b = labels.map(() => ({ w: 0, l: 0 }));
  for (const g of games) {
    const m = g.m.duration / 60;
    const i = edges.findIndex((e, j) => m >= e && m < edges[j + 1]);
    g.win ? b[i].w++ : b[i].l++;
  }
  chart('lengthChart', {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'W', data: b.map((x) => x.w), backgroundColor: WIN, borderRadius: 4, borderSkipped: 'start' },
        { label: 'L', data: b.map((x) => x.l), backgroundColor: LOSS, borderRadius: 4, borderSkipped: 'start' },
      ],
    },
    options: {
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { footer: (items) => { const x = b[items[0].dataIndex]; const n = x.w + x.l; return n ? `${pct(x.w / n)} WR` : ''; } } },
      },
      scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, ticks: { precision: 0 }, grid: { color: 'rgba(255,255,255,.05)' } } },
    },
  });
}

function renderHeatmap(games) {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const slots = ['12a', '3a', '6a', '9a', '12p', '3p', '6p', '9p'];
  const cells = days.map(() => slots.map(() => ({ n: 0, w: 0 })));
  for (const g of games) {
    const d = new Date(g.m.created);
    const c = cells[(d.getDay() + 6) % 7][Math.floor(d.getHours() / 3)];
    c.n++; if (g.win) c.w++;
  }
  const max = Math.max(1, ...cells.flat().map((c) => c.n));
  let html = '<div class="heat"><span></span>' + slots.map((s) => `<span class="heat-col">${s}</span>`).join('');
  days.forEach((d, i) => {
    html += `<span class="heat-lbl">${d}</span>`;
    cells[i].forEach((c, j) => {
      if (!c.n) { html += '<span class="heat-cell"></span>'; return; }
      const wr = c.w / c.n, alpha = 0.35 + 0.65 * (c.n / max);
      const rgb = wr >= 0.5 ? '56,189,248' : '251,113,133';
      const strength = Math.min(1, Math.abs(wr - 0.5) * 2 * 0.72 + 0.28);
      html += `<span class="heat-cell" style="background:rgba(${rgb},${(alpha * strength).toFixed(2)})"
        ${tipRich({ title: `${d} ${slots[j]}`, meta: `${pct(wr)}`, body: `${c.w}W ${c.n - c.w}L` })}></span>`;
    });
  });
  $('heatmap').innerHTML = html + '</div>';
}

// ---------- AUGMENTS TAB ----------
function renderAugments(games) {
  const map = new Map();
  const rarityTotals = { kPrismatic: { n: 0, w: 0 }, kGold: { n: 0, w: 0 }, kSilver: { n: 0, w: 0 } };

  for (const g of games) {
    for (const id of g.me.aug || []) {
      if (!isVisibleAug(id)) continue;
      let v = map.get(id);
      if (!v) { v = { id, n: 0, w: 0, champs: new Map() }; map.set(id, v); }
      v.n++; if (g.win) v.w++;
      v.champs.set(g.me.champId, (v.champs.get(g.me.champId) || 0) + 1);

      const rar = augInfo(id)?.rarity;
      const bucket = rar === 'kPrismatic' ? 'kPrismatic' : rar === 'kGold' ? 'kGold' : 'kSilver';
      rarityTotals[bucket].n++;
      if (g.win) rarityTotals[bucket].w++;
    }
  }

  $('augRaritySummary').innerHTML = [
    ['kPrismatic', 'prismatic', 'PRISMATIC'],
    ['kGold', 'gold', 'GOLD'],
    ['kSilver', 'silver', 'SILVER'],
  ].map(([k, cls, lbl]) => {
    const r = rarityTotals[k];
    const wr = r.n ? r.w / r.n : 0;
    return `<div class="rar-card ${cls}">
      <div>
        <div class="rar-label">${lbl}</div>
        <div class="rar-sub num">${r.w}W ${r.n - r.w}L  ${r.n} PICKS</div>
      </div>
      <div class="rar-wr num" style="color:${r.n ? wrColor(wr) : 'var(--text-3)'}">${pct(wr)}</div>
    </div>`;
  }).join('');

  document.querySelectorAll('#augRarityFilter button').forEach((b) => b.classList.toggle('active', b.dataset.rarity === state.aug.rarity));
  document.querySelectorAll('#augMinPicks button').forEach((b) => b.classList.toggle('active', +b.dataset.amin === state.aug.minPicks));
  $('augSort').value = state.aug.sort;

  const q = state.aug.query.trim().toLowerCase();
  let rows = [...map.values()].map((r) => {
    const info = augInfo(r.id) || {};
    const rarity = info.rarity === 'kPrismatic' ? 'kPrismatic' : info.rarity === 'kGold' ? 'kGold' : 'kSilver';
    return { ...r, wr: r.w / r.n, name: info.name || `Augment ${r.id}`, rarity, info };
  });

  rows = rows.filter((r) => {
    if (r.n < state.aug.minPicks) return false;
    if (state.aug.rarity !== 'all' && r.rarity !== state.aug.rarity) return false;
    if (q && !r.name.toLowerCase().includes(q) && !(r.info.desc || '').toLowerCase().includes(q)) return false;
    return true;
  });

  rows.sort((a, b) => {
    if (state.aug.sort === 'wrDesc') return b.wr - a.wr || b.n - a.n;
    if (state.aug.sort === 'wrAsc') return a.wr - b.wr || b.n - a.n;
    if (state.aug.sort === 'rarity') return augTierRank(b.rarity) - augTierRank(a.rarity) || b.n - a.n || b.wr - a.wr;
    return b.n - a.n || b.wr - a.wr;
  });

  const limit = state.aug.showAll ? rows.length : 60;
  const shown = rows.slice(0, limit);

  $('augments').innerHTML = shown.length
    ? shown.map((r) => {
        const tier = augTierClass(r.rarity);
        const topChamps = [...r.champs].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([cid, cnt]) => `${champName(cid)}${cnt > 1 ? ` x${cnt}` : ''}`).join(', ');
        const bodyParts = [];
        if (r.info.desc) bodyParts.push(r.info.desc);
        if (topChamps) bodyParts.push(topChamps);

        return `<div class="aug ${tier} ${state.filters.augId === r.id ? 'sel' : ''}" data-aug-id="${r.id}"
          ${tipRich({ title: r.name, meta: `${augTierLabel(r.rarity)}  ${pct(r.wr)}  ${r.w}W ${r.n - r.w}L`, body: bodyParts.join('\n') })}>
          <span class="aug-tier-dot"></span>
          ${img(r.info.icon)}
          <div class="aug-name">${esc(r.name)}</div>
          <div class="aug-wr-row">
            <span class="aug-wr num" style="color:${wrColor(r.wr)}">${pct(r.wr)}</span>
            <span class="aug-wl num">${r.w}W ${r.n - r.w}L</span>
          </div>
          <div class="aug-split">${r.w ? `<span class="w" style="flex:${r.w}"></span>` : ''}${r.n - r.w ? `<span class="l" style="flex:${r.n - r.w}"></span>` : ''}</div>
        </div>`;
      }).join('')
    : '<div class="empty">No augments</div>';

  $('augments').querySelectorAll('[data-aug-id]').forEach((el) =>
    el.addEventListener('click', () => {
      const id = +el.dataset.augId;
      setAug(state.filters.augId === id ? null : id);
    }));

  const moreBtn = $('augMoreBtn');
  moreBtn.hidden = rows.length <= limit;
  if (!moreBtn.hidden) moreBtn.textContent = `Show all (${rows.length})`;
}

// ---------- MATCHUPS TAB ----------
function renderDuos(games) {
  const allyMap = new Map(), enemyMap = new Map();
  for (const g of games) {
    for (const p of g.allies) {
      const v = allyMap.get(p.puuid) || { puuid: p.puuid, n: 0, w: 0, name: p.name, tag: p.tag };
      v.n++; if (g.win) v.w++;
      v.name = p.name || v.name; v.tag = p.tag || v.tag;
      allyMap.set(p.puuid, v);
    }
    for (const p of g.enemies) {
      const v = enemyMap.get(p.puuid) || { puuid: p.puuid, n: 0, w: 0, name: p.name, tag: p.tag };
      v.n++; if (g.win) v.w++;
      v.name = p.name || v.name; v.tag = p.tag || v.tag;
      enemyMap.set(p.puuid, v);
    }
  }

  const frequentPuuids = new Set([...allyMap.values()].filter((v) => v.n >= 2).map((v) => v.puuid));
  const premade = games.filter((g) => g.allies.some((p) => frequentPuuids.has(p.puuid)));
  const solo = games.filter((g) => !g.allies.some((p) => frequentPuuids.has(p.puuid)));
  const pSum = summarize(premade), sSum = summarize(solo);

  $('soloVsDuo').innerHTML = `
    <div class="sd-card">
      <div><div class="sd-label">SOLO</div><div class="sd-rec num">${sSum.w}W ${sSum.l}L  ${sSum.n}G</div></div>
      <div class="sd-wr num" style="color:${sSum.n ? wrColor(sSum.wr) : 'var(--text-3)'}">${pct(sSum.wr)}</div>
    </div>
    <div class="sd-card">
      <div><div class="sd-label">SQUAD</div><div class="sd-rec num">${pSum.w}W ${pSum.l}L  ${pSum.n}G</div></div>
      <div class="sd-wr num" style="color:${pSum.n ? wrColor(pSum.wr) : 'var(--text-3)'}">${pct(pSum.wr)}</div>
    </div>`;

  const duoRows = [...allyMap.values()].filter((v) => v.n >= 2).sort((a, b) => b.n - a.n || b.w - a.w).slice(0, 12);
  $('duos').innerHTML = duoRows.length
    ? duoRows.map((r) => {
        const wr = r.w / r.n;
        return `<div class="duo ${state.filters.duoPuuid === r.puuid ? 'sel' : ''}" data-duo-puuid="${esc(r.puuid)}">
          <div class="duo-name">${esc(r.name)}<span>#${esc(r.tag)}</span></div>
          <div class="aug-split">${r.w ? `<span class="w" style="flex:${r.w}"></span>` : ''}${r.n - r.w ? `<span class="l" style="flex:${r.n - r.w}"></span>` : ''}</div>
          <div class="duo-line num"><span>${r.w}W ${r.n - r.w}L</span><b style="color:${wrColor(wr)}">${pct(wr)}</b></div>
        </div>`;
      }).join('')
    : '<div class="empty">No repeat teammates</div>';

  $('duos').querySelectorAll('[data-duo-puuid]').forEach((el) =>
    el.addEventListener('click', () => {
      const id = el.dataset.duoPuuid;
      setDuo(state.filters.duoPuuid === id ? null : id);
    }));

  const enemyRows = [...enemyMap.values()].filter((v) => v.n >= 2).sort((a, b) => b.n - a.n || a.w - b.w).slice(0, 8);
  $('nemesisPlayers').innerHTML = enemyRows.length
    ? enemyRows.map((r) => {
        const wr = r.w / r.n;
        return `<div class="duo enemy-duo">
          <div class="duo-name">${esc(r.name)}<span>#${esc(r.tag)}</span></div>
          <div class="aug-split">${r.w ? `<span class="w" style="flex:${r.w}"></span>` : ''}${r.n - r.w ? `<span class="l" style="flex:${r.n - r.w}"></span>` : ''}</div>
          <div class="duo-line num"><span>${r.w}W ${r.n - r.w}L</span><b style="color:${wrColor(wr)}">${pct(wr)}</b></div>
        </div>`;
      }).join('')
    : '<div class="empty">None yet</div>';
}

function renderMatchups(games) {
  const allies = new Map(), enemies = new Map();
  for (const g of games) {
    for (const p of g.allies) tally(allies, p.champId, g.win);
    for (const p of g.enemies) tally(enemies, p.champId, g.win);
  }
  const minGames = Math.max(2, Math.round(games.length / 55));
  const pick = (map, dir) => [...map]
    .map(([id, v]) => ({ id: +id, ...v }))
    .filter((r) => r.n >= minGames)
    .sort((a, b) => (a.w / a.n - b.w / b.n) * dir || b.n - a.n)
    .slice(0, 10);

  const aBest = state.matchupMode.allies === 'best';
  const eWorst = state.matchupMode.enemies === 'worst';
  $('alliesTitle').textContent = aBest ? 'BEST ALLIES' : 'CURSED ALLIES';
  $('enemiesTitle').textContent = eWorst ? 'NEMESIS' : 'FREE WINS';
  document.querySelectorAll('#alliesMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.matchupMode.allies));
  document.querySelectorAll('#enemiesMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.matchupMode.enemies));

  $('allies').innerHTML = dvRows(pick(allies, aBest ? -1 : 1), { compact: true, selectable: false });
  $('enemies').innerHTML = dvRows(pick(enemies, eWorst ? 1 : -1), { compact: true, selectable: false });
}

// ---------- HISTORY & FULL-WIDTH 5V5 SCOREBOARD ----------
function renderItemSlots(items = []) {
  let html = '';
  for (let i = 0; i < 6; i++) {
    const id = items[i] || 0;
    if (id > 0) {
      const it = itemInfo(id);
      html += `<span class="item-slot" ${tipRich({ title: it.name })}>${img(it.icon)}</span>`;
    } else {
      html += '<span class="item-slot"></span>';
    }
  }
  return html;
}

function renderAugIcons(augs = []) {
  return (augs || [])
    .filter(isVisibleAug)
    .map((id) => {
      const a = augInfo(id) || {};
      const tier = augTierClass(a.rarity);
      return img(a.icon, `aug-mini ${tier}`, tipRich({
        title: a.name || `Augment ${id}`,
        meta: augTierLabel(a.rarity),
        body: a.desc || '',
      }));
    }).join('');
}

function renderScoreboard(g) {
  const maxDmg = Math.max(1, ...g.m.p.map((p) => p.dmg || 0));
  const blue = g.m.p.filter((p) => p.team === 100);
  const red = g.m.p.filter((p) => p.team === 200);
  const teamHtml = (team, label) => {
    const won = team[0]?.win;
    const tk = team.reduce((s, p) => s + p.k, 0);
    const td = team.reduce((s, p) => s + p.d, 0);
    const ta = team.reduce((s, p) => s + p.a, 0);
    return `
      <div class="sb-team">
        <div class="sb-team-head ${won ? 'win' : 'loss'}">
          <span>${label}  ${won ? 'WIN' : 'LOSS'}</span>
          <span class="num">${tk} / ${td} / ${ta}</span>
        </div>
        ${team.map((p) => {
          const isMe = p.puuid === state.puuid;
          const dmgPct = Math.round(((p.dmg || 0) / maxDmg) * 100);
          return `<div class="sb-row ${isMe ? 'me' : ''}">
            ${img(champIcon(p.champId), 'sb-champ', tip(champName(p.champId)))}
            <div class="sb-player">
              <b>${esc(p.name || champName(p.champId))}</b>
              <span>${esc(champName(p.champId))}  L${p.level || 18}</span>
            </div>
            <div class="sb-kda num">${p.k}/${p.d}/${p.a}</div>
            <div class="sb-dmg" ${tipRich({ title: champName(p.champId), body: `DMG ${(p.dmg || 0).toLocaleString()}\nTAKEN ${(p.taken || 0).toLocaleString()}\nMIT ${(p.mitigated || 0).toLocaleString()}\nHEAL ${(p.heal || 0).toLocaleString()}\nCC ${p.cc || 0}s` })}>
              <span class="num">${fmt(p.dmg || 0)}</span>
              <div class="sb-dmg-bar ${won ? '' : 'loss'}"><div style="width:${dmgPct}%"></div></div>
            </div>
            <div class="sb-items">${renderItemSlots(p.items)}</div>
            <div class="sb-augs">${renderAugIcons(p.aug)}</div>
          </div>`;
        }).join('')}
      </div>`;
  };

  return `<div class="scoreboard">
    <div class="sb-meta">
      <span>PATCH ${esc(patchOf(g.m.version))}  ${mins(g.m.duration)}  ${dateTimeStr(g.m.created)}</span>
      <span class="num">${g.totalKills} TOTAL KILLS</span>
    </div>
    ${teamHtml(blue, 'BLUE')}
    ${teamHtml(red, 'RED')}
  </div>`;
}

function renderHistory(games) {
  document.querySelectorAll('#historyFilter button').forEach((b) => b.classList.toggle('active', b.dataset.hfilter === state.historyFilter));

  let list = games.slice().reverse();
  if (state.historyFilter === 'win') list = list.filter((g) => g.win);
  else if (state.historyFilter === 'loss') list = list.filter((g) => !g.win);
  else if (state.historyFilter === 'multi') list = list.filter((g) => (g.me.multi?.[1] || 0) + (g.me.multi?.[2] || 0) + (g.me.multi?.[3] || 0) > 0);
  else if (state.historyFilter === 'fiesta') list = list.filter((g) => g.totalKills >= 100);

  $('history').innerHTML = list.slice(0, state.historyLimit).map((g) => {
    const me = g.me;
    const isOpen = state.expandedMatches.has(g.m.id);
    const side = me.team === 100 ? 'blue' : 'red';
    const tags = [];
    if (me.multi?.[3]) tags.push('<span class="mtag gold">PENTA</span>');
    else if (me.multi?.[2]) tags.push('<span class="mtag gold">QUADRA</span>');
    else if (me.multi?.[1]) tags.push('<span class="mtag">TRIPLE</span>');
    if (me.fb) tags.push('<span class="mtag">FB</span>');
    if ((me.mitigated || 0) >= 85_000) tags.push(`<span class="mtag tank">${fmt(me.mitigated)} MIT</span>`);
    if ((me.cc || 0) >= 65) tags.push(`<span class="mtag">${me.cc}s CC</span>`);
    if (g.totalKills >= 110) tags.push(`<span class="mtag fiesta">${g.totalKills} KILLS</span>`);

    return `<div class="match-card ${isOpen ? 'open' : ''}" data-match-id="${esc(g.m.id)}">
      <div class="match ${g.win ? 'w' : 'l'}" data-toggle-match="${esc(g.m.id)}">
        <img class="m-splash" src="${esc(champSplash(me.champId))}" alt="" loading="lazy">
        <span class="stripe"></span>
        <div class="match-port">
          ${img(champIcon(me.champId))}
          <span class="match-lvl num">${me.level || 18}</span>
        </div>
        <div class="match-champ">
          <b>${esc(champName(me.champId))}</b>
          <span><i class="side-dot ${side}"></i>${g.win ? 'WIN' : 'LOSS'}  ${mins(g.m.duration)}</span>
        </div>
        <div class="match-kda">
          <b class="num">${me.k} / ${me.d} / ${me.a}</b>
          <span class="num">${fmt(me.dmg)} DMG  ${kdaRatio(me.k, me.d, me.a).toFixed(1)} KDA</span>
        </div>
        <div class="match-mid">
          <div class="items">${renderItemSlots(me.items)}</div>
          ${tags.length ? `<div class="match-tags">${tags.join('')}</div>` : ''}
        </div>
        <div class="augs">${renderAugIcons(me.aug)}</div>
        <div class="match-when num">${ago(g.m.created)}</div>
        <div class="match-chev" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
        </div>
      </div>
      ${isOpen ? renderScoreboard(g) : ''}
    </div>`;
  }).join('') || '<div class="empty">No matches</div>';

  $('history').querySelectorAll('[data-toggle-match]').forEach((el) =>
    el.addEventListener('click', () => {
      const id = el.dataset.toggleMatch;
      if (state.expandedMatches.has(id)) state.expandedMatches.delete(id);
      else state.expandedMatches.add(id);
      renderHistory(games);
    }));

  $('moreBtn').hidden = list.length <= state.historyLimit;
}

// ---------- rich tooltip ----------
function initTooltip() {
  const t = $('tip');
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip],[data-tip-title],[data-tip-body]');
    if (!el) { t.hidden = true; return; }
    if (el.dataset.tipTitle || el.dataset.tipMeta || el.dataset.tipBody) {
      t.innerHTML =
        (el.dataset.tipTitle ? `<div class="tip-title">${esc(el.dataset.tipTitle)}</div>` : '') +
        (el.dataset.tipMeta ? `<div class="tip-meta">${esc(el.dataset.tipMeta)}</div>` : '') +
        (el.dataset.tipBody ? `<div class="tip-body">${esc(el.dataset.tipBody)}</div>` : '');
    } else {
      t.innerHTML = `<div class="tip-body">${esc(el.dataset.tip)}</div>`;
    }
    t.hidden = false;
  });
  document.addEventListener('mousemove', (e) => {
    if (t.hidden) return;
    const x = Math.min(e.clientX + 14, window.innerWidth - t.offsetWidth - 10);
    const y = e.clientY + 18 + t.offsetHeight > window.innerHeight ? e.clientY - t.offsetHeight - 10 : e.clientY + 18;
    t.style.left = Math.max(8, x) + 'px';
    t.style.top = Math.max(8, y) + 'px';
  });
}

// ---------- actions ----------
function setTab(tab) { state.tab = tab; render(); }
function setChamp(id) { state.filters.champId = id; state.historyLimit = 20; $('champInput').value = ''; render(); }
function setAug(id) { state.filters.augId = id; state.historyLimit = 20; render(); }
function setDuo(puuid) { state.filters.duoPuuid = puuid; state.historyLimit = 20; render(); }

function jumpToMatch(matchId) {
  state.tab = 'history';
  state.historyFilter = 'all';
  state.expandedMatches.add(matchId);
  const games = (state.filters.champId ? periodGames().filter((g) => g.me.champId === state.filters.champId) : periodGames()).slice().reverse();
  const idx = games.findIndex((g) => g.m.id === matchId);
  if (idx >= state.historyLimit) state.historyLimit = idx + 5;
  render();
  requestAnimationFrame(() => {
    document.querySelector(`[data-match-id="${CSS.escape(matchId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function populatePickers() {
  const games = allGames();
  const champs = [...new Set(games.map((g) => g.me.champId))].map((id) => champName(id)).sort();
  $('champList').innerHTML = champs.map((n) => `<option value="${esc(n)}">`).join('');
  const patches = [...new Set(games.map((g) => patchOf(g.m.version)))].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  $('patchSelect').innerHTML = '<option value="">All patches</option>' + patches.map((p) => `<option value="${p}">${p}</option>`).join('');
  $('patchSelect').value = state.filters.patch;
}

async function loadAccount(puuid) {
  const res = await fetch(`/api/matches?puuid=${encodeURIComponent(puuid)}`);
  if (!res.ok) return;
  const data = await res.json();
  state.puuid = puuid;
  state.account = data.account;
  state.matches = data.matches;
  try { localStorage.setItem('puuid', puuid); } catch {}

  $('whoName').textContent = data.account.gameName || 'MAYHEM';
  $('whoTag').textContent = data.account.tagLine ? `#${data.account.tagLine}` : '';
  $('whoTag').hidden = !data.account.tagLine;
  $('syncedAt').textContent = data.syncedAt ? ago(data.syncedAt) : '';

  populatePickers();
  showView();
  render();
}

function showView() {
  const s = state.status;
  const hasData = state.matches.length > 0;
  $('dash').hidden = !hasData;
  $('topFilters').hidden = !hasData;
  $('onboard').hidden = hasData;
  if (!hasData) {
    $('onboard').innerHTML = `
      <h1>ARAM MAYHEM</h1>
      <p>Open League and click <b>Sync</b> to import your matches from the client.</p>`;
  }
  const accs = s.accounts || [];
  $('accountSelect').hidden = accs.length < 2;
  $('accountSelect').innerHTML = accs.map((a) => `<option value="${a.puuid}" ${a.puuid === state.puuid ? 'selected' : ''}>${esc(a.gameName)}#${esc(a.tagLine)}</option>`).join('');
}

async function refreshStatus() {
  state.status = await (await fetch('/api/status')).json();
}

async function importClient() {
  const btn = $('importBtn');
  const label = btn.querySelector('span');
  btn.disabled = true;
  if (label) label.textContent = 'Syncing';
  try {
    const res = await fetch('/api/import-client', { method: 'POST' });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error);
    toast(r.added ? `+${r.added} games (${r.total})` : `Up to date (${r.total})`);
    await refreshStatus();
    await loadAccount(r.puuid);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    if (label) label.textContent = 'Sync';
  }
}

// ---------- settings ----------
const postJson = (url, body = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

async function openSettings() {
  const s = await (await fetch('/api/settings')).json();
  $('startupToggle').checked = s.startup;
  $('dataDir').textContent = s.dataDir;
  const ver = `v${state.status.version}${state.status.commit ? ` (${state.status.commit})` : ''}`;
  $('appVersion').textContent = ver;
  updateSettingsUi();
  $('settingsDialog').showModal();
}

let updateInfo = null;

function updateSettingsUi() {
  const statusEl = $('updateStatus');
  const btn = $('settingsUpdateBtn');
  const topBtn = $('updateBtn');
  if (!state.status?.canUpdate) {
    statusEl.textContent = 'Running from git repo';
    btn.hidden = true;
    topBtn.hidden = true;
    return;
  }
  btn.hidden = false;
  if (!updateInfo) {
    statusEl.textContent = 'Check GitHub for new version';
    btn.textContent = 'Check';
    btn.className = 'btn';
    topBtn.hidden = true;
  } else if (updateInfo.upToDate) {
    statusEl.textContent = `Up to date (${updateInfo.latestSha})`;
    btn.textContent = 'Check';
    btn.className = 'btn';
    topBtn.hidden = true;
  } else {
    statusEl.textContent = `New build ${updateInfo.latestSha}${updateInfo.latestMessage ? `  ${updateInfo.latestMessage}` : ''}`;
    btn.textContent = 'Update';
    btn.className = 'btn update-btn';
    topBtn.hidden = false;
    topBtn.title = `Update to ${updateInfo.latestSha}`;
  }
}

async function checkUpdates(force = false, silent = true) {
  if (!state.status?.canUpdate) return;
  const btn = $('settingsUpdateBtn');
  if (!silent) { btn.disabled = true; btn.textContent = 'Checking'; }
  try {
    const res = await fetch(`/api/update/check${force ? '?force=1' : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Check failed');
    updateInfo = data;
    updateSettingsUi();
    if (!silent) toast(data.upToDate ? 'Already up to date' : `Update ${data.latestSha} ready`);
  } catch (e) {
    if (!silent) toast(e.message, true);
  } finally {
    btn.disabled = false;
    updateSettingsUi();
  }
}

async function runUpdate() {
  const topBtn = $('updateBtn');
  const setBtn = $('settingsUpdateBtn');
  topBtn.disabled = true;
  setBtn.disabled = true;
  const label = topBtn.querySelector('span');
  if (label) label.textContent = 'Updating';
  setBtn.textContent = 'Updating';
  toast('Downloading update...');

  try {
    const res = await postJson('/api/update/apply');
    if (res.error) throw new Error(res.error);
    toast('Restarting with new version...');
    const targetSha = res.sha;
    // Wait for the old server to exit and the restarted server to come back online.
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 25; i++) {
      try {
        const st = await (await fetch('/api/status', { cache: 'no-store' })).json();
        if (st.app === 'mayhem-stats' && (!targetSha || st.commit === targetSha)) {
          location.reload();
          return;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
    location.reload();
  } catch (e) {
    toast(e.message || 'Update failed', true);
    topBtn.disabled = false;
    setBtn.disabled = false;
    if (label) label.textContent = 'Update';
    updateSettingsUi();
  }
}

async function setStartup(on) {
  try {
    const s = await postJson('/api/settings', { startup: on });
    $('startupToggle').checked = s.startup;
    toast(s.startup ? 'Startup enabled' : 'Startup disabled');
  } catch {
    toast('Failed to update startup', true);
  }
}

async function quitApp() {
  await postJson('/api/quit').catch(() => {});
  document.body.innerHTML = `<section class="onboard"><h1>STOPPED</h1><p>You can close this tab.</p></section>`;
}

function initSettings() {
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsClose').addEventListener('click', () => $('settingsDialog').close());
  $('startupToggle').addEventListener('change', (e) => setStartup(e.target.checked));
  $('openDataBtn').addEventListener('click', () => postJson('/api/open-data'));
  $('quitBtn').addEventListener('click', quitApp);
  $('updateBtn').addEventListener('click', runUpdate);
  $('settingsUpdateBtn').addEventListener('click', () => {
    if (updateInfo && !updateInfo.upToDate) runUpdate();
    else checkUpdates(true, false);
  });
  $('welcomeYes').addEventListener('click', () => { $('welcomeDialog').close(); setStartup(true); });
  $('welcomeNo').addEventListener('click', () => { $('welcomeDialog').close(); postJson('/api/settings', { askedStartup: true }); });
}

async function maybeWelcome() {
  if (!state.status.packaged && !state.status.local) return;
  const s = await (await fetch('/api/settings')).json();
  if (!s.askedStartup && !s.startup) $('welcomeDialog').showModal();
}

// ---------- boot ----------
async function boot() {
  initTooltip();
  initSettings();

  $('importBtn').addEventListener('click', importClient);
  $('accountSelect').addEventListener('change', (e) => loadAccount(e.target.value));
  $('patchSelect').addEventListener('change', (e) => { state.filters.patch = e.target.value; render(); });
  $('allChampsLink').addEventListener('click', () => setTab('champions'));

  $('mainTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) setTab(btn.dataset.tab);
  });

  $('periodChips').addEventListener('click', (e) => {
    const p = e.target.dataset?.period;
    if (p) { state.filters.period = p; render(); }
  });

  $('champInput').addEventListener('change', (e) => {
    const q = e.target.value.trim().toLowerCase();
    const hit = Object.entries(state.stat.champById || {}).find(([, c]) => c.name.toLowerCase() === q)
      || Object.entries(state.stat.champById || {}).find(([, c]) => c.name.toLowerCase().startsWith(q));
    if (q && hit) setChamp(+hit[0]);
  });

  $('champView').addEventListener('click', (e) => {
    const v = e.target.dataset?.view;
    if (v) { state.champView = v; render(); }
  });
  $('champMinGames').addEventListener('click', (e) => {
    const m = e.target.dataset?.min;
    if (m) { state.champMinGames = +m; render(); }
  });
  $('champChartSort').addEventListener('click', (e) => {
    const s = e.target.dataset?.csort;
    if (s) { state.champChartSort = s; render(); }
  });

  $('augSearch').addEventListener('input', (e) => {
    state.aug.query = e.target.value; state.aug.showAll = false; render();
  });
  $('augRarityFilter').addEventListener('click', (e) => {
    const r = e.target.dataset?.rarity;
    if (r) { state.aug.rarity = r; state.aug.showAll = false; render(); }
  });
  $('augMinPicks').addEventListener('click', (e) => {
    const m = e.target.dataset?.amin;
    if (m) { state.aug.minPicks = +m; state.aug.showAll = false; render(); }
  });
  $('augSort').addEventListener('change', (e) => { state.aug.sort = e.target.value; render(); });
  $('augMoreBtn').addEventListener('click', () => { state.aug.showAll = true; render(); });

  $('alliesMode').addEventListener('click', (e) => {
    const m = e.target.dataset?.mode;
    if (m) { state.matchupMode.allies = m; render(); }
  });
  $('enemiesMode').addEventListener('click', (e) => {
    const m = e.target.dataset?.mode;
    if (m) { state.matchupMode.enemies = m; render(); }
  });

  $('historyFilter').addEventListener('click', (e) => {
    const f = e.target.dataset?.hfilter;
    if (f) { state.historyFilter = f; state.historyLimit = 20; render(); }
  });
  $('moreBtn').addEventListener('click', () => { state.historyLimit += 20; render(); });

  await refreshStatus();
  try { state.stat = await (await fetch('/api/static')).json(); } catch { toast('Offline mode', true); }

  let saved = null;
  try { saved = localStorage.getItem('puuid'); } catch {}
  const accs = state.status.accounts || [];
  const pick = accs.find((a) => a.puuid === saved) || accs[0];
  if (pick) await loadAccount(pick.puuid);
  else showView();
  maybeWelcome();
  checkUpdates(false, true);
}

boot();
