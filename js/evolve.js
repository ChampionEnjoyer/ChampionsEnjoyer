// Team evolution: tries small, legal changes (items, moves, spreads, abilities, Pokémon swaps), keeps only changes that
// beat the current team on fresh paired games, then validates the final team against the original on new seeds.
(function () {
  'use strict';
  const BUDGET_GAMES = { tiny: 600, quick: 5000, standard: 16000, thorough: 40000 };
  const UTILITY = ['Protect', 'Fake Out', 'Follow Me', 'Rage Powder', 'Tailwind', 'Helping Hand', 'Icy Wind', 'Snarl', 'Parting Shot', 'Wide Guard', 'Quick Guard', 'Trick Room', 'Taunt', 'Encore', 'Haze', 'Will-O-Wisp', 'Thunder Wave', 'Spore', 'Light Screen', 'Reflect', 'Aurora Veil', 'U-turn', 'Volt Switch', 'Knock Off', 'Sucker Punch', 'Extreme Speed', 'Close Combat', 'Earthquake', 'Rock Slide', 'Dazzling Gleam', 'Heat Wave', 'Muddy Water', 'Discharge', 'Make It Rain', 'Shadow Ball', 'Dark Pulse', 'Flash Cannon', 'Ice Beam', 'Blizzard', 'Surf', 'Hyper Voice', 'Protect'];
  const BERRY = { Fire: 'Occa Berry', Water: 'Passho Berry', Electric: 'Wacan Berry', Grass: 'Rindo Berry', Ice: 'Yache Berry', Fighting: 'Chople Berry', Poison: 'Kebia Berry', Ground: 'Shuca Berry', Flying: 'Coba Berry', Psychic: 'Payapa Berry', Bug: 'Tanga Berry', Rock: 'Charti Berry', Ghost: 'Kasib Berry', Dragon: 'Haban Berry', Dark: 'Colbur Berry', Steel: 'Babiri Berry', Fairy: 'Roseli Berry', Normal: 'Chilan Berry' };
  const GENERIC_ITEMS = ['Sitrus Berry', 'Leftovers', 'Life Orb', 'Focus Sash', 'Assault Vest', 'Choice Scarf', 'Choice Band', 'Choice Specs', 'Lum Berry', 'Mental Herb', 'Rocky Helmet', 'Wide Lens', 'Expert Belt', 'Weakness Policy', 'Safety Goggles'];

  const KIND_TO_OP = { mon: 'species', move: 'move', item: 'item', ability: 'ability', spread: 'spread' };
  // A Pokémon swap is the biggest change Evolve can make, so it has to pass a second test on games nothing was chosen on.
  const SWAP_FRESH_GAMES = 24, SWAP_Z = 1.645, SWAP_MIN_GAIN = 0.03, SWAP_WIDE_PER_SLOT = 8, MAX_SWAP_CHECKS = 2;
  const wideCache = new Map();
  // the best-fitting legal Pokémon for one slot that are NOT in the top-team library, each with a built set (cached per team)
  function wideCandidates(team, slot, meta) {
    if (!globalThis.Fill || !Fill.suggest) return [];
    const key = slot + '|' + team.filter((_, q) => q !== slot).map(s => s.species + '/' + s.item).join('#');
    if (wideCache.has(key)) return wideCache.get(key);
    const inLib = new Set(Object.keys(meta.library || {}).map(k => meta.library[k].species));
    let out = [];
    try {
      // at most two forms of one Pokémon (Rotom-Heat and Rotom-Wash, say), so a slot's candidates stay varied
      const seen = {}; const dex = Core.dex();
      out = Fill.suggest(team, meta, { n: SWAP_WIDE_PER_SLOT * 3, pool: 'any', slot, exclude: inLib }).filter(c => { const b = dex.species.get(c.species).baseSpecies; seen[b] = (seen[b] || 0) + 1; return seen[b] <= 2; }).slice(0, SWAP_WIDE_PER_SLOT);
    } catch (e) { out = []; }
    if (wideCache.size > 80) wideCache.delete(wideCache.keys().next().value);
    wideCache.set(key, out); return out;
  }
  const PHASE_SPLITS = [0.50, 0.80, 1.01];

  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const parseStat = (arr) => (arr || []).map(x => String(x).replace(/\s+\d+(\.\d+)?%?$/, '')).filter(Boolean);
  // meta usage for a species, from its own row and from its Mega rows ("Heatran" and "Heatran-Mega"), own row first
  function statsFor(meta, species, key) {
    const ss = (meta && meta.setStats) || {}; const out = [];
    Object.keys(ss).filter(k => k === species || k.indexOf(species + '-Mega') === 0).sort((a, b) => (a === species ? 0 : 1) - (b === species ? 0 : 1))
      .forEach(k => parseStat(ss[k] && ss[k][key]).forEach(v => { if (out.indexOf(v) < 0) out.push(v); }));
    return out;
  }
  const SP = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };

  function getEvolveCfg(cfg) {
    const base = (typeof globalThis.EvolveConfig !== 'undefined' && globalThis.EvolveConfig && globalThis.EvolveConfig.DEFAULT_CONFIG) || {
      maxMegaStones: 3,
      phases: [
        { id: 'coarse', label: 'Core & partners', maxChanges: 3, allow: ['species', 'move', 'item', 'ability', 'spread', 'nature'], bulkBias: 0.55 },
        { id: 'polish', label: 'Moves & items', maxChanges: 2, allow: ['move', 'item', 'ability', 'spread', 'nature'], bulkBias: 0.65 },
        { id: 'spreads', label: 'Spreads & natures', maxChanges: 2, allow: ['spread', 'nature'], bulkBias: 0.75 },
      ],
      zAccept: 1.645,
      tieMargin: 0.005,
    };
    return Object.assign({}, base, cfg && cfg.evolveConfig || {});
  }

  function megaCount(sets) {
    let n = 0;
    const dex = Core.dex();
    for (const s of sets || []) {
      if (!s || !s.item) continue;
      const it = dex.items.get(s.item);
      if (it && it.exists && it.megaStone) n++;
    }
    return n;
  }

  // Per-slot SetGuard check: rejects new flaws without deadlocking if an unrelated slot started with a flaw.
  function passesSetGuard(baseTeam, candTeam, slotIdx, kind, eCfg) {
    if (typeof globalThis.SetGuard === 'undefined' || !globalThis.SetGuard) return true;
    if (slotIdx == null || slotIdx < 0 || !candTeam[slotIdx]) return true;
    const nextIssues = globalThis.SetGuard.validateSet(candTeam[slotIdx]).issues.length;
    if (kind === 'mon') {
      if (nextIssues > 0) return false;
    } else {
      const prevIssues = baseTeam[slotIdx] ? globalThis.SetGuard.validateSet(baseTeam[slotIdx]).issues.length : 0;
      if (nextIssues > 0 && nextIssues >= prevIssues) return false;
    }
    if (kind === 'item' || kind === 'mon') {
      const maxMegas = typeof eCfg.maxMegaStones === 'number' ? eCfg.maxMegaStones : 3;
      const prevM = megaCount(baseTeam);
      const nextM = megaCount(candTeam);
      if (nextM > maxMegas && nextM > prevM) return false;
    }
    return true;
  }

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

  // all one-change neighbours of `team` that respect the locks; each: {kind, desc, team, slot}
  // opts is optional (preserves 3-arg compatibility with tournament.js): { rng, bulkBias, evolveConfig }
  function neighbours(team, cfg, meta, opts) {
    opts = opts || {};
    const eCfg = opts.evolveConfig || getEvolveCfg(cfg);
    const hasECfg = typeof globalThis.EvolveConfig !== 'undefined' && !!globalThis.EvolveConfig;
    const out = []; const L = Core.LEGAL; const items = new Set(L.items.map(i => i.n));
    const used = new Set(team.map(s => s.item));
    const teamWeak = Core.typeAnalysis(team, null).summary.filter(s => s.weak >= 2).map(s => s.type);
    const pushIfOk = (item) => { if (passesSetGuard(team, item.team, item.slot, item.kind, eCfg)) out.push(item); };

    team.forEach((s, i) => {
      const sp = Core.specInfo(s.species); if (!sp) return;
      const lock = cfg.lock[i] || {}, allow = cfg.allow[i] || {};
      // items
      if (!lock.item && allow.item !== false) {
        const metaItems = statsFor(meta, s.species, 'items');
        const cand = new Set([...metaItems, ...GENERIC_ITEMS, ...teamWeak.map(t => BERRY[t])]);
        sp.mg.forEach(m => cand.add(m.stone));
        for (const it of cand) {
          if (!it || it === s.item || !items.has(it) || used.has(it)) continue;
          const t = Core.clone(team); t[i].item = it;
          pushIfOk({ kind: 'item', desc: `${s.species}: ${s.item || 'no item'} → ${it}`, team: t, slot: i });
        }
      }
      // moves
      if (allow.moves !== false) {
        const metaMoves = statsFor(meta, s.species, 'moves');
        const legalMoves = new Set(sp.m);
        const pool = new Set(metaMoves.filter(m => legalMoves.has(m)));
        UTILITY.forEach(m => { if (legalMoves.has(m)) pool.add(m); });
        sp.m.map(m => [m, moveScore(m, sp)]).sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(x => pool.add(x[0]));
        for (let k = 0; k < s.moves.length; k++) {
          if (lock.moves && lock.moves[k]) continue;
          for (const mv of pool) {
            if (s.moves.includes(mv)) continue;
            const t = Core.clone(team); t[i].moves[k] = mv;
            pushIfOk({ kind: 'move', desc: `${s.species}: ${s.moves[k]} → ${mv}`, team: t, slot: i });
          }
        }
      }
      // spread / nature (presets + Champions 0-32 bulk-biased tweaks)
      if (!lock.sp && !lock.nature && allow.spread !== false) {
        for (const p of presets(sp)) {
          const same = p.nature === s.nature && Core.STATS.every(k => (s.evs[k] || 0) === p.evs[k]);
          if (same) continue;
          const t = Core.clone(team); t[i].nature = p.nature; t[i].evs = Object.assign({}, p.evs);
          pushIfOk({ kind: 'spread', desc: `${s.species}: spread → ${p.label} (${p.nature})`, team: t, slot: i });
        }
        if (hasECfg && opts.rng) {
          const seenEv = new Set();
          for (let q = 0; q < 8 && seenEv.size < 4; q++) {
            const nextEvs = globalThis.EvolveConfig.mutateSpreadChampions(s.evs, opts.bulkBias || 0.65, opts.rng);
            if (!nextEvs) continue;
            const ek = Core.STATS.map(k => nextEvs[k] || 0).join('.');
            if (seenEv.has(ek)) continue;
            seenEv.add(ek);
            const t = Core.clone(team); t[i].evs = nextEvs;
            const evLabel = Core.STATS.filter(k => nextEvs[k]).map(k => `${nextEvs[k]} ${Core.STAT_LABEL[k]}`).join('/');
            pushIfOk({ kind: 'spread', desc: `${s.species}: spread → ${evLabel}`, team: t, slot: i });
          }
        }
      }
      // ability (non-Mega base abilities)
      if (!lock.ability && allow.ability !== false) {
        for (const ab of sp.a) {
          if (ab === s.ability) continue;
          const t = Core.clone(team); t[i].ability = ab;
          pushIfOk({ kind: 'ability', desc: `${s.species}: ability → ${ab}`, team: t, slot: i });
        }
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
          t[i] = ns;
          pushIfOk({ kind: 'mon', desc: `Swap ${s.species} → ${ns.species}`, team: t, slot: i });
        }
        // any other legal Pokémon, not only the ones in the top teams
        if (cfg.allowSwapAny) {
          for (const c of wideCandidates(team, i, meta)) {
            const t = Core.clone(team); t[i] = Core.clone(c.set);
            pushIfOk({ kind: 'mon', wide: true, desc: `Swap ${s.species} → ${c.species}`, team: t, slot: i });
          }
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

  async function scoreTeamsRaw(pool, teams, opps, field, g, seed, starId, onRes, track) {
    const jobs = [];
    teams.forEach((t, ti) => opps.forEach(j => jobs.push({ id: `e|${ti}|${j}`, A: t, B: field[j].team, n: g, seed: seed + j * 1000, mustA: starId ? [starId] : null, track: !!track })));
    const res = await pool.run(jobs, onRes);
    const rates = teams.map((_, ti) => opps.map(j => Core.winrate(res[`e|${ti}|${j}`])));
    return { rates, res };
  }
  async function scoreTeams(pool, teams, opps, field, W, g, seed, starId, onRes) {
    return (await scoreTeamsRaw(pool, teams, opps, field, g, seed, starId, onRes, false)).rates;
  }
  const wmean = (vals, opps, W) => { let s = 0, ws = 0; vals.forEach((v, k) => { s += W[opps[k]] * v; ws += W[opps[k]]; }); return s / ws; };

  function pickPhase(spent, budgetGames, eCfg) {
    const phases = (eCfg && Array.isArray(eCfg.phases) && eCfg.phases.length) ? eCfg.phases : getEvolveCfg({}).phases;
    const frac = spent / Math.max(1, budgetGames);
    const idx = frac < PHASE_SPLITS[0] ? 0 : frac < PHASE_SPLITS[1] ? 1 : Math.min(2, phases.length - 1);
    return phases[Math.min(idx, phases.length - 1)];
  }

  // fresh paired games, current team against the candidate, on seeds that were not used to pick it
  async function freshCheck(pool, inc, cand, field, W, g, seed, starId, onRes) {
    const all = field.map((_, j) => j);
    const cs = await scoreTeams(pool, [inc, cand], all, field, W, g, seed, starId, onRes);
    const diff = wmean(all.map((_, k) => cs[1][k] - cs[0][k]), all, W);
    const sh = (p) => (p * g + 0.5) / (g + 1); let vv = 0;
    all.forEach((j, k) => { const pc = sh(cs[1][k]), pi = sh(cs[0][k]); vv += W[j] * W[j] * (pc * (1 - pc) + pi * (1 - pi)) / g; });
    const se = Math.sqrt(vv) + 1e-9;
    return { diff, se, z: diff / se, games: g * all.length * 2 };
  }

  // cfg: {keep[], lock[], allow[], allowSwap, allowSwapAny, starIndex, share, budget, seed}
  async function evolveTeam(team0, cfg, ctx) {
    const { pool, field, meta } = ctx;
    const W = Evaluate.fieldWeights(field);
    const eCfg = getEvolveCfg(cfg);
    const tieMargin = typeof eCfg.tieMargin === 'number' ? eCfg.tieMargin : 0.005;
    const hasEvalStats = typeof globalThis.EvalStats !== 'undefined' && !!globalThis.EvalStats;
    const budgetGames = cfg.budgetGames || BUDGET_GAMES[cfg.budget] || BUDGET_GAMES.standard; // budgetGames, valGames and swapFreshGames are for the counter test
    const starId = cfg.starIndex != null && cfg.starIndex >= 0 ? Core.speciesId(team0[cfg.starIndex]) : null;
    const starSpecies = cfg.starIndex != null && cfg.starIndex >= 0 && team0[cfg.starIndex] ? [team0[cfg.starIndex].species] : [];
    let inc = Core.clone(ctx.resume ? ctx.resume.inc : team0);
    const tried = ctx.resume ? ctx.resume.tried.slice() : [];
    let spent = ctx.resume ? ctx.resume.spent : 0, gen = ctx.resume ? ctx.resume.gen : 0, accepted = ctx.resume ? ctx.resume.accepted.slice() : [];
    const phaseLog = [];
    const seedBase = cfg.seed || 77000;
    const t0 = Date.now(); pool.beginRun();
    const VG = cfg.valGames || 16, swapG = cfg.swapFreshGames || SWAP_FRESH_GAMES;
    const valGames = field.length * VG * 2;
    const totalPlanned = budgetGames + valGames;
    let done = 0;
    const onRes = (r) => { done += r.n; spent += r.n; report('search'); };
    const report = (stage) => {
      if (!ctx.onProgress) return;
      const gps = pool.lastGps(); const remaining = Math.max(0, totalPlanned - spent);
      ctx.onProgress({ stage, gen, spent, totalGames: Math.max(totalPlanned, spent), gps, eta: PoolKit.etaRange(remaining, gps, pool.meter.games > 40), elapsed: (Date.now() - t0) / 1000, accepted, tried: tried.length, incumbent: inc });
    };
    const keepSig = new Set(); tried.forEach(x => keepSig.add(x.sig));
    keepSig.add(sig(inc));
    while (spent < budgetGames) {
      gen++;
      const rng = mulberry(seedBase + gen * 977);
      const phase = pickPhase(spent, budgetGames, eCfg);
      phaseLog.push({ gen, phase: phase.id });
      const allRaw = neighbours(inc, cfg, meta, { rng, bulkBias: phase.bulkBias, evolveConfig: eCfg }).filter(n => !keepSig.has(sig(n.team)));
      if (!allRaw.length) break;
      const allowedSet = new Set(phase.allow || ['species', 'move', 'item', 'ability', 'spread']);
      const phaseFiltered = allRaw.filter(n => allowedSet.has(KIND_TO_OP[n.kind] || n.kind));
      const all = phaseFiltered.length ? phaseFiltered : allRaw;
      // sample a mix of kinds tuned to the active phase
      const byKind = {}; all.forEach(n => (byKind[n.kind] = byKind[n.kind] || []).push(n));
      const want = phase.id === 'spreads'
        ? { spread: 20, move: 4, item: 4, ability: 2, mon: 0 }
        : phase.id === 'polish'
          ? { move: 12, item: 7, spread: 4, ability: 3, mon: 0 }
          : { move: 11, item: 6, spread: 3, ability: 2, mon: 4 };
      let cands = [];
      for (const k in byKind) {
        const cap = want[k] != null ? want[k] : 3;
        if (!cap) continue;
        const arr = byKind[k].slice().sort(() => rng() - 0.5);
        if (k === 'mon' && cfg.allowSwapAny) {
          // half from the top-team library, half from the wider pool, so wide swaps are not crowded out
          const wide = arr.filter(n => n.wide), lib = arr.filter(n => !n.wide);
          cands.push(...lib.slice(0, 3), ...wide.slice(0, 3));
        } else cands.push(...arr.slice(0, cap));
      }
      if (!cands.length) cands = all.slice().sort(() => rng() - 0.5).slice(0, 12);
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
      ranked.slice(3).forEach(r => tried.push({ sig: sig(r.c.team), desc: r.c.desc, kind: r.c.kind, phase: phase.id, screen: r.s - incS, confirmed: null }));
      // confirmation of the top 3 on the full field, paired with the incumbent on the same seeds
      const top = ranked.slice(0, 3);
      const all25 = field.map((_, j) => j); const seed2 = seedBase + gen * 100000 + 50000;
      report('confirm');
      const cs = await scoreTeams(pool, [inc].concat(top.map(t => t.c.team)), all25, field, W, 6, seed2, starId, onRes);
      const entries = [];
      top.forEach((t, i) => {
        const d = all25.map((_, k) => cs[i + 1][k] - cs[0][k]);
        const diff = wmean(d, all25, W);
        const sh = (p) => (p * 6 + 0.5) / 7; let vv = 0;
        all25.forEach((j, k) => { const pc = sh(cs[i + 1][k]), pi = sh(cs[0][k]); vv += W[j] * W[j] * (pc * (1 - pc) + pi * (1 - pi)) / 6; });
        const se = Math.sqrt(vv) + 1e-9;
        const z = diff / se;
        const verdict = Math.abs(diff) <= Math.max(tieMargin, 1.0 * se) ? 'too-close' : (diff > 0 ? 'better' : 'worse');
        const entry = { sig: sig(t.c.team), desc: t.c.desc, kind: t.c.kind, phase: phase.id, screen: t.s - incS, confirmed: diff, z, verdict, d: diff };
        entries.push(entry); tried.push(entry);
      });
      // candidates that clear the confirm gate, best first; a Pokémon swap must also pass a fresh-games test
      const gate = Math.max(tieMargin, 0.03);
      const passing = top.map((t, i) => ({ t, i, e: entries[i] })).filter(x => x.e.d >= gate && x.e.z >= 1.0).sort((a, b) => b.e.d - a.e.d);
      let swapChecks = 0, taken = null;
      for (const x of passing) {
        if (x.t.c.kind !== 'mon') { taken = { x, swap: null }; break; }
        if (swapChecks >= MAX_SWAP_CHECKS) { x.e.verdict = 'swap-unchecked'; continue; }
        swapChecks++; report('swap-check');
        const fc = await freshCheck(pool, inc, x.t.c.team, field, W, swapG, seedBase + gen * 100000 + 70000, starId, onRes);
        x.e.swapCheck = { diff: fc.diff, z: fc.z, games: fc.games };
        if (fc.diff >= SWAP_MIN_GAIN && fc.z >= SWAP_Z) { x.e.verdict = 'better'; taken = { x, swap: fc }; break; }
        x.e.verdict = 'swap-not-significant';
      }
      if (taken) {
        const x = taken.x, sw = taken.swap;
        inc = Core.clone(x.t.c.team);
        accepted.push({ gen, phase: phase.id, desc: x.t.c.desc, kind: x.t.c.kind, diff: sw ? sw.diff : x.e.d, z: sw ? sw.z : x.e.z, confirmDiff: x.e.d, fresh: sw ? { games: sw.games, diff: sw.diff, z: sw.z } : null, wide: !!x.t.c.wide });
        keepSig.add(sig(inc));
      }
      if (ctx.onCheckpoint) ctx.onCheckpoint({ gen, inc, tried: tried.slice(-200), spent, accepted });
      report('generation');
    }
    // final validation: fresh seeds, paired, original vs evolved, both with the same pick rule
    report('validate');
    const all25 = field.map((_, j) => j);
    const vRaw = await scoreTeamsRaw(pool, [team0, inc], all25, field, VG, seedBase + 9000000, starId, (r) => { done += r.n; spent += r.n; report('validate'); }, hasEvalStats);
    const a = vRaw.rates[0], b = vRaw.rates[1];
    const d = a.map((_, k) => b[k] - a[k]); const diff = wmean(d, all25, W);
    let v = 0; all25.forEach((j, k) => { v += W[j] * W[j] * (a[k] * (1 - a[k]) + b[k] * (1 - b[k])) / VG; });
    const se = Math.sqrt(v);

    let finalSummary = null, promoteCheck = null;
    if (hasEvalStats) {
      const origTracker = globalThis.EvalStats.createTracker(team0);
      const evoTracker = globalThis.EvalStats.createTracker(inc);
      all25.forEach(j => {
        const r0 = vRaw.res[`e|0|${j}`];
        const r1 = vRaw.res[`e|1|${j}`];
        if (r0 && Array.isArray(r0.summaries)) r0.summaries.forEach(gs => globalThis.EvalStats.recordGame(origTracker, gs));
        if (r1 && Array.isArray(r1.summaries)) r1.summaries.forEach(gs => globalThis.EvalStats.recordGame(evoTracker, gs));
      });
      const origSum = globalThis.EvalStats.summarize(origTracker);
      finalSummary = globalThis.EvalStats.summarize(evoTracker);
      const starCfg = starSpecies.length ? { species: starSpecies, minBringRate: cfg.share == null ? 0.35 : cfg.share } : { species: [], minBringRate: 0.5 };
      finalSummary.starCheck = globalThis.EvalStats.passesStarRule(finalSummary, starCfg);
      finalSummary.score = globalThis.EvalStats.scoreWithStarPenalty(finalSummary, starCfg);
      promoteCheck = globalThis.EvalStats.shouldPromote(finalSummary, origSum, eCfg);
    }

    return {
      evolved: inc, original: team0, changed: sig(inc) !== sig(team0), accepted, tried: tried.slice(-60), gens: gen, games: spent, seconds: (Date.now() - t0) / 1000,
      validation: { origWR: wmean(a, all25, W), evoWR: wmean(b, all25, W), diff, se, z: diff / (se || 1), gamesPerSide: all25.length * VG },
      finalSummary, starSpecies, promoteCheck, phaseLog,
    };
  }

  globalThis.Evolve = { evolveTeam, neighbours, BUDGET_GAMES, presets, freshCheck };
})();
