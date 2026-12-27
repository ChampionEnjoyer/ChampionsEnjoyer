// Rigorous tournament search. Builds a population of legal variants of your team (respecting locks and the star),
// then runs repeated epochs of successive halving: a cheap screen, two wider rounds against the whole field, and a final
// round with head-to-head games between the finalists. The best team is carried into the next epoch as the parent of new
// variants. At the end the champion is compared with your original on games that were never used to choose it.
(function () {
  'use strict';
  const BUDGETS = {
    tiny: { label: 'Test', N: 10, epochs: 1, finalists: 3, g0: 1, g1: 2, g2: 3, g3: 4, h2h: 4, val: 4, off: 4, note: 'for testing only' },
    sprint: { label: 'Meta sprint', top: 12, N: 32, epochs: 3, finalists: 4, g0: 2, g1: 3, g2: 6, g3: 10, h2h: 10, val: 24, off: 3, note: 'about 8,000 games against the 12 most-played meta teams; a fast first read' },
    focused: { label: 'Focused', top: 25, N: 36, epochs: 3, finalists: 5, g0: 2, g1: 3, g2: 6, g3: 10, h2h: 14, val: 24, off: 5, note: 'about 16,000 games against the whole field' },
    rigorous: { label: 'Rigorous', N: 64, epochs: 5, finalists: 6, g0: 2, g1: 4, g2: 8, g3: 20, h2h: 30, val: 40, off: 12, note: 'about 60,000 games, an hour or more on a phone' },
    // no longer offered; kept so runs saved earlier still read correctly
    exhaustive: { label: 'Exhaustive', hidden: true, N: 96, epochs: 12, finalists: 8, g0: 2, g1: 4, g2: 8, g3: 24, h2h: 30, val: 64, off: 16, note: 'about 200,000 games' },
  };
  // the most-played teams first, cut to the budget's field size
  const fieldFor = (field, b) => b.top && field.length > b.top ? field.slice().sort((a, c) => (c.uses || 0) - (a.uses || 0)).slice(0, b.top) : field;
  const OFF_TEAMS = 8;
  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const sig = (team) => team.map(s => [s.species, s.item, s.ability, s.nature, Core.STATS.map(k => s.evs[k] || 0).join('.'), s.moves.slice().sort().join(',')].join('/')).join('#');
  const tick = () => new Promise(r => setTimeout(r, 0));
  const wmean = (vals, W) => { let s = 0, ws = 0; vals.forEach((v, k) => { s += W[k] * v; ws += W[k]; }); return s / ws; };

  function epochCost(b, F) {
    const n1 = Math.ceil(b.N / 2), n2 = Math.ceil(b.N / 4), M = b.finalists;
    return b.N * Math.min(12, F) * b.g0 + n1 * F * b.g1 + n2 * F * b.g2 + M * F * b.g3 + (M * (M - 1) / 2) * b.h2h + OFF_TEAMS * b.off;
  }
  function estimateGames(budget, F) {
    const b = BUDGETS[budget] || BUDGETS.rigorous; F = b.top ? Math.min(F, b.top) : F;
    const validation = F * b.val * 2 + b.h2h * 2 + OFF_TEAMS * b.off * 2;
    return { search: epochCost(b, F) * b.epochs, validation, total: epochCost(b, F) * b.epochs + validation };
  }

  const KIND_W = { move: 4, item: 3, spread: 1.5, ability: 0.6, mon: 2 };
  function pickNeighbour(list, rng) {
    const by = {}; list.forEach(n => (by[n.kind] = by[n.kind] || []).push(n));
    const kinds = Object.keys(by); let tot = kinds.reduce((a, k) => a + (KIND_W[k] || 1), 0); let r = rng() * tot, kind = kinds[0];
    for (const k of kinds) { r -= (KIND_W[k] || 1); if (r <= 0) { kind = k; break; } }
    const arr = by[kind]; return arr[Math.floor(rng() * arr.length)];
  }
  // a variant of `base` made of 1 to 3 legal one-step changes
  function mutate(base, cfg, meta, rng, seen) {
    for (let attempt = 0; attempt < 6; attempt++) {
      let cur = base; const steps = 1 + Math.floor(rng() * 3); const descs = [];
      for (let s = 0; s < steps; s++) {
        const nb = Evolve.neighbours(cur, Object.assign({}, cfg, { allowSwapAny: false }), meta, { rng, bulkBias: 0.65 }).filter(n => !Core.validate(n.team).length);
        if (!nb.length) break;
        const pick = pickNeighbour(nb, rng); cur = pick.team; descs.push(pick.desc);
      }
      if (cur === base) continue;
      const sg = sig(cur); if (seen.has(sg)) continue;
      seen.add(sg); return { team: cur, sig: sg, desc: descs.join(' + ') };
    }
    return null;
  }
  function describeDiff(a, b) {
    const out = [];
    b.forEach((s, i) => {
      const o = a[i];
      if (!o || o.species !== s.species) { out.push(`Swap ${o ? o.species : 'slot ' + (i + 1)} → ${s.species}`); return; }
      if (o.item !== s.item) out.push(`${s.species}: ${o.item || 'no item'} → ${s.item || 'no item'}`);
      if (o.ability !== s.ability) out.push(`${s.species}: ability ${o.ability} → ${s.ability}`);
      const sp = (x) => Core.STATS.map(k => x.evs[k] || 0).join('/');
      if (o.nature !== s.nature || sp(o) !== sp(s)) out.push(`${s.species}: spread ${o.nature} ${sp(o)} → ${s.nature} ${sp(s)}`);
      const rem = o.moves.filter(m => !s.moves.includes(m)), add = s.moves.filter(m => !o.moves.includes(m));
      rem.forEach((m, k) => out.push(`${s.species}: ${m} → ${add[k] || 'none'}`));
    });
    return out;
  }

  // cfg: same shape as Evolve ({keep, lock, allow, allowSwap, starIndex}), plus budget and seed
  async function runTournament(team0, cfg, ctx) {
    const { pool, meta } = ctx;
    const b = BUDGETS[cfg.budget] || BUDGETS.rigorous;
    const field = fieldFor(ctx.field, b);
    const F = field.length; const W = Evaluate.fieldWeights(field); const allIdx = field.map((_, j) => j);
    const starId = cfg.starIndex != null && cfg.starIndex >= 0 ? Core.speciesId(team0[cfg.starIndex]) : null;
    const seedBase = cfg.seed || 123000;
    const est = estimateGames(cfg.budget, F);
    const offField = Core.offMetaField(OFF_TEAMS, seedBase + 5, meta.library, meta.usage);
    const R = ctx.resume;
    let inc = Core.clone(R ? R.inc : team0);
    let parents = R ? R.parents.map(Core.clone) : [Core.clone(team0)];
    let spent = R ? R.spent : 0, epoch = R ? R.epoch : 0;
    const history = R ? R.history.slice() : [];
    let offOrig = R ? R.offOrig : null;
    const board = R ? R.board.slice() : [];
    const seen = new Set([sig(team0)]); if (R) (R.seen || []).forEach(x => seen.add(x));
    const t0 = Date.now(); pool.beginRun();
    let stage = 'start';
    const report = () => {
      if (!ctx.onProgress) return;
      const gps = pool.lastGps(); const remaining = Math.max(0, est.total - spent);
      ctx.onProgress({ stage, gen: epoch, epochs: b.epochs, spent, totalGames: est.total, gps, eta: PoolKit.etaRange(remaining, gps, pool.meter.games > 40), elapsed: (Date.now() - t0) / 1000, accepted: [], tried: board.length, incumbent: inc, history });
    };
    const onRes = (r) => { spent += r.n; report(); };

    // per-team winrates against a set of opponent indices; all teams share the same seeds (common random numbers)
    async function scoreVs(teams, opps, g, seed, label) {
      const jobs = [];
      teams.forEach((t, ti) => opps.forEach(j => jobs.push({ id: `${label}|${ti}|${j}`, A: t, B: field[j].team, n: g, seed: seed + j * 1000, mustA: starId ? [starId] : null })));
      const res = await pool.run(jobs, onRes);
      return teams.map((_, ti) => opps.map(j => Core.winrate(res[`${label}|${ti}|${j}`])));
    }
    async function offScore(team, g, seed) {
      const jobs = offField.map((f, j) => ({ id: `o|${j}`, A: team, B: f.team, n: g, seed: seed + j * 1000, mustA: starId ? [starId] : null }));
      const res = await pool.run(jobs, onRes);
      return offField.reduce((a, _, j) => a + Core.winrate(res[`o|${j}`]), 0) / offField.length;
    }

    // the original's off-meta baseline, once
    if (offOrig == null) { stage = 'baseline'; report(); offOrig = await offScore(team0, b.off, seedBase + 7000000); }

    while (epoch < b.epochs) {
      epoch++;
      const rng = mulberry(seedBase + epoch * 7919);
      // ---- population
      stage = 'population'; report();
      const pop = []; const popSeen = new Set(); const addPop = (t, desc) => { const sg = sig(t); if (popSeen.has(sg)) return; popSeen.add(sg); pop.push({ team: t, desc }); };
      addPop(inc, 'current champion');
      if (epoch === 1) addPop(team0, 'your team');
      let tries = 0;
      while (pop.length < b.N && tries++ < b.N * 6) {
        const parent = epoch === 1 ? team0 : parents[Math.floor(rng() * parents.length)];
        const m = mutate(parent, cfg, meta, rng, seen);
        if (m) addPop(m.team, m.desc);
        if (tries % 6 === 0) await tick();
      }
      // ---- round 0: cheap screen on a usage-weighted subset
      stage = 'round 0 · screening ' + pop.length + ' variants'; report();
      const subset = []; { const w = W.slice(); const idx = allIdx.slice(); while (subset.length < Math.min(12, F)) { const tot = idx.reduce((a, i) => a + w[i], 0); let r = rng() * tot, pick = idx[0]; for (const i of idx) { r -= w[i]; if (r <= 0) { pick = i; break; } } subset.push(pick); idx.splice(idx.indexOf(pick), 1); } }
      const baseSeed = seedBase + epoch * 1000000;
      const s0 = await scoreVs(pop.map(p => p.team), subset, b.g0, baseSeed, 'r0');
      const sub = subset.map(j => W[j]);
      let ranked = pop.map((p, i) => ({ p, s: wmean(s0[i], sub) })).sort((a, b2) => b2.s - a.s);
      // ---- round 1: top half against the whole field
      let survivors = ranked.slice(0, Math.ceil(pop.length / 2));
      if (!survivors.some(x => x.p.team === inc)) survivors.push(ranked.find(x => x.p.team === inc));
      stage = 'round 1 · ' + survivors.length + ' variants vs the field'; report();
      const s1 = await scoreVs(survivors.map(x => x.p.team), allIdx, b.g1, baseSeed + 100000, 'r1');
      survivors = survivors.map((x, i) => ({ p: x.p, s: wmean(s1[i], W) })).sort((a, b2) => b2.s - a.s);
      // ---- round 2: top quarter, more games
      let r2 = survivors.slice(0, Math.ceil(pop.length / 4));
      if (!r2.some(x => x.p.team === inc)) { const f = survivors.find(x => x.p.team === inc); if (f) r2.push(f); }
      stage = 'round 2 · ' + r2.length + ' variants, more games'; report();
      const s2 = await scoreVs(r2.map(x => x.p.team), allIdx, b.g2, baseSeed + 200000, 'r2');
      r2 = r2.map((x, i) => ({ p: x.p, s: wmean(s2[i], W) })).sort((a, b2) => b2.s - a.s);
      // ---- round 3: finalists, field games and head-to-head
      let fin = r2.slice(0, b.finalists);
      if (!fin.some(x => x.p.team === inc)) { const f = r2.find(x => x.p.team === inc); if (f) { fin.pop(); fin.push(f); } }
      stage = 'finals · ' + fin.length + ' teams'; report();
      const s3 = await scoreVs(fin.map(x => x.p.team), allIdx, b.g3, baseSeed + 300000, 'r3');
      const h2hJobs = []; for (let i = 0; i < fin.length; i++) for (let j = i + 1; j < fin.length; j++) h2hJobs.push({ id: `h|${i}|${j}`, A: fin[i].p.team, B: fin[j].p.team, n: b.h2h, seed: baseSeed + 400000 + i * 100 + j, mustA: starId ? [starId] : null, mustB: starId ? [starId] : null });
      const hr = await pool.run(h2hJobs, onRes);
      const h2h = fin.map(() => ({ w: 0, n: 0 }));
      h2hJobs.forEach(j => { const [, i, k] = j.id.split('|').map(Number); const r = hr[j.id]; h2h[i].w += r.a + 0.5 * r.t; h2h[i].n += r.n; h2h[k].w += r.b + 0.5 * r.t; h2h[k].n += r.n; });
      const scored = fin.map((x, i) => { const field3 = wmean(s3[i], W); const hh = h2h[i].n ? h2h[i].w / h2h[i].n : 0.5; return { p: x.p, field: field3, h2h: hh, score: 0.7 * field3 + 0.3 * hh }; }).sort((a, b2) => b2.score - a.score);
      const incRow = scored.find(x => x.p.team === inc) || scored[0];
      const champ = scored[0];
      if (champ.p.team !== inc && champ.score >= incRow.score + 0.01) { inc = Core.clone(champ.p.team); }
      parents = scored.slice(0, 4).map(x => Core.clone(x.p.team));
      if (!parents.some(t => sig(t) === sig(inc))) parents[parents.length - 1] = Core.clone(inc);
      scored.forEach((x, i) => board.push({ epoch, rank: i + 1, desc: x.p.desc, field: x.field, h2h: x.h2h, sig: sig(x.p.team) }));
      // off-meta check for the current champion, and a history point
      stage = 'off-meta check'; report();
      const off = await offScore(inc, b.off, seedBase + 8000000 + epoch * 10000);
      const incNow = scored.find(x => sig(x.p.team) === sig(inc)) || champ;
      history.push({ epoch, games: spent, meta: incNow.field, off, changed: sig(inc) !== sig(team0) });
      if (ctx.onCheckpoint) ctx.onCheckpoint({ epoch, inc, parents, spent, history, offOrig, board: board.slice(-60), seen: Array.from(seen).slice(-400) });
      report();
      await tick();
    }

    // ---- validation on seeds that were never used to choose anything
    stage = 'validating on fresh games'; report();
    const changed = sig(inc) !== sig(team0);
    const vs = await scoreVs([team0, inc], allIdx, b.val, seedBase + 90000000, 'v');
    const a = vs[0], c = vs[1];
    const d = a.map((_, k) => c[k] - a[k]); const diff = wmean(d, W);
    let v = 0; allIdx.forEach((j, k) => { v += W[j] * W[j] * (a[k] * (1 - a[k]) + c[k] * (1 - c[k])) / b.val; });
    const se = Math.sqrt(v);
    const hj = [{ id: 'vh', A: inc, B: team0, n: b.h2h * 2, seed: seedBase + 95000000, mustA: starId ? [starId] : null, mustB: starId ? [starId] : null }];
    const hv = (await pool.run(hj, onRes)).vh;
    const offEvo = changed ? await offScore(inc, b.off * 2, seedBase + 96000000) : offOrig;
    const offOrig2 = changed ? await offScore(team0, b.off * 2, seedBase + 96000000) : offOrig;
    const accepted = describeDiff(team0, inc).map((desc, i) => ({ gen: 0, desc, kind: 'tournament', diff: null, z: null }));
    return {
      mode: 'tournament', evolved: inc, original: team0, changed, accepted, tried: [], board: board.slice(-40), history, gens: epoch, games: spent, seconds: (Date.now() - t0) / 1000,
      offMeta: { orig: offOrig2, evo: offEvo },
      h2hVsOriginal: { evoWins: hv.a + 0.5 * hv.t, n: hv.n, rate: (hv.a + 0.5 * hv.t) / hv.n },
      validation: { origWR: wmean(a, W), evoWR: wmean(c, W), diff, se, z: diff / (se || 1), gamesPerSide: allIdx.length * b.val },
    };
  }

  globalThis.Tournament = { runTournament, estimateGames, BUDGETS, describeDiff, sig };
})();
