// Counter test: real opponents scout your team and change theirs. The most used teams each get a short Evolve run in which
// the only opponent is your team, so every change they keep is one that beats you. Then the win rate of your team against
// the original version of each team is compared with its win rate against the adapted one, on games the search never saw.
// A team that only works because nobody prepared for it shows up as a large drop.
(function () {
  'use strict';

  // k = how many of the most used teams adapt, adapt = games each team spends searching for changes,
  // val = games per copy of your team in the final comparison (COPIES copies, so val * COPIES games per side)
  const COPIES = 8;
  const BUDGETS = {
    tiny: { label: 'Tiny', k: 1, adapt: 300, val: 4, hidden: true, note: 'for testing' },
    quick: { label: 'Quick', k: 3, adapt: 1200, val: 32, note: 'a first look: three teams adapt a little' },
    standard: { label: 'Standard', k: 4, adapt: 2000, val: 32, note: 'four teams adapt, recommended' },
    thorough: { label: 'Thorough', k: 6, adapt: 3200, val: 40, note: 'six teams adapt for longer' },
  };
  const fieldWeights = (rows) => { const w = rows.map(r => Math.pow(r.uses || 1, 0.75)); const s = w.reduce((a, b) => a + b, 0) || 1; return w.map(x => x / s); };
  const pts = (x) => (x >= 0 ? '+' : '\u2212') + Math.abs(x * 100).toFixed(1);

  function estimateGames(budget, fieldSize) {
    const b = BUDGETS[budget] || BUDGETS.quick; const k = Math.min(b.k, fieldSize || b.k);
    return k * (b.adapt + COPIES * b.val * 2);
  }

  // the summary of all rows: how many points of win rate the team gives up when the top teams adapt
  function aggregate(rows) {
    const w = fieldWeights(rows); let drop = 0, v = 0, before = 0, after = 0;
    rows.forEach((r, i) => { drop += w[i] * r.drop; v += w[i] * w[i] * r.se * r.se; before += w[i] * r.before; after += w[i] * r.after; });
    const se = Math.sqrt(v); const lo = drop - 1.96 * se, hi = drop + 1.96 * se;
    let verdict, headline;
    if (lo > 0.02) {
      verdict = 'exposed';
      headline = `Your team gives up ${(drop * 100).toFixed(1)} points of win rate when the most used teams adapt to it (95% range ${pts(lo).replace('+', '')} to ${pts(hi).replace('+', '')}). Opponents who prepare for it do better than the standard builds, so some of its results depend on nobody having scouted it.`;
    } else if (hi < 0.03) {
      verdict = 'robust';
      headline = `No sign of a counter. After adapting, the most used teams do ${(Math.abs(drop) * 100).toFixed(1)} points ${drop >= 0 ? 'better' : 'worse'} against you (95% range ${pts(lo)} to ${pts(hi)}), within what chance gives.`;
    } else {
      verdict = 'unclear';
      headline = `Unclear. The adapted teams do ${pts(drop)} points better against you (95% range ${pts(lo)} to ${pts(hi)}). A deeper run would narrow that.`;
    }
    return { drop, se, lo, hi, before, after, verdict, headline };
  }

  // Runs the test. opts: { field, pool, meta, budget, seed, onProgress(p) }. Rejects with Error('cancelled') if the pool is cancelled.
  async function run(team, opts) {
    opts = opts || {};
    const field = opts.field || [], pool = opts.pool, meta = opts.meta || {};
    if (!pool || !field.length) throw new Error('There is no field of teams to play against.');
    if (!globalThis.Evolve) throw new Error('The Evolve code has not loaded.');
    const b = BUDGETS[opts.budget] || BUDGETS.quick;
    const order = field.map((_, j) => j).sort((x, y) => (field[y].uses || 0) - (field[x].uses || 0)).slice(0, b.k);
    const seedBase = opts.seed || 63000;
    const state = { done: 0, total: estimateGames(opts.budget, field.length), t0: Date.now(), stage: 'Starting', who: '' };
    const report = (extra) => {
      if (!opts.onProgress) return;
      const gps = pool.lastGps(); const total = Math.max(state.total, state.done + 1);
      opts.onProgress(Object.assign({ stage: state.stage, doneGames: state.done, totalGames: total, gps, eta: PoolKit.etaRange(Math.max(0, total - state.done), gps, pool.meter.games > 40), elapsed: (Date.now() - state.t0) / 1000 }, extra || {}));
    };
    pool.cancelled = false; // a cancel left over from an earlier run must not stop this one
    // a cancel that lands between two runs of games is still honoured
    const guarded = { beginRun: () => pool.beginRun(), lastGps: () => pool.lastGps(), get meter() { return pool.meter; }, run: (jobs, cb) => (pool.cancelled ? Promise.reject(new Error('cancelled')) : pool.run(jobs, cb)) };
    const mine = Array.from({ length: COPIES }, () => ({ uses: 1, names: ['Your team'], team: Core.clone(team) }));
    const rows = [];
    for (let n = 0; n < order.length; n++) {
      const j = order[n], o = field[j];
      const label = (o.names && o.names.length ? o.names.slice(0, 3).join(', ') : 'Team ' + (j + 1));
      state.stage = `Team ${n + 1} of ${order.length} adapting (${label})`; report();
      const cfg = {
        keep: o.team.map(() => false), lock: o.team.map(() => ({})), allow: o.team.map(() => ({ item: true, moves: true, ability: true, spread: true })),
        allowSwap: true, allowSwapAny: false, starIndex: -1, share: 0.35, budget: 'tiny', budgetGames: b.adapt, valGames: b.val, swapFreshGames: 12, seed: seedBase + j * 7919,
      };
      const base = state.done; let lastSpent = 0;
      const out = await Evolve.evolveTeam(Core.clone(o.team), cfg, {
        pool: guarded, field: mine, meta,
        onProgress: (p) => { lastSpent = p.spent; state.done = base + p.spent; state.stage = `Team ${n + 1} of ${order.length} adapting (${label})` + (p.stage === 'validate' ? ': checking on fresh games' : ''); report(); },
      });
      state.done = base + Math.max(lastSpent, out.games || 0);
      state.total = Math.max(state.total, state.done) ;
      // the opponent's win rate against your team, original then adapted (same fresh seeds); yours is the rest
      const v = out.validation;
      // the error bar from the validation uses raw rates, which collapses to zero at 0% or 100%: shrink them a little first
      const nn = v.gamesPerSide, sh = (p) => (p * nn + 1) / (nn + 2), pa = sh(v.origWR), pb = sh(v.evoWR);
      const se = Math.sqrt((pa * (1 - pa) + pb * (1 - pb)) / nn), dd = v.evoWR - v.origWR;
      rows.push({
        j, uses: o.uses || 1, label, names: (o.names || []).slice(), adapted: Core.clone(out.evolved), original: Core.clone(o.team),
        changes: (out.accepted || []).map(a => ({ desc: a.desc, kind: a.kind })),
        before: 1 - v.origWR, after: 1 - v.evoWR, drop: dd, se, z: dd / se, n: nn,
        verdict: (dd >= 0.03 && dd / se >= 1.96) ? 'counter' : (out.changed ? 'small' : 'none'),
      });
    }
    state.stage = 'Done'; state.total = state.done; report();
    const agg = aggregate(rows);
    return { v: 1, at: Date.now(), seconds: (Date.now() - state.t0) / 1000, budget: BUDGETS[opts.budget] ? opts.budget : 'quick', games: state.done, rows, summary: agg };
  }

  globalThis.League = { BUDGETS, COPIES, run, aggregate, estimateGames, pts };
})();
