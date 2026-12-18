// Team evolution: tries small, legal changes (items, moves, spreads, abilities, Pokémon swaps), keeps only changes that
// beat the current team on fresh paired games, then validates the final team against the original on new seeds.
(function () {
  'use strict';
  const BUDGET_GAMES = { tiny: 600, quick: 5000, standard: 16000, thorough: 40000 };
  const UTILITY = ['Protect', 'Fake Out', 'Follow Me', 'Rage Powder', 'Tailwind', 'Helping Hand', 'Icy Wind', 'Snarl', 'Parting Shot', 'Wide Guard', 'Quick Guard', 'Trick Room', 'Taunt', 'Encore', 'Haze', 'Will-O-Wisp', 'Thunder Wave', 'Spore', 'Light Screen', 'Reflect', 'Aurora Veil', 'U-turn', 'Volt Switch', 'Knock Off', 'Sucker Punch', 'Extreme Speed', 'Close Combat', 'Earthquake', 'Rock Slide', 'Dazzling Gleam', 'Heat Wave', 'Muddy Water', 'Discharge', 'Make It Rain', 'Shadow Ball', 'Dark Pulse', 'Flash Cannon', 'Ice Beam', 'Blizzard', 'Surf', 'Hyper Voice', 'Protect'];
  const BERRY = { Fire: 'Occa Berry', Water: 'Passho Berry', Electric: 'Wacan Berry', Grass: 'Rindo Berry', Ice: 'Yache Berry', Fighting: 'Chople Berry', Poison: 'Kebia Berry', Ground: 'Shuca Berry', Flying: 'Coba Berry', Psychic: 'Payapa Berry', Bug: 'Tanga Berry', Rock: 'Charti Berry', Ghost: 'Kasib Berry', Dragon: 'Haban Berry', Dark: 'Colbur Berry', Steel: 'Babiri Berry', Fairy: 'Roseli Berry', Normal: 'Chilan Berry' };
  const GENERIC_ITEMS = ['Sitrus Berry', 'Leftovers', 'Life Orb', 'Focus Sash', 'Assault Vest', 'Choice Scarf', 'Choice Band', 'Choice Specs', 'Lum Berry', 'Mental Herb', 'Rocky Helmet', 'Wide Lens', 'Expert Belt', 'Weakness Policy', 'Safety Goggles'];

  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const parseStat = (arr) => (arr || []).map(x => String(x).replace(/\s+\d+(\.\d+)?%?$/, '')).filter(Boolean);
  const SP = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };

  function presets(sp) {
    const phys = sp.b[1] >= sp.b[3];
    const off = phys ? 'atk' : 'spa', defn = phys ? 'def' : 'spd', nat = phys ? ['Jolly', 'Adamant', 'Adamant'] : ['Timid', 'Modest', 'Modest'];
    return [
      { label: 'Fast attacker', nature: nat[0], evs: Object.assign({}, SP, { hp: 2, [off]: 32, spe: 32 }) },
      { label: 'Bulky attacker', nature: nat[1], evs: Object.assign({}, SP, { hp: 32, [off]: 32, [defn]: 2 }) },
      { label: 'Balanced', nature: nat[2], evs: Object.assign({}, SP, { hp: 18, [off]: 32, spe: 16 }) },
      { label: 'Support bulk', nature: phys ? 'Impish' : 'Calm', evs: Object.assign({}, SP, { hp: 32, def: 17, spd: 17 }) },
    ];
  }
  const sig = (team) => team.map(s => [s.species, s.item, s.ability, s.nature, Core.STATS.map(k => s.evs[k] || 0).join('.'), s.moves.slice().sort().join(',')].join('/')).join('#');

  function moveScore(name, sp) {
    const m = Core.dex().moves.get(name); if (!m.exists) return -1;
    if (m.category === 'Status') return UTILITY.includes(m.name) ? 40 : 0;
    const stab = sp.t.includes(m.type) ? 1.5 : 1;
    const spread = m.target === 'allAdjacentFoes' ? 1.3 : 1;
    return m.basePower * (m.accuracy === true ? 1 : m.accuracy / 100) * stab * spread;
  }

  // all one-change neighbours of `team` that respect the locks; each: {kind, desc, team}
  function neighbours(team, cfg, meta) {
    const out = []; const L = Core.LEGAL; const items = new Set(L.items.map(i => i.n));
    const used = new Set(team.map(s => s.item));
    const teamWeak = Core.typeAnalysis(team, null).summary.filter(s => s.weak >= 2).map(s => s.type);
    team.forEach((s, i) => {
      const sp = Core.specInfo(s.species); if (!sp) return;
      const lock = cfg.lock[i] || {}, allow = cfg.allow[i] || {};
      // items
      if (!lock.item && allow.item !== false) {
        const metaItems = parseStat(meta.setStats && meta.setStats[s.species] && meta.setStats[s.species].items);
        const cand = new Set([...metaItems, ...GENERIC_ITEMS, ...teamWeak.map(t => BERRY[t])]);
        sp.mg.forEach(m => cand.add(m.stone));
        for (const it of cand) {
          if (!it || it === s.item || !items.has(it) || used.has(it)) continue;
          const t = Core.clone(team); t[i].item = it; out.push({ kind: 'item', desc: `${s.species}: ${s.item || 'no item'} → ${it}`, team: t });
        }
      }
      // moves
      if (allow.moves !== false) {
        const metaMoves = parseStat(meta.setStats && meta.setStats[s.species] && meta.setStats[s.species].moves);
        const legalMoves = new Set(sp.m);
        const pool = new Set(metaMoves.filter(m => legalMoves.has(m)));
        UTILITY.forEach(m => { if (legalMoves.has(m)) pool.add(m); });
        sp.m.map(m => [m, moveScore(m, sp)]).sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(x => pool.add(x[0]));
        for (let k = 0; k < s.moves.length; k++) {
          if (lock.moves && lock.moves[k]) continue;
          for (const mv of pool) {
            if (s.moves.includes(mv)) continue;
            const t = Core.clone(team); t[i].moves[k] = mv; out.push({ kind: 'move', desc: `${s.species}: ${s.moves[k]} → ${mv}`, team: t });
          }
        }
      }
      // spread / nature
      if (!lock.sp && !lock.nature && allow.spread !== false) {
        for (const p of presets(sp)) {
          const same = p.nature === s.nature && Core.STATS.every(k => (s.evs[k] || 0) === p.evs[k]);
          if (same) continue;
          const t = Core.clone(team); t[i].nature = p.nature; t[i].evs = Object.assign({}, p.evs); out.push({ kind: 'spread', desc: `${s.species}: spread → ${p.label} (${p.nature})`, team: t });
        }
      }
      // ability (non-Mega base abilities)
      if (!lock.ability && allow.ability !== false) {
        for (const ab of sp.a) { if (ab === s.ability) continue; const t = Core.clone(team); t[i].ability = ab; out.push({ kind: 'ability', desc: `${s.species}: ability → ${ab}`, team: t }); }
      }
      // replace the Pokémon
      if (cfg.allowSwap && !cfg.keep[i]) {
        const have = new Set(team.map(x => Core.dex().species.get(x.species).baseSpecies));
        for (const lab of Object.keys(meta.library || {})) {
          const ls = meta.library[lab]; const base = Core.dex().species.get(ls.species).baseSpecies;
          if (have.has(base) || !Core.specInfo(ls.species)) continue;
          const t = Core.clone(team); const ns = Core.clone(ls);
          const taken = new Set(t.filter((_, q) => q !== i).map(x => x.item));
          if (taken.has(ns.item)) { const alt = ['Sitrus Berry', 'Leftovers', 'Mental Herb', 'Lum Berry', 'Shuca Berry', 'Occa Berry', 'Yache Berry'].find(x => !taken.has(x) && items.has(x)); if (!alt) continue; ns.item = alt; }
          t[i] = ns; out.push({ kind: 'mon', desc: `Swap ${s.species} → ${ns.species}`, team: t, slot: i });
        }
      }
    });
    return out;
  }

  // weighted field subset (usage-weighted, without replacement)
  function sampleOpps(W, k, rng) {
    const idx = W.map((_, i) => i), chosen = [];
    const w = W.slice();
    while (chosen.length < Math.min(k, idx.length)) {
      const tot = idx.reduce((a, i) => a + w[i], 0); let r = rng() * tot, pick = idx[0];
      for (const i of idx) { r -= w[i]; if (r <= 0) { pick = i; break; } }
      chosen.push(pick); idx.splice(idx.indexOf(pick), 1);
    }
    return chosen;
  }

  async function scoreTeams(pool, teams, opps, field, W, g, seed, starId, onRes) {
    // returns per-team arrays of per-opponent winrates
    const jobs = [];
    teams.forEach((t, ti) => opps.forEach(j => jobs.push({ id: `e|${ti}|${j}`, A: t, B: field[j].team, n: g, seed: seed + j * 1000, mustA: starId ? [starId] : null })));
    const res = await pool.run(jobs, onRes);
    return teams.map((_, ti) => opps.map(j => Core.winrate(res[`e|${ti}|${j}`])));
  }
  const wmean = (vals, opps, W) => { let s = 0, ws = 0; vals.forEach((v, k) => { s += W[opps[k]] * v; ws += W[opps[k]]; }); return s / ws; };

  // cfg: {keep[], lock[], allow[], allowSwap, starIndex, share, budget, seed}
  async function evolveTeam(team0, cfg, ctx) {
    const { pool, field, meta } = ctx;
    const W = Evaluate.fieldWeights(field);
    const budgetGames = BUDGET_GAMES[cfg.budget] || BUDGET_GAMES.standard;
    const starId = cfg.starIndex != null && cfg.starIndex >= 0 ? Core.speciesId(team0[cfg.starIndex]) : null;
    let inc = Core.clone(ctx.resume ? ctx.resume.inc : team0);
    const tried = ctx.resume ? ctx.resume.tried.slice() : [];
    let spent = ctx.resume ? ctx.resume.spent : 0, gen = ctx.resume ? ctx.resume.gen : 0, accepted = ctx.resume ? ctx.resume.accepted.slice() : [];
    const seedBase = cfg.seed || 77000;
    const t0 = Date.now(); pool.beginRun();
    const valGames = field.length * 16 * 2;
    const totalPlanned = budgetGames + valGames;
    let done = 0;
    const onRes = (r) => { done += r.n; spent += r.n; report('search'); };
    const report = (stage) => {
      if (!ctx.onProgress) return;
      const gps = pool.lastGps(); const remaining = Math.max(0, totalPlanned - spent);
      ctx.onProgress({ stage, gen, spent, totalGames: totalPlanned, gps, eta: PoolKit.etaRange(remaining, gps, pool.meter.games > 40), elapsed: (Date.now() - t0) / 1000, accepted, tried: tried.length, incumbent: inc });
    };
    const keepSig = new Set(); tried.forEach(x => keepSig.add(x.sig));
    keepSig.add(sig(inc));
    while (spent < budgetGames) {
      gen++;
      const rng = mulberry(seedBase + gen * 977);
      const all = neighbours(inc, cfg, meta).filter(n => !keepSig.has(sig(n.team)));
      if (!all.length) break;
      // sample a mix of kinds so every kind gets tried
      const byKind = {}; all.forEach(n => (byKind[n.kind] = byKind[n.kind] || []).push(n));
      const want = { move: 11, item: 6, spread: 3, ability: 2, mon: 4 };
      let cands = [];
      for (const k in byKind) { const arr = byKind[k].slice().sort(() => rng() - 0.5); cands.push(...arr.slice(0, want[k] || 3)); }
      cands = cands.filter(n => { const p = Core.validate(n.team); return !p.length; });
      const confirmCost = 4 * field.length * 6, perCand = Math.min(12, field.length) * 3;
      const kMax = Math.floor((budgetGames - spent - confirmCost) / perCand) - 1;
      if (kMax < 6 || !cands.length) break;
      if (cands.length > kMax) cands = cands.sort(() => rng() - 0.5).slice(0, kMax);
      cands.forEach(c => keepSig.add(sig(c.team)));
      // screening on a usage-weighted subset
      const opps = sampleOpps(W, 12, rng); const seed = seedBase + gen * 100000;
      report('screen');
      const teams = [inc].concat(cands.map(c => c.team));
      const sc = await scoreTeams(pool, teams, opps, field, W, 3, seed, starId, onRes);
      const incS = wmean(sc[0], opps, W);
      const ranked = cands.map((c, i) => ({ c, s: wmean(sc[i + 1], opps, W) })).sort((a, b) => b.s - a.s);
      ranked.slice(3).forEach(r => tried.push({ sig: sig(r.c.team), desc: r.c.desc, kind: r.c.kind, screen: r.s - incS, confirmed: null }));
      // confirmation of the top 3 on the full field, paired with the incumbent on the same seeds
      const top = ranked.slice(0, 3);
      const all25 = field.map((_, j) => j); const seed2 = seedBase + gen * 100000 + 50000;
      report('confirm');
      const cs = await scoreTeams(pool, [inc].concat(top.map(t => t.c.team)), all25, field, W, 6, seed2, starId, onRes);
      let bestI = -1, bestD = 0, bestZ = 0;
      top.forEach((t, i) => {
        const d = all25.map((_, k) => cs[i + 1][k] - cs[0][k]);
        const diff = wmean(d, all25, W);
        const sh = (p) => (p * 6 + 0.5) / 7; let vv = 0;
        all25.forEach((j, k) => { const pc = sh(cs[i + 1][k]), pi = sh(cs[0][k]); vv += W[j] * W[j] * (pc * (1 - pc) + pi * (1 - pi)) / 6; });
        const se = Math.sqrt(vv) + 1e-9;
        const z = diff / se;
        tried.push({ sig: sig(t.c.team), desc: t.c.desc, kind: t.c.kind, screen: t.s - incS, confirmed: diff, z });
        if (diff > bestD) { bestD = diff; bestI = i; bestZ = z; }
      });
      if (bestI >= 0 && bestD >= 0.03 && bestZ >= 1.0) {
        inc = Core.clone(top[bestI].c.team);
        accepted.push({ gen, desc: top[bestI].c.desc, kind: top[bestI].c.kind, diff: bestD, z: bestZ });
        keepSig.add(sig(inc));
      }
      if (ctx.onCheckpoint) ctx.onCheckpoint({ gen, inc, tried: tried.slice(-200), spent, accepted });
      report('generation');
    }
    // final validation: fresh seeds, paired, original vs evolved, both with the same pick rule
    report('validate');
    const all25 = field.map((_, j) => j);
    const vs = await scoreTeams(pool, [team0, inc], all25, field, W, 16, seedBase + 9000000, starId, (r) => { done += r.n; spent += r.n; report('validate'); });
    const a = vs[0], b = vs[1];
    const d = a.map((_, k) => b[k] - a[k]); const diff = wmean(d, all25, W);
    let v = 0; all25.forEach((j, k) => { v += W[j] * W[j] * (a[k] * (1 - a[k]) + b[k] * (1 - b[k])) / 16; });
    const se = Math.sqrt(v);
    return { evolved: inc, original: team0, changed: sig(inc) !== sig(team0), accepted, tried: tried.slice(-60), gens: gen, games: spent, seconds: (Date.now() - t0) / 1000, validation: { origWR: wmean(a, all25, W), evoWR: wmean(b, all25, W), diff, se, z: diff / (se || 1), gamesPerSide: all25.length * 16 } };
  }

  globalThis.Evolve = { evolveTeam, neighbours, BUDGET_GAMES, presets };
})();
