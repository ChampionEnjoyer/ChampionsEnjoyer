// Evaluate a team against the meta field: screens all 15 picks per opponent, builds a pick plan that respects the
// star Pokémon's minimum share, then re-plays the chosen picks on fresh games to give unbiased numbers.
(function () {
  'use strict';
  const { Pool } = globalThis.PoolKit;
  const BUDGETS = {
    quick: { label: 'Quick', g1: 2, g2: 8, note: 'a first read, ±7 points' },
    standard: { label: 'Standard', g1: 4, g2: 12, note: 'good for most teams, ±5 points' },
    thorough: { label: 'Thorough', g1: 8, g2: 24, note: 'tightest numbers, ±3 points' },
  };
  const fieldWeights = (field) => { const w = field.map(t => Math.pow(t.uses, 0.75)); const s = w.reduce((a, b) => a + b, 0); return w.map(x => x / s); };
  function estimateGames(budget, nField, hasStar) {
    const b = BUDGETS[budget] || BUDGETS.standard;
    const p1 = 15 * nField * b.g1;
    const p2 = nField * (hasStar ? 3.2 : 2.7) * b.g2;
    return { phase1: p1, phase2: Math.round(p2), total: Math.round(p1 + p2) };
  }
  const pickKey = (p) => p.join('');

  // team: array of 6 sets. opts: {field, budget, starIndex, share, seed, pool, onProgress({phase, done, total, gps, eta}), resume: {results}, onCheckpoint(results)}
  async function evaluateTeam(team, opts) {
    const { field, pool } = opts;
    const b = BUDGETS[opts.budget] || BUDGETS.standard;
    const picks = Core.combos4(team.length);
    const ids = team.map(s => Core.speciesId(s));
    const W = fieldWeights(field);
    const star = opts.starIndex == null ? -1 : opts.starIndex;
    const share = star >= 0 ? (opts.share == null ? 0.35 : opts.share) : 0;
    const seedBase = opts.seed || 41000;
    const hasEvalStats = typeof globalThis.EvalStats !== 'undefined' && !!globalThis.EvalStats;
    const hasEvolveCfg = typeof globalThis.EvolveConfig !== 'undefined' && !!globalThis.EvolveConfig;
    const t0 = Date.now();
    const results = Object.assign({}, opts.resume && opts.resume.results || {});
    const est = estimateGames(opts.budget, field.length, star >= 0);
    let doneGames = 0; for (const k in results) doneGames += results[k].n;
    pool.beginRun();
    const prog = (phase) => {
      if (!opts.onProgress) return;
      const gps = pool.lastGps();
      const remaining = Math.max(0, est.total - doneGames);
      opts.onProgress({ phase, doneGames, totalGames: est.total, gps, eta: PoolKit.etaRange(remaining, gps, pool.meter.games > 40), elapsed: (Date.now() - t0) / 1000 });
    };
    const onRes = (r) => { results[r.id] = r; doneGames += r.n; prog(currentPhase); if (opts.onCheckpoint) opts.onCheckpoint(results); };
    let currentPhase = 1;

    // ---- phase 1: screen every pick vs every opponent
    const jobs1 = [];
    picks.forEach((p, pi) => field.forEach((f, j) => {
      const id = `s|${pi}|${j}`; if (results[id]) return;
      jobs1.push({ id, A: team, B: f.team, n: b.g1, seed: seedBase + j * 1000, mustA: p.map(i => ids[i]) });
    }));
    prog(1);
    await pool.run(jobs1, onRes);
    const V = picks.map((_, pi) => field.map((_, j) => Core.shrink(results[`s|${pi}|${j}`])));
    const plan = Core.planFromMatrix(V, W, picks, star, share);

    // ---- phase 2: confirm the chosen picks on fresh seeds
    currentPhase = 2;
    const need = new Set();
    const fixedAvg = picks.map((_, pi) => V[pi].reduce((a, v, j) => a + W[j] * v, 0));
    const fixedBest = fixedAvg.indexOf(Math.max(...fixedAvg));
    // with a star, the best fixed four must also respect the star share, so use the best four that contains the star
    let fixedPick = fixedBest;
    if (star >= 0 && share > 0) { let bv = -1; picks.forEach((p, pi) => { if (p.includes(star) && fixedAvg[pi] > bv) { bv = fixedAvg[pi]; fixedPick = pi; } }); }
    const jobs2 = [];
    const seed2 = seedBase + 500000;
    const addConf = (pi, j) => { const id = `c|${pi}|${j}`; if (need.has(id)) return; need.add(id); if (!results[id]) jobs2.push({ id, A: team, B: field[j].team, n: b.g2, seed: seed2 + j * 1000, mustA: picks[pi].map(i => ids[i]) }); };
    plan.rows.forEach(r => { addConf(r.best, r.j); if (r.mix > 0) addConf(r.bestStar, r.j); addConf(fixedPick, r.j); });
    field.forEach((f, j) => { const id = `b|${j}`; if (results[id] && hasEvalStats && !Array.isArray(results[id].summaries)) { doneGames -= results[id].n || 0; delete results[id]; } if (!results[id]) jobs2.push({ id, A: team, B: f.team, n: b.g2, seed: seed2 + j * 1000, track: hasEvalStats }); });
    est.total = doneGames + jobs2.reduce((a, j) => a + j.n, 0); // exact now
    prog(2);
    await pool.run(jobs2, onRes);

    // ---- assemble
    const conf = (pi, j) => results[`c|${pi}|${j}`];
    const tracker = hasEvalStats ? globalThis.EvalStats.createTracker(team) : null;
    let planWR = 0, planVar = 0, baseWR = 0, baseVar = 0, fixWR = 0, fixVar = 0;
    const rows = plan.rows.map(r => {
      const j = r.j; const c1 = conf(r.best, j); const w1 = Core.winrate(c1);
      let wr = w1, n = c1.n, lead = topLead(c1.leadsA, ids, team);
      let alt = null;
      if (r.mix > 0) { const c2 = conf(r.bestStar, j); const w2 = Core.winrate(c2); wr = (1 - r.mix) * w1 + r.mix * w2; alt = { pick: r.bestStar, wr: w2, n: c2.n, lead: topLead(c2.leadsA, ids, team) }; }
      const bs = results[`b|${j}`]; const bwr = Core.winrate(bs); const cf = conf(fixedPick, j); const fwr = Core.winrate(cf);
      if (tracker && bs && Array.isArray(bs.summaries)) {
        for (const gs of bs.summaries) globalThis.EvalStats.recordGame(tracker, gs);
      }
      planWR += W[j] * wr; planVar += W[j] * W[j] * wr * (1 - wr) / Math.max(1, n);
      baseWR += W[j] * bwr; baseVar += W[j] * W[j] * bwr * (1 - bwr) / Math.max(1, bs.n);
      fixWR += W[j] * fwr; fixVar += W[j] * W[j] * fwr * (1 - fwr) / Math.max(1, cf.n);
      return { j, best: r.best, second: r.second, bestStar: r.bestStar, mix: r.mix, wr, n, lead, alt, screen: V[r.best][j], screen2: r.second >= 0 ? V[r.second][j] : null, baseline: bwr, fixed: fwr };
    });
    const marg = Core.marginals(V, W, picks, team.length);
    let evalSummary = null;
    if (tracker) {
      evalSummary = globalThis.EvalStats.summarize(tracker);
      const eCfg = (opts && opts.evolveConfig) || (hasEvolveCfg ? globalThis.EvolveConfig.DEFAULT_CONFIG : {});
      const starCfg = star >= 0 && team[star] ? { species: [team[star].species], minBringRate: share } : (eCfg.star || { species: [], minBringRate: 0.5 });
      evalSummary.starCheck = globalThis.EvalStats.passesStarRule(evalSummary, starCfg);
      evalSummary.score = globalThis.EvalStats.scoreWithStarPenalty(evalSummary, starCfg);
    }
    return {
      v: 1, at: Date.now(), seconds: (Date.now() - t0) / 1000, budget: opts.budget, games: doneGames,
      picks, W, star, share, field: field.map(f => f.names || f.team.map(s => s.species)), fieldUses: field.map(f => f.uses),
      V: V.map(r => r.map(x => Math.round(x * 1000) / 1000)), rows,
      planWR, planSE: Math.sqrt(planVar), baseWR, baseSE: Math.sqrt(baseVar), fixedWR: fixWR, fixedSE: Math.sqrt(fixVar), fixedPick,
      starShare: plan.starShare, feasible: plan.feasible, marginals: marg, hasLeads: true, evalSummary,
    };
  }
  function topLead(leads, ids, team) {
    let best = null, bn = 0;
    for (const k in (leads || {})) if (leads[k] > bn) { bn = leads[k]; best = k; }
    if (!best) return null;
    const idx = best.split('|').map(id => ids.indexOf(id)).filter(i => i >= 0);
    return { idx, share: bn };
  }
  globalThis.Evaluate = { evaluateTeam, estimateGames, BUDGETS, fieldWeights };
})();
