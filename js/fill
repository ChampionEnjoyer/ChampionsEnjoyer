// Fill: builds sets for any legal Pokémon, suggests partners for a team, and completes an empty team.
// Everything here is a rule-of-thumb ranking (usage, type fit, speed control, Fake Out, Mega count); the simulator decides what is actually good.
(function () {
  'use strict';

  const toId = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const baseOf = (n) => { try { return Core.dex().species.get(n).baseSpecies || n; } catch (e) { return n; } };
  const usageTable = (meta) => { const u = meta && meta.usage; if (!u) return {}; if (Array.isArray(u)) { const o = {}; u.forEach(x => { o[x[0]] = x[1]; }); return o; } return u; };
  // use in percent, merging a Pokémon's Mega rows ("Froslass" and "Froslass-Mega")
  function usageFor(meta, species) {
    const u = usageTable(meta); let best = 0;
    Object.keys(u).forEach(k => { if (k === species || k.indexOf(species + '-Mega') === 0) best = Math.max(best, +u[k] || 0); });
    return best;
  }
  const libSet = (meta, species) => { const lib = (meta && meta.library) || {}; const k = Object.keys(lib).find(x => lib[x].species === species); return k ? Core.clone(lib[k]) : null; };
  const hasMove = (set, ids) => (set.moves || []).some(m => ids.indexOf(toId(m)) >= 0);
  const ROLE = {
    speed: ['tailwind', 'trickroom'],
    tempo: ['fakeout', 'followme', 'ragepowder'],
  };
  const formOf = (set) => { const f = Core.battleForm(set, false); return { types: f.types, ability: f.ability }; };

  // ---- weights drawn from the meta: how often each type attacks, and how often each type defends ----
  const cache = new WeakMap();
  function typeWeights(meta) {
    if (meta && cache.has(meta)) return cache.get(meta);
    const u = usageTable(meta); const atk = {}, def = {}; let ta = 0, td = 0;
    Core.TYPES.forEach(t => { atk[t] = 0.02; def[t] = 0.02; });
    Object.keys(u).forEach(n => {
      const base = n.replace(/-Mega(-[XYZ])?$/, ''); const sp = Core.specInfo(base); if (!sp) return;
      (sp.t || []).forEach(t => { atk[t] += u[n]; def[t] += u[n]; });
    });
    Core.TYPES.forEach(t => { ta += atk[t]; td += def[t]; });
    Core.TYPES.forEach(t => { atk[t] /= ta; def[t] /= td; });
    const out = { atk, def };
    if (meta) cache.set(meta, out);
    return out;
  }

  // ---- a set for any legal species ----
  const SUPPORT_MOVES = ['Fake Out', 'Follow Me', 'Rage Powder', 'Tailwind', 'Trick Room', 'Helping Hand', 'Icy Wind', 'Will-O-Wisp', 'Thunder Wave', 'Snarl', 'Parting Shot'];
  const GOOD_ABILITY = ['Intimidate', 'Prankster', 'Drizzle', 'Drought', 'Sand Stream', 'Snow Warning', 'Huge Power', 'Regenerator', 'Multiscale', 'Levitate', 'Unaware', 'Guts', 'Technician', 'Sheer Force', 'Defiant', 'Competitive'];
  function movePower(D, sp, name) {
    try {
      const x = D.moves.get(name); if (!x.exists || x.category === 'Status' || !x.basePower) return 0;
      if (x.flags && (x.flags.recharge || x.flags.charge)) return 0; if (x.selfdestruct || x.mindBlownRecoil || (x.self && x.self.boosts)) return 0;
      const acc = x.accuracy === true ? 1 : (x.accuracy || 100) / 100; if (acc < 0.85) return 0;
      const spread = x.target === 'allAdjacentFoes' ? 1.25 : x.target === 'allAdjacent' ? 1.05 : 1;
      return x.basePower * acc * ((sp.t || []).indexOf(x.type) >= 0 ? 1.5 : 1) * spread * (x.priority > 0 ? 1.1 : 1);
    } catch (e) { return 0; }
  }
  // a reasonable set for a Pokémon the meta has no set for: two same-type attacks, one coverage attack, Protect, or a support move for a support Pokémon
  function buildOnce(species, meta, rest, banned) {
    const sp0 = Core.specInfo(species); if (!sp0) return null;
    // the legal list can carry moves the format's own validator rejects, so those are left out as they turn up
    const sp = Object.assign({}, sp0, { m: sp0.m.filter(m => !banned.has(m)) });
    const D = Core.dex(); const have = (rest || []);
    const set = Core.autoSet(species, null); if (!set) return null;
    const legal = new Set(sp.m);
    const [hp, atk, def, spa, spd, spe] = sp.b; const phys = atk >= spa; const off = phys ? 'atk' : 'spa'; const offStat = Math.max(atk, spa);
    const cat = phys ? 'Physical' : 'Special';
    const info = (m) => { try { const x = D.moves.get(m); return { t: x.type, c: x.category }; } catch (e) { return { t: '', c: '' }; } };
    const all = sp.m.map(m => Object.assign({ m, p: movePower(D, sp, m) }, info(m))).filter(x => x.p > 0).sort((a, b) => b.p - a.p);
    const atks = all.filter(x => x.c === cat); const mixedAtks = all;
    const moves = []; const usedTypes = new Set();
    const addAtk = (arr, sameType) => { for (const x of arr) { if (moves.length >= 3) break; if (moves.indexOf(x.m) >= 0) continue; const t = D.moves.get(x.m).type; if (!sameType && usedTypes.has(t)) continue; moves.push(x.m); usedTypes.add(t); break; } };
    const pool = atks.length >= 2 ? atks : mixedAtks;
    addAtk(pool, true); addAtk(pool, false);
    // supports: a support Pokémon (low offence) leads with its team role; others keep a third attack
    const supp = offStat < 90 ? SUPPORT_MOVES.filter(m => legal.has(m)) : [];
    const needSpeed = !have.some(s => hasMove(s, ROLE.speed)); const needTempo = !have.some(s => hasMove(s, ROLE.tempo));
    const wanted = [];
    if (needTempo) ['Fake Out', 'Follow Me', 'Rage Powder'].forEach(m => { if (supp.indexOf(m) >= 0) wanted.push(m); });
    if (needSpeed) ['Tailwind', 'Trick Room'].forEach(m => { if (supp.indexOf(m) >= 0) wanted.push(m); });
    supp.forEach(m => { if (wanted.indexOf(m) < 0) wanted.push(m); });
    if (wanted.length) { moves.push(wanted[0]); }
    else addAtk(pool, false);
    if (moves.length < 3) addAtk(pool, true);
    if (legal.has('Protect')) moves.push('Protect'); else if (legal.has('Detect')) moves.push('Detect');
    for (const m of wanted.slice(1)) { if (moves.length >= 4) break; if (moves.indexOf(m) < 0) moves.push(m); }
    for (const x of mixedAtks) { if (moves.length >= 4) break; if (moves.indexOf(x.m) < 0) moves.push(x.m); }
    set.moves = moves.slice(0, 4);
    const ab = GOOD_ABILITY.find(a => sp.a.indexOf(a) >= 0); if (ab) set.ability = ab;
    // spread: bulky or support Pokémon put points in HP and defences, the rest into offence and Speed
    if (wanted.length && offStat < 90) { set.nature = phys ? 'Impish' : 'Calm'; set.evs = { hp: 32, atk: 0, def: 17, spa: 0, spd: 17, spe: 0 }; if (hasMove(set, ['trickroom'])) { set.nature = phys ? 'Brave' : 'Quiet'; } else if (hasMove(set, ['tailwind'])) { set.evs.spe = 0; } }
    else {
      const evs = { hp: 2, atk: 0, def: 0, spa: 0, spd: 0, spe: 32 }; evs[off] = 32; set.evs = evs; set.nature = phys ? 'Jolly' : 'Timid';
      if (!phys && !moves.some(m => { try { return D.moves.get(m).category === 'Physical'; } catch (e) { return false; } })) { /* special only: Timid is fine */ }
    }
    // keep stat points within 66 and in range
    const tot = Core.STATS.reduce((a, k) => a + (set.evs[k] || 0), 0); if (tot > 66) { let over = tot - 66; for (const k of ['hp', 'def', 'spd']) { const d = Math.min(over, set.evs[k] || 0); set.evs[k] -= d; over -= d; } }
    // item: a Mega Stone when the team has none yet, a Focus Sash for a frail attacker, otherwise Sitrus Berry
    const taken = new Set(have.map(s => s.item).filter(Boolean)); const items = new Set(Core.LEGAL.items.map(i => i.n));
    const holders = have.filter(s => Core.megaOf(s)).length;
    const stone = (sp.mg || []).find(m => items.has(m.stone) && !taken.has(m.stone));
    const frail = hp + def + spd < 230;
    const order = [].concat(stone && holders === 0 ? [stone.stone] : [], frail && offStat >= 90 ? ['Focus Sash'] : [], ['Sitrus Berry', 'Leftovers', 'Lum Berry', 'Focus Sash', 'Mental Herb']);
    set.item = order.find(i => items.has(i) && !taken.has(i)) || '';
    return set.moves.length ? set : null;
  }
  function buildSet(species, meta, rest) {
    const lib = libSet(meta, species); if (lib) return lib;
    const banned = new Set(); let set = null;
    for (let tries = 0; tries < 6; tries++) {
      set = buildOnce(species, meta, rest || [], banned); if (!set) return null;
      const bad = Core.validate([set]).map(p => /can't learn (.+?)\./.exec(p)).filter(Boolean).map(m => m[1]);
      if (!bad.length) return set;
      bad.forEach(m => banned.add(m));
    }
    return null;
  }

  // ---- scoring a Pokémon against the rest of a team ----
  function teamProfile(rest) {
    const weak = {}, res = {}; Core.TYPES.forEach(t => { weak[t] = 0; res[t] = 0; });
    const cover = {}; Core.TYPES.forEach(t => { cover[t] = false; });
    let megas = 0, speed = 0, tempo = 0, intim = 0;
    rest.forEach(s => {
      const f = formOf(s);
      Core.TYPES.forEach(t => { const m = Core.typeMult(f.types, t, f.ability, s.item); if (m >= 2) weak[t]++; else if (m < 1) res[t]++; });
      Core.moveTypes(s).forEach(mv => { Core.TYPES.forEach(d => { if (Core.typeMult([d], mv.type, '', '') >= 2) cover[d] = true; }); });
      if (Core.megaOf(s)) megas++; if (hasMove(s, ROLE.speed)) speed++; if (hasMove(s, ROLE.tempo)) tempo++; if (s.ability === 'Intimidate') intim++;
    });
    return { weak, res, cover, megas, speed, tempo, intim };
  }
  function scoreMon(prof, set, meta, how) {
    const W = typeWeights(meta); const f = formOf(set); const sp = Core.specInfo(set.species);
    let def = 0;
    Core.TYPES.forEach(t => {
      const m = Core.typeMult(f.types, t, f.ability, set.item); const w = W.atk[t] * 18; // 1 = an average attacking type
      if (m === 0) def += 0.5 * w * (0.4 + Math.min(prof.weak[t], 2) * 0.5);
      else if (m < 1) def += 0.3 * w * (0.4 + Math.min(prof.weak[t], 2) * 0.5);
      else if (m >= 2) def -= 0.45 * w * (0.5 + prof.weak[t] * 0.9);
    });
    let cov = 0;
    const mine = {}; Core.moveTypes(set).forEach(mv => { Core.TYPES.forEach(d => { if (Core.typeMult([d], mv.type, '', '') >= 2) mine[d] = true; }); });
    Core.TYPES.forEach(d => { if (mine[d] && !prof.cover[d]) cov += W.def[d] * 18 * 0.25; });
    let role = 0;
    if (!prof.speed && hasMove(set, ROLE.speed)) role += 0.45; else if (prof.speed >= 2 && hasMove(set, ROLE.speed)) role -= 0.2;
    if (!prof.tempo && hasMove(set, ROLE.tempo)) role += 0.4; else if (prof.tempo >= 2 && hasMove(set, ROLE.tempo)) role -= 0.25;
    if (!prof.intim && set.ability === 'Intimidate') role += 0.15;
    let mega = 0; if (Core.megaOf(set)) mega = prof.megas === 0 ? 0.3 : prof.megas === 1 ? -0.1 : -0.7;
    const u = Math.min(1, usageFor(meta, set.species) / 35) * 0.6;
    const bst = sp ? sp.b.reduce((a, b) => a + b, 0) : 0; const strength = Math.max(0, (bst - 430) / 300) * 0.5;
    const total = def * 0.55 + cov + role + mega + u + strength + (how && how.sourced ? 0 : -0.15);
    return { total, def, cov, role, mega, u, strength };
  }

  // legality problems other than "fewer than six Pokémon", which a team in the middle of being built always has
  const problems = (sets) => Core.validate(sets).filter(p => !/at least \d+ Pok/.test(p) && !/team is empty/i.test(p));
  const speciesOnTeam = (sets) => new Set(sets.map(s => baseOf(s.species)));
  const itemOk = (set, rest) => !set.item || !rest.some(s => s.item === set.item);
  function withFreeItem(set, rest) {
    if (itemOk(set, rest)) return set;
    const taken = new Set(rest.map(s => s.item).filter(Boolean)); const items = new Set(Core.LEGAL.items.map(i => i.n));
    const out = Core.clone(set);
    const alt = ['Sitrus Berry', 'Leftovers', 'Lum Berry', 'Focus Sash', 'Mental Herb', 'Safety Goggles', 'Covert Cloak'].find(i => items.has(i) && !taken.has(i));
    out.item = alt || ''; return out;
  }

  // the best Pokémon to add next. pool: 'meta' = Pokémon with a meta set, 'any' = every legal Pokémon.
  function suggest(sets, meta, opts) {
    opts = opts || {}; const n = opts.n || 1; const rest = sets.filter((_, i) => i !== opts.slot);
    const have = speciesOnTeam(rest); const prof = teamProfile(rest); const out = [];
    const names = opts.pool === 'any' ? Core.LEGAL.species.map(s => s.n) : Object.keys((meta && meta.library) || {}).map(k => meta.library[k].species).filter((v, i, a) => a.indexOf(v) === i);
    for (const nm of names) {
      if (!Core.specInfo(nm) || have.has(baseOf(nm))) continue;
      if (opts.exclude && opts.exclude.has(nm)) continue;
      const lib = libSet(meta, nm); let set = lib || buildSet(nm, meta, rest); if (!set) continue;
      set = withFreeItem(set, rest);
      const t = rest.concat([set]); if (problems(t).length) continue;
      if (globalThis.SetGuard && SetGuard.validateSet(set).issues.length) continue;
      const sc = scoreMon(prof, set, meta, { sourced: !!lib });
      out.push({ species: nm, set, sourced: !!lib, score: sc.total, parts: sc });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, n);
  }
  // fill every empty slot up to `size`, one pick at a time
  function complete(sets, meta, size) {
    size = size || 6; const out = Core.clone(sets); const added = [];
    while (out.length < size) {
      const pick = suggest(out, meta, { n: 1, pool: 'meta' })[0]; if (!pick) break;
      out.push(pick.set); added.push(pick.species);
    }
    // complete any gaps (items and moves) in the picks and in sets the user already had
    const r = Core.fillBlanks(out, meta);
    return { sets: r.sets, added, filled: r.changes };
  }

  globalThis.Fill = { buildSet, suggest, complete, usageFor, scoreMon, teamProfile, problems };
})();
