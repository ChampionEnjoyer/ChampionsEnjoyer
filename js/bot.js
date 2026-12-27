(function () {
'use strict';
// Heuristic doubles bot for Showdown's Champions mod.
// Uses the real engine's getDamage on a cloned "scratch" battle for damage estimates, then runs a small
// expected-value turn simulator (priority/speed order, Protect, Follow Me, Fake Out, KO odds) to choose
// the best joint action. Assumes open team sheets (knows opposing sets) - symmetric for both sides.
const { Battle } = globalThis.PSEngine;

// Tunable numbers. The defaults below are the hand-set values the bot always used, so with no overrides it plays exactly as before.
// scripts/learn-bot.js searches these by self-play and writes data/bot-params.json; the page and the runner pass that file in as opts.params.
//   ko            extra weight for a KO beyond the HP lost            switchCost / protectCost / recoilCost   small prices of switching, Protect, recoil moves
//   tailwindMul / trickRoomMul / fakeOutMul / redirectMul / statusMul / setupMul   multipliers on how much the bot values those plans
//   screenValue   Reflect / Light Screen                               benchDef / benchHp   how a replacement is chosen
//   foeBeta       how sharply the bot expects the foe to pick its best move       protectFloor   least chance it gives a foe Protect
//   matchDef ... noMega   team preview: how the four to bring, and the two leads, are scored
const PARAM_DEFAULTS = {
  ko: 0.55, switchCost: 0.1, protectCost: 0.03, recoilCost: 0.04,
  tailwindMul: 1, trickRoomMul: 1, fakeOutMul: 1, redirectMul: 1, statusMul: 1, setupMul: 1, screenValue: 0.28,
  benchDef: 0.9, benchHp: 0.3, foeBeta: 3.0, protectFloor: 0.12,
  matchDef: 0.8, fastUp: 0.12, fastDown: -0.05, threatW: 0.4, secondW: 0.35, roleW: 0.6, leadRoleW: 0.55, leadPair: 0.25, noMega: 0.2,
};
// the range the learner may move each number in (it never leaves these)
const PARAM_RANGE = {
  ko: [0.2, 1.2], switchCost: [0, 0.4], protectCost: [0, 0.15], recoilCost: [0, 0.2],
  tailwindMul: [0.4, 2.5], trickRoomMul: [0.4, 2.5], fakeOutMul: [0.4, 2.5], redirectMul: [0.4, 2.5], statusMul: [0.3, 2.5], setupMul: [0.3, 3], screenValue: [0, 0.8],
  benchDef: [0.3, 1.6], benchHp: [0, 0.8], foeBeta: [1, 8], protectFloor: [0, 0.35],
  matchDef: [0.3, 1.5], fastUp: [0, 0.4], fastDown: [-0.3, 0.1], threatW: [0, 1.2], secondW: [0, 0.8], roleW: [0, 1.5], leadRoleW: [0, 1.5], leadPair: [0, 0.6], noMega: [0, 0.6],
};
function resolveParams(raw) {
  const P = Object.assign({}, PARAM_DEFAULTS);
  if (raw && typeof raw === 'object') for (const k in PARAM_DEFAULTS) { const v = raw[k]; if (typeof v === 'number' && isFinite(v)) { const r = PARAM_RANGE[k]; P[k] = Math.max(r[0], Math.min(r[1], v)); } }
  return P;
}
const PROTECT_IDS = new Set(['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'obstruct', 'silktrap', 'burningbulwark']);
const REDIRECT_IDS = new Set(['followme', 'ragepowder']);
const ABSORB = { flashfire: 'Fire', wellbakedbody: 'Fire', waterabsorb: 'Water', stormdrain: 'Water', dryskin: 'Water',
  voltabsorb: 'Electric', lightningrod: 'Electric', motordrive: 'Electric', sapsipper: 'Grass', eartheater: 'Ground' };
const PRIO_BLOCK_ABIL = new Set(['armortail', 'queenlymajesty', 'dazzling']);
const SETUP_OFF = ['atk', 'spa'];

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function monValue(mon) {
  const bs = mon.species.baseStats;
  const bst = bs.hp + bs.atk + bs.def + bs.spa + bs.spd + bs.spe;
  return 0.8 + 0.4 * Math.min(1, bst / 620);
}
function alive(mon) { return mon && !mon.fainted && mon.hp > 0; }

class Ctx {
  constructor(battle, preview = false, opts = null) {
    this.opts = opts || {};
    this.P = resolveParams(this.opts.params);
    this.real = battle;
    this.sc = Battle.fromJSON(battle.toJSON());
    this.sc.send = () => {};
    this.sc.log = []; this.sc.sentLogPos = 0; // the scratch copy shares the real log by reference: give it its own so its Mega Evolutions do not leak into the real one
    this.sc.randomizer = (x) => Math.trunc(x * 92 / 100);
    this.memo = new Map();
    this.cacheMove = new Map();
    if (!preview) {
      for (const side of this.sc.sides) for (const m of side.active) {
        if (m && m.hp > 0 && m.canMegaEvo) { try { this.sc.actions.runMegaEvo(m); } catch (e) { /* ignore */ } }
      }
    }
  }
  mon(r) { return this.sc.sides[r.side.n].pokemon[r.position]; }
  mdata(id) {
    let m = this.cacheMove.get(id);
    if (!m) { m = this.sc.dex.moves.get(id); this.cacheMove.set(id, m); }
    return m;
  }
  // expected damage record of attacker's move on defender (absolute HP, per use)
  dmg(attR, id, defR, spread) {
    const key = `${attR.side.n}.${attR.position}|${id}|${defR.side.n}.${defR.position}|${spread ? 1 : 0}`;
    let r = this.memo.get(key);
    if (r !== undefined) return r;
    r = this._dmg(attR, id, defR, spread);
    this.memo.set(key, r);
    return r;
  }
  _dmg(attR, id, defR, spread) {
    const sc = this.sc;
    const a = this.mon(attR), d = this.mon(defR);
    const stat = this.mdata(id);
    if (stat.category === 'Status') return null;
    const mv = sc.dex.getActiveMove(id);
    mv.willCrit = false;
    let per = 0;
    try {
      sc.singleEvent('ModifyType', mv, null, a, d, mv, mv);
      sc.runEvent('ModifyType', a, d, mv, mv);
      sc.singleEvent('ModifyMove', mv, null, a, d, mv, mv);
      sc.runEvent('ModifyMove', a, d, mv, mv);
      if (spread) mv.spreadHit = true;
      const hp = d.hp, item = d.item;
      const v = sc.actions.getDamage(a, d, mv, true);
      d.hp = hp; if (d.item !== item) d.item = item;
      per = (typeof v === 'number') ? v : 0;
    } catch (e) { per = 0; }
    if (!per) return { per: 0, hits: 1, acc: 1, type: mv.type, mv };
    if (ABSORB[d.ability] === mv.type) return { per: 0, hits: 1, acc: 1, type: mv.type, mv };
    // accuracy
    let acc = 1;
    if (mv.accuracy !== true && !a.hasAbility('noguard') && !d.hasAbility('noguard')) {
      acc = mv.accuracy / 100;
      if (a.hasItem('widelens')) acc *= 1.1;
      if (a.hasAbility('compoundeyes')) acc *= 1.3;
      const st = clamp((a.boosts.accuracy || 0) - (d.boosts.evasion || 0), -6, 6);
      acc *= st >= 0 ? (3 + st) / 3 : 3 / (3 - st);
      acc = Math.min(1, acc);
    }
    let hits = 1;
    if (mv.multihit) {
      if (Array.isArray(mv.multihit)) {
        const [lo, hi] = mv.multihit;
        hits = (lo === 2 && hi === 5) ? (a.hasAbility('skilllink') ? 5 : 3.1) : (lo === hi ? lo : (lo + hi) / 2);
      } else if (mv.multiaccuracy) {
        hits = 0; let p = 1;
        for (let k = 1; k <= mv.multihit; k++) { p *= acc; hits += p; }
        acc = 1;
      } else hits = mv.multihit;
    }
    return { per, hits, acc, type: mv.type, mv };
  }
  speed(r) { try { return this.mon(r).getActionSpeed(); } catch (e) { return 0; } }
  prio(r, mvId) {
    const m = this.mdata(mvId);
    const a = this.mon(r);
    let p = m.priority || 0;
    if (m.category === 'Status' && a.hasAbility('prankster')) p += 1;
    if (mvId === 'grassyglide' && this.sc.field.isTerrain('grassyterrain')) p += 1;
    if (a.hasAbility('galewings') && m.type === 'Flying' && a.hp === a.maxhp) p += 1;
    return p;
  }
}

// ---------- action enumeration ----------
function targetUnits(ctx, sideIdx, slot, mvd, tloc) {
  const foeIdx = 1 - sideIdx;
  const t = mvd.target;
  const sideMons = (si) => ctx.real.sides[si].active;
  const ok = (si, s) => alive(sideMons(si)[s]);
  if (t === 'normal' || t === 'any' || t === 'adjacentFoe') {
    if (tloc > 0) { return ok(foeIdx, tloc - 1) ? [foeIdx * 2 + (tloc - 1)] : null; }
    const s = -tloc - 1; return ok(sideIdx, s) ? [sideIdx * 2 + s] : null;
  }
  if (t === 'adjacentAlly') { const s = 1 - slot; return ok(sideIdx, s) ? [sideIdx * 2 + s] : null; }
  if (t === 'allAdjacentFoes') { const r = []; for (let s = 0; s < 2; s++) if (ok(foeIdx, s)) r.push(foeIdx * 2 + s); return r.length ? r : null; }
  if (t === 'allAdjacent') { const r = []; for (let s = 0; s < 2; s++) if (ok(foeIdx, s)) r.push(foeIdx * 2 + s); if (ok(sideIdx, 1 - slot)) r.push(sideIdx * 2 + 1 - slot); return r.length ? r : null; }
  return [sideIdx * 2 + slot]; // self / side / field
}
const NEEDS_TARGET = new Set(['normal', 'any', 'adjacentFoe', 'adjacentAlly']);

function classify(ctx, mvd) {
  if (PROTECT_IDS.has(mvd.id)) return 'protect';
  if (mvd.id === 'wideguard') return 'wide';
  if (mvd.id === 'quickguard') return 'quick';
  if (REDIRECT_IDS.has(mvd.id)) return 'redirect';
  if (mvd.id === 'helpinghand') return 'helping';
  if (mvd.category === 'Status') return 'status';
  return 'dmg';
}

// enumerate move actions for the mon in (sideIdx, slot). reqMoves: from request (own) or null (foe: use moveSlots)
function enumMoves(ctx, sideIdx, slot, reqActive) {
  const mon = ctx.real.sides[sideIdx].active[slot];
  const out = [];
  const foeIdx = 1 - sideIdx;
  let list;
  if (reqActive) list = reqActive.moves.map((m, i) => ({ id: m.id, idx: i + 1, disabled: m.disabled, notarget: m.target === undefined }));
  else {
    const lock = mon.volatiles && mon.volatiles['choicelock'] ? mon.volatiles['choicelock'].move : null;
    list = mon.moveSlots.map((m, i) => ({ id: m.id, idx: i + 1, disabled: m.disabled || (lock && m.id !== lock) || m.pp <= 0 }));
  }
  const canMega = reqActive ? !!reqActive.canMegaEvo : !!mon.canMegaEvo;
  for (const m of list) {
    if (m.disabled) continue;
    const mvd = ctx.mdata(m.id);
    const kind = classify(ctx, mvd);
    if (m.id === 'fakeout' || m.id === 'firstimpression') { if (mon.activeMoveActions > 0) continue; }
    if (kind === 'protect' || kind === 'wide' || kind === 'quick') { if (mon.volatiles && mon.volatiles['stall']) continue; }
    if (m.id === 'suckerpunch' && false) continue;
    const base = { type: 'move', sideIdx, slot, mon, id: m.id, idx: m.idx, mvd, kind, mega: canMega };
    if (m.notarget) {
      const tu = targetUnits(ctx, sideIdx, slot, mvd, NEEDS_TARGET.has(mvd.target) ? 1 : 0) || [foeIdx * 2];
      out.push(Object.assign({}, base, { tloc: null, targets: [tu[0]], single: true, spread: false }));
    } else if (NEEDS_TARGET.has(mvd.target)) {
      const locs = [];
      if (m.id === 'beatup') {
        const al = ctx.real.sides[sideIdx].active[1 - slot];
        if (alive(al) && ctx.mon(al).ability === 'justified') {
          out.push(Object.assign({}, base, { kind: 'allyboost', tloc: -(1 - slot) - 1, targets: [sideIdx * 2 + 1 - slot], single: true, spread: false }));
        }
      }
      if (mvd.target === 'adjacentAlly') locs.push(-(1 - slot) - 1);
      else for (let s = 0; s < 2; s++) if (alive(ctx.real.sides[foeIdx].active[s])) locs.push(s + 1);
      for (const tloc of locs) {
        const tu = targetUnits(ctx, sideIdx, slot, mvd, tloc);
        if (!tu) continue;
        out.push(Object.assign({}, base, { tloc, targets: tu, single: true, spread: false }));
      }
    } else {
      const tu = targetUnits(ctx, sideIdx, slot, mvd, 0);
      if (!tu) continue;
      out.push(Object.assign({}, base, { tloc: null, targets: tu, single: false, spread: (mvd.target === 'allAdjacentFoes' || mvd.target === 'allAdjacent') && tu.length > 1 }));
    }
  }
  return out;
}

// ---------- the turn simulator ----------
function baseUnits(ctx) {
  const U = [];
  for (let si = 0; si < 2; si++) for (let s = 0; s < 2; s++) {
    const mon = ctx.real.sides[si].active[s];
    if (!alive(mon)) { U.push(null); continue; }
    U.push(newUnit(ctx, mon));
  }
  return U;
}
function newUnit(ctx, mon) {
  const sm = ctx.mon(mon);
  return { mon, hp: mon.hp, maxhp: mon.maxhp, alive: 1, prot: 0, flinch: 0, dealt: 0, acted: false, hh: 0,
    spd: ctx.speed(mon), val: monValue(mon), sash: (mon.item === 'focussash' || mon.ability === 'sturdy') && mon.hp >= mon.maxhp, abil: sm.ability, item: sm.item };
}

function fasterFrac(ctx, sideIdx, mult) {
  let n = 0, f = 0;
  for (const a of ctx.real.sides[sideIdx].active) for (const b of ctx.real.sides[1 - sideIdx].active) {
    if (!alive(a) || !alive(b)) continue;
    n++; const sa = ctx.mon(a).getStat('spe') * mult, sb = ctx.mon(b).getStat('spe');
    if (sa > sb) f++; else if (sa === sb) f += 0.5;
  }
  return n ? f / n : 0.5;
}

// How much the bot values moves whose payoff comes over several turns (Tailwind, Trick Room, redirection, Fake Out tempo).
// 0 = the original values, 1 = tuned, 2 = tuned further (the default: Fake Out, Tailwind and Follow Me get used about as often as players use them). Set through opts.support.
const DEFAULT_SUPPORT = 2;
function supportLevel(ctx) { const v = ctx && ctx.opts && ctx.opts.support; return v == null ? DEFAULT_SUPPORT : v; }

function supportBonus(ctx, act, sideIdx) {
  const mvd = act.mvd, id = mvd.id, mon = act.mon;
  const SUP = supportLevel(ctx);
  const sd = ctx.real.sides[sideIdx], fd = ctx.real.sides[1 - sideIdx];
  const fa = fd.active.filter(alive);
  if (id === 'tailwind') {
    if (sd.sideConditions['tailwind']) return 0;
    const gain = fasterFrac(ctx, sideIdx, 2) - fasterFrac(ctx, sideIdx, 1);
    // it lasts four turns, so one turn of attacking is a poor trade for it when the speed doubling matters
    return (SUP ? 0.1 + 0.6 * gain + SUP * (0.2 + 0.8 * gain) : 0.1 + 0.6 * gain) * ctx.P.tailwindMul;
  }
  if (id === 'trickroom') {
    const f = fasterFrac(ctx, sideIdx, 1);
    const tr = ctx.real.field.pseudoWeather['trickroom'];
    const k = 0.7 * (1 + SUP) * ctx.P.trickRoomMul;
    return tr ? k * (2 * f - 1) : k * (1 - 2 * f) - 0.05;
  }
  if (id === 'auroraveil') {
    if (sd.sideConditions['auroraveil']) return 0;
    return ctx.sc.field.isWeather(['snow', 'hail', 'snowscape']) ? 0.5 : 0;
  }
  if (id === 'reflect' || id === 'lightscreen') return sd.sideConditions[id] ? 0 : ctx.P.screenValue;
  if (id === 'haze') { let s = 0; for (const f of fa) for (const k in f.boosts) s += Math.max(0, f.boosts[k]); for (const m of sd.active) if (alive(m)) for (const k in m.boosts) s -= Math.min(0, m.boosts[k]); return s >= 2 ? 0.4 : 0; }
  if (id === 'encore') {
    const t = fd.active[act.tloc - 1]; if (!t || !t.lastMove) return 0.05;
    const lm = t.lastMove; return (lm.category === 'Status' || PROTECT_IDS.has(lm.id) || lm.id === 'fakeout') ? 0.4 : 0.1;
  }
  if (id === 'taunt') {
    const t = fd.active[act.tloc - 1]; if (!t) return 0;
    const keys = ['tailwind', 'trickroom', 'followme', 'ragepowder', 'helpinghand', 'auroraveil', 'reflect', 'lightscreen', 'calmmind', 'nastyplot', 'swordsdance', 'quiverdance', 'bulkup'];
    return t.moveSlots.some(m => keys.includes(m.id)) ? 0.35 : 0.05;
  }
  if (mvd.status && act.targets) {
    const t = ctx.real.sides[act.targets[0] >> 1].active[act.targets[0] & 1];
    if (!t || t.status) return 0;
    if (mvd.flags.powder && t.hasType('Grass')) return 0;
    if (mvd.status === 'par' && (t.hasType('Electric') || t.hasType('Ground'))) return 0;
    if (mvd.status === 'brn' && t.hasType('Fire')) return 0;
    const acc = mvd.accuracy === true ? 1 : mvd.accuracy / 100;
    const v = mvd.status === 'slp' ? 0.7 : mvd.status === 'par' ? 0.35 : mvd.status === 'brn' ? 0.35 : 0.2;
    return v * acc * ctx.P.statusMul;
  }
  if (mvd.target === 'self' && mvd.boosts) {
    let off = 0, oth = 0;
    for (const k in mvd.boosts) {
      const cur = mon.boosts[k] || 0; const gain = Math.max(0, Math.min(mvd.boosts[k], 6 - cur)); if (cur >= 3 && k !== 'spe') continue;
      if (SETUP_OFF.includes(k)) {
        const physical = mon.getStat('atk', true, true) >= mon.getStat('spa', true, true);
        if ((k === 'atk') === physical) off += gain; else off += 0.2 * gain;
      } else oth += gain * (k === 'spe' ? 0.5 : 0.3);
    }
    let pot = 0.3; let cnt = 0;
    for (const f of fa) { let best = 0; for (const ms of mon.moveSlots) { const d = ctx.dmg(mon, ms.id, f, false); if (d) best = Math.max(best, d.per * d.hits * d.acc / f.maxhp); } pot += best; cnt++; }
    pot = clamp(cnt ? 0.3 + (pot - 0.3) / cnt : 0.3, 0.3, 1.2);
    return (0.2 * off * pot + 0.05 * oth) * ctx.P.setupMul;
  }
  if (mvd.id === 'partingshot') return 0.28;
  return 0;
}

function simTurn(ctx, U0, acts, mySide) {
  const U = U0.map(u => u && Object.assign({}, u));
  const side = [{ red: null, wide: 0, quick: 0 }, { red: null, wide: 0, quick: 0 }];
  const bonus = [0, 0];
  // switches
  for (const a of acts) if (a.type === 'switch') {
    const u = a.sideIdx * 2 + a.slot;
    U[u] = newUnit(ctx, a.mon); bonus[a.sideIdx] -= ctx.P.switchCost;
  }
  const evs = [];
  for (const a of acts) if (a.type === 'move') {
    const u = a.sideIdx * 2 + a.slot; if (!U[u]) continue;
    evs.push({ u, a, pr: ctx.prio(U[u].mon, a.id), sp: U[u].spd });
  }
  const trick = ctx.real.field.pseudoWeather['trickroom'];
  evs.sort((x, y) => (y.pr - x.pr) || (y.sp - x.sp));
  const actOf = {}; for (const e of evs) actOf[e.u] = e.a;
  for (const e of evs) {
    const un = U[e.u]; const a = e.a; const si = e.u >> 1;
    un.acted = true;
    const w = un.alive * (1 - un.flinch);
    if (w < 0.002) continue;
    const kind = a.kind;
    if (kind === 'protect') { un.prot = Math.max(un.prot, w); bonus[si] -= ctx.P.protectCost * w; continue; }
    if (kind === 'wide') { side[si].wide = Math.max(side[si].wide, w); continue; }
    if (kind === 'quick') { side[si].quick = Math.max(side[si].quick, w); continue; }
    if (kind === 'redirect') {
      side[si].red = { u: e.u, p: w };
      // the partner gets a free turn: worth something even before counting the damage that is soaked up
      const SUPr = supportLevel(ctx); const pa = U[si * 2 + 1 - (e.u & 1)];
      if (SUPr && pa && pa.alive > 0.5) bonus[si] += SUPr * 0.2 * ctx.P.redirectMul * w;
      continue;
    }
    if (kind === 'allyboost') {
      const ai = si * 2 + 1 - (e.u & 1); const au = U[ai];
      if (au && au.alive > 0.5) {
        const sdp = ctx.real.sides[si].pokemon; let n = 0; for (const p of sdp) if (!p.fainted && !p.status) n++;
        const cur = au.mon.boosts.atk || 0; const gain = Math.max(0, Math.min(n, 6 - cur));
        const eff = w * (1 - au.prot);
        if (gain > 0 && eff > 0) {
          if (!au.acted) au.atkMult = (au.atkMult || 1) * (1 + eff * ((2 + cur + gain) / (2 + cur) - 1));
          bonus[si] += eff * 0.14 * gain;
          au.hp = Math.max(1, au.hp - eff * 0.06 * au.maxhp); au.dealt += eff * 0.06;
        }
      }
      continue;
    }
    if (kind === 'helping') { const al = U[si * 2 + 1 - (e.u & 1)]; if (al && !al.acted) al.hh = Math.max(al.hh, w); continue; }
    if (kind === 'status') { bonus[si] += w * supportBonus(ctx, a, si); if (a.mvd.heal) { un.dealt -= w * Math.min(0.5, 1 - un.hp / un.maxhp); } continue; }
    // damaging
    let targets = a.targets.map(t => [t, 1]);
    if (a.single) {
      const t = a.targets[0], ts = t >> 1;
      if (ts !== si) {
        const rd = side[ts].red;
        if (rd && rd.u !== t && U[rd.u] && U[rd.u].alive > 0) targets = [[rd.u, rd.p], [t, 1 - rd.p]];
        const type = a.mvd.type;
        if (type === 'Electric' || type === 'Water') {
          const ab = type === 'Electric' ? 'lightningrod' : 'stormdrain';
          for (let s = 0; s < 2; s++) { const ru = ts * 2 + s; if (ru !== t && U[ru] && U[ru].abil === ab) targets = [[ru, 1]]; }
        }
      }
    }
    const pr = e.pr;
    let totalDealtToFoe = 0;
    for (const [t, wt] of targets) {
      const tu = U[t]; if (!tu || tu.alive < 0.002) continue;
      const ts = t >> 1;
      if (ts === si && t === e.u) continue;
      let pb = 0;
      if (ts !== si || true) {
        if (a.id !== 'feint') pb = tu.prot;
        if (a.spread || a.mvd.target === 'allAdjacentFoes') pb = Math.max(pb, side[ts].wide);
        if (pr > 0) pb = Math.max(pb, side[ts].quick);
        if (pr > 0 && ts !== si) {
          for (let s = 0; s < 2; s++) { const x = U[ts * 2 + s]; if (x && x.alive > 0.5 && PRIO_BLOCK_ABIL.has(x.abil)) pb = 1; }
        }
      }
      if (a.id === 'suckerpunch') {
        const ta = actOf[t]; if (!ta || ta.kind !== 'dmg' || tu.acted) continue;
      }
      const d = ctx.dmg(un.mon, a.id, tu.mon, a.spread);
      if (!d || !d.per) continue;
      if ((a.id === 'fakeout' || a.id === 'firstimpression') && !tu.acted && supportLevel(ctx)) bonus[si] += supportLevel(ctx) * 0.22 * ctx.P.fakeOutMul * w * wt * (1 - pb) * d.acc; // tempo: the target loses its turn and the partner acts freely
      const eff = w * wt * (1 - pb) * d.acc;
      if (eff <= 0) continue;
      let hh = (un.hh > 0) ? 1 + 0.5 * un.hh : 1;
      if (un.atkMult && a.mvd.category === 'Physical') hh *= un.atkMult;
      const avg = d.per * d.hits * hh;
      const tmax = avg * 100 / 92, tmin = avg * 85 / 92;
      const hpb = tu.hp;
      let pKO = clamp((tmax - hpb + 1) / (tmax - tmin + 1), 0, 1) * (hpb > 0 ? 1 : 0);
      let dealtAbs = Math.min(avg, hpb);
      if (tu.sash && hpb >= tu.maxhp * 0.99) { pKO = 0; dealtAbs = Math.min(avg, hpb - 1); tu.sash = false; }
      tu.dealt += eff * dealtAbs / tu.maxhp;
      tu.hp = Math.max(0, hpb - eff * avg);
      tu.alive *= (1 - eff * pKO);
      if (ts !== si) totalDealtToFoe += eff * dealtAbs;
      const mvd = a.mvd;
      // flinch
      if (!tu.acted) {
        let fl = 0;
        if (a.id === 'fakeout' || a.id === 'firstimpression') fl = 1;
        else if (mvd.secondary && mvd.secondary.volatileStatus === 'flinch') fl = (mvd.secondary.chance || 0) / 100;
        if (tu.abil === 'innerfocus' || tu.abil === 'shielddust') fl = 0;
        if (fl) tu.flinch = 1 - (1 - tu.flinch) * (1 - eff * fl);
      }
      // recoil / drain / life orb
      if (mvd.recoil) un.dealt += eff * dealtAbs * mvd.recoil[0] / mvd.recoil[1] / un.maxhp;
      if (mvd.drain) un.dealt -= eff * dealtAbs * mvd.drain[0] / mvd.drain[1] / un.maxhp;
      if (un.item === 'lifeorb') un.dealt += 0.1 * eff;
      if (mvd.selfSwitch) bonus[si] += 0.05 * w;
      // status secondary (Dire Claw, etc) small bonus
      if (mvd.secondary && mvd.secondary.status && ts !== si) bonus[si] += 0.05 * eff * (mvd.secondary.chance || 0) / 100;
      // Justified etc: dark move hits justified target
      if (tu.abil === 'justified' && mvd.type === 'Dark') bonus[ts] += 0.08 * eff;
    }
    if (a.mvd.boosts && a.mvd.target === 'self') { /* e.g. Close Combat self-drop approx */ }
    if (a.id === 'closecombat' || a.id === 'superpower' || a.id === 'dracometeor' || a.id === 'overheat' || a.id === 'leafstorm' || a.id === 'makeitrain') bonus[si] -= ctx.P.recoilCost * w;
    if (a.id === 'rockslide' ) { /* flinch handled */ }
  }
  let score = 0;
  for (let u = 0; u < 4; u++) {
    const x = U[u]; if (!x) continue;
    const loss = x.dealt + ctx.P.ko * (1 - x.alive);
    if ((u >> 1) === mySide) score -= x.val * loss; else score += x.val * loss;
  }
  score += bonus[mySide] - bonus[1 - mySide];
  return score;
}

// ---------- decision making ----------
function benchMons(side) { return side.pokemon.filter((m, i) => i >= side.active.length && !m.fainted && m.hp > 0); }

function benchScore(ctx, mySideIdx, bm) {
  const foe = ctx.real.sides[1 - mySideIdx];
  let s = 0;
  for (const f of foe.active) {
    if (!alive(f)) continue;
    let off = 0, def = 0;
    for (const ms of bm.moveSlots) { const d = ctx.dmg(bm, ms.id, f, false); if (d) off = Math.max(off, d.per * d.hits * d.acc / f.maxhp); }
    for (const ms of f.moveSlots) { const d = ctx.dmg(f, ms.id, bm, false); if (d) def = Math.max(def, d.per * d.hits * d.acc / bm.maxhp); }
    s += Math.min(off, 1.2) - ctx.P.benchDef * Math.min(def, 1.2);
  }
  return s + ctx.P.benchHp * bm.hp / bm.maxhp;
}

function chooseForceSwitch(battle, side, req, opts) {
  const mySideIdx = side.n;
  const ctx = new Ctx(battle, false, opts);
  const bench = benchMons(side);
  const picks = [];
  const used = new Set();
  const parts = [];
  for (let i = 0; i < req.forceSwitch.length; i++) {
    if (!req.forceSwitch[i]) { parts.push('pass'); continue; }
    let best = null, bs = -1e9;
    for (const bm of bench) {
      if (used.has(bm.position)) continue;
      const sc = benchScore(ctx, mySideIdx, bm);
      if (sc > bs) { bs = sc; best = bm; }
    }
    if (!best) { parts.push('pass'); continue; }
    used.add(best.position);
    parts.push('switch ' + (best.position + 1));
  }
  return parts.join(', ');
}

function chooseActive(battle, side, req, rng, opts) {
  const mySideIdx = side.n, foeIdx = 1 - mySideIdx;
  const ctx = new Ctx(battle, false, opts);
  const U0 = baseUnits(ctx);
  const bench = benchMons(side);
  // my candidate actions per slot
  const cand = [[], []];
  for (let s = 0; s < 2; s++) {
    const mon = side.active[s];
    if (!alive(mon)) continue;
    const reqA = req.active[s];
    if (!reqA) continue;
    const mv = enumMoves(ctx, mySideIdx, s, reqA);
    // quick scores
    for (const a of mv) a.q = simTurn(ctx, U0, [a], mySideIdx);
    mv.sort((x, y) => y.q - x.q);
    const keep = []; const seenIds = new Map();
    for (const a of mv) {
      const c = (seenIds.get(a.id) || 0);
      if (c >= 2) continue; // at most two targets per move
      if (keep.length < 6 || a.kind === 'protect' || (a.kind === 'status' && a.q > 0.08) || a.kind === 'redirect' || a.kind === 'helping') { keep.push(a); seenIds.set(a.id, c + 1); }
    }
    cand[s] = keep;
    // switch option (best bench by matchup), only if not trapped
    if (bench.length && !reqA.trapped && !reqA.maybeTrapped) {
      let best = null, bs = -1e9;
      for (const bm of bench) { const sc = benchScore(ctx, mySideIdx, bm); if (sc > bs) { bs = sc; best = bm; } }
      if (best) cand[s].push({ type: 'switch', sideIdx: mySideIdx, slot: s, mon: best, idx: best.position + 1, q: -9 });
    }
  }
  // foe predictions
  const foeOpts = [[], []];
  for (let s = 0; s < 2; s++) {
    const mon = ctx.real.sides[foeIdx].active[s];
    if (!alive(mon)) continue;
    const mv = enumMoves(ctx, foeIdx, s, null);
    for (const a of mv) a.q = simTurn(ctx, U0, [a], foeIdx);
    mv.sort((x, y) => y.q - x.q);
    const top = mv.slice(0, 3);
    const prot = mv.find(a => a.kind === 'protect');
    if (prot && !top.includes(prot)) top.push(prot);
    // probabilities: softmax on q with protect floor
    const beta = ctx.P.foeBeta; let mx = Math.max(...top.map(a => a.q));
    let z = 0; for (const a of top) { a.p = Math.exp(beta * (a.q - mx)); z += a.p; }
    for (const a of top) a.p /= z;
    if (prot) { prot.p = Math.max(prot.p, ctx.P.protectFloor); let z2 = 0; for (const a of top) z2 += a.p; for (const a of top) a.p /= z2; }
    foeOpts[s] = top;
  }
  const foeCombos = [];
  const f0 = foeOpts[0].length ? foeOpts[0] : [null], f1 = foeOpts[1].length ? foeOpts[1] : [null];
  for (const a of f0) for (const b of f1) foeCombos.push({ acts: [a, b].filter(Boolean), p: (a ? a.p : 1) * (b ? b.p : 1) });
  foeCombos.sort((x, y) => y.p - x.p);
  const fc = foeCombos.slice(0, 6); let zc = 0; for (const c of fc) zc += c.p; for (const c of fc) c.p /= zc;

  const c0 = cand[0].length ? cand[0] : [null], c1 = cand[1].length ? cand[1] : [null];
  let best = null, bestScore = -1e9;
  const scored = [];
  for (const a of c0) for (const b of c1) {
    if (a && b && a.type === 'switch' && b.type === 'switch' && a.mon === b.mon) continue;
    if (a && b && a.mega && b.mega && a.type === 'move' && b.type === 'move') { /* only one may mega: handled at string build */ }
    const acts = [a, b].filter(Boolean);
    let sc = 0;
    for (const c of fc) sc += c.p * simTurn(ctx, U0, acts.concat(c.acts), mySideIdx);
    if (opts && opts.noise) sc += (rng() - 0.5) * opts.noise;
    scored.push({ a, b, sc });
    if (sc > bestScore) { bestScore = sc; best = { a, b }; }
  }
  if (!best) return 'default';
  const build = (act, megaOk) => {
    if (!act) return 'pass';
    if (act.type === 'switch') return 'switch ' + act.idx;
    let s = 'move ' + act.idx; if (act.tloc !== null && act.tloc !== undefined) s += ' ' + act.tloc;
    if (act.mega && megaOk) s += ' mega';
    return s;
  };
  let megaUsed = false;
  const parts = [];
  for (const act of [best.a, best.b]) {
    const ok = !megaUsed && act && act.type === 'move' && act.mega;
    parts.push(build(act, ok));
    if (ok) megaUsed = true;
  }
  if (opts && opts.log) opts.log({ turn: battle.turn, side: side.name, parts, bestScore, a: best.a && (best.a.id || 'sw'), b: best.b && (best.b.id || 'sw') });
  return parts.join(', ');
}

// ---------- team preview ----------
function roleFlags(mon) {
  const ids = mon.moveSlots ? mon.moveSlots.map(m => m.id) : mon.moves.map(m => m.replace(/[^a-z0-9]/g, ''));
  return {
    speedCtl: ids.includes('tailwind') || ids.includes('trickroom'),
    fakeOut: ids.includes('fakeout'),
    redirect: ids.includes('followme') || ids.includes('ragepowder'),
    help: ids.includes('helpinghand'),
    intimidate: mon.ability === 'intimidate' || mon.baseAbility === 'intimidate',
    screens: ids.includes('auroraveil') || ids.includes('reflect') || ids.includes('lightscreen'),
    mega: false,
  };
}

function choosePreview(battle, side, req, rng, opts) {
  const si = side.n;
  const ctx = new Ctx(battle, true, opts);
  const P = ctx.P;
  const mine = side.pokemon, foe = side.foe.pokemon;
  const n = mine.length, m = foe.length;
  // apply mega-form stats in the scratch for mons holding Mega Stones
  for (const sd of ctx.sc.sides) for (const p of sd.pokemon) {
    try { const it = ctx.sc.dex.items.get(p.item); if (it.megaStone) { const ms = typeof it.megaStone === 'string' ? it.megaStone : it.megaStone[p.species.name]; if (ms) p.formeChange(ms, null, true); } } catch (e) { /* ignore */ }
  }
  const off = [], def = [];
  for (let i = 0; i < n; i++) { off.push([]); for (let j = 0; j < m; j++) {
    let o = 0; for (const ms of mine[i].moveSlots) { const d = ctx.dmg(mine[i], ms.id, foe[j], false); if (d) o = Math.max(o, d.per * d.hits * d.acc / foe[j].maxhp); }
    off[i].push(Math.min(o, 1.3)); } }
  for (let j = 0; j < m; j++) { def.push([]); for (let i = 0; i < n; i++) {
    let o = 0; for (const ms of foe[j].moveSlots) { const d = ctx.dmg(foe[j], ms.id, mine[i], false); if (d) o = Math.max(o, d.per * d.hits * d.acc / mine[i].maxhp); }
    def[j].push(Math.min(o, 1.3)); } }
  const spd = (p) => { try { return ctx.mon(p).getStat('spe'); } catch (e) { return 0; } };
  const mat = [];
  for (let i = 0; i < n; i++) { mat.push([]); for (let j = 0; j < m; j++) {
    const fast = spd(mine[i]) > spd(foe[j]) ? P.fastUp : P.fastDown;
    mat[i].push(off[i][j] - P.matchDef * def[j][i] + fast); } }
  // foe threat weights
  const w = []; for (let j = 0; j < m; j++) { let t = 0; for (let i = 0; i < n; i++) t += def[j][i]; w.push(1 + P.threatW * t / n); }
  const roles = mine.map(roleFlags);
  const megaIdx = new Set(); for (let i = 0; i < n; i++) { try { const it = ctx.sc.dex.items.get(mine[i].item); if (it.megaStone) megaIdx.add(i); } catch (e) { /* ignore */ } }
  const roleBonus = (i) => { const r = roles[i]; return 0.30 * r.speedCtl + 0.22 * r.fakeOut + 0.2 * r.redirect + 0.08 * r.help + 0.1 * r.intimidate + 0.12 * r.screens; };
  let bestCombo = null, bs = -1e9;
  const idx = [...Array(n).keys()];
  const combos = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) combos.push([a, b, c, d]);
  const mustIdx = (opts && opts.must) ? mine.map((p, i) => opts.must.includes(p.species.id) ? i : -1).filter(i => i >= 0) : [];
  for (const cb of combos) {
    if (mustIdx.length && !mustIdx.every(i => cb.includes(i))) continue;
    let s = 0;
    for (let j = 0; j < m; j++) { let best = -9, second = -9; for (const i of cb) { const v = mat[i][j]; if (v > best) { second = best; best = v; } else if (v > second) second = v; } s += w[j] * (best + P.secondW * second); }
    for (const i of cb) s += P.roleW * roleBonus(i);
    const megas = cb.filter(i => megaIdx.has(i)).length; if (megas >= 2) s -= 0.5 * (megas - 1); if (megas === 0) s -= P.noMega;
    // keep at most one of each speed-control duplicates
    if (opts && opts.noise) s += (rng() - 0.5) * opts.noise;
    if (s > bs) { bs = s; bestCombo = cb; }
  }
  // choose leads
  const lead = (i) => { let t = 0; for (let j = 0; j < m; j++) t += mat[i][j]; return t / m + P.leadRoleW * roleBonus(i); };
  let bestPair = null, bps = -1e9;
  for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
    const i = bestCombo[a], j = bestCombo[b];
    let s = lead(i) + lead(j);
    const ri = roles[i], rj = roles[j];
    if ((ri.fakeOut || ri.redirect || ri.speedCtl) && !(rj.fakeOut || rj.redirect || rj.speedCtl)) s += P.leadPair;
    if ((rj.fakeOut || rj.redirect || rj.speedCtl) && !(ri.fakeOut || ri.redirect || ri.speedCtl)) s += P.leadPair;
    if (ri.speedCtl && rj.speedCtl) s -= 0.2;
    if (ri.redirect && rj.help || rj.redirect && ri.help) s += 0.1;
    if (opts && opts.leadSynergy && mine[i].species.id === 'virizion' && mine[j].species.id === 'maushold' || opts && opts.leadSynergy && mine[j].species.id === 'virizion' && mine[i].species.id === 'maushold') s += opts.leadSynergy;
    if (s > bps) { bps = s; bestPair = [i, j]; }
  }
  const rest = bestCombo.filter(i => !bestPair.includes(i));
  const order = bestPair.concat(rest).map(i => i + 1);
  return 'team ' + order.join('');
}

function decide(battle, side, rng, opts) {
  const req = side.activeRequest;
  if (!req || req.wait) return '';
  try {
    if (req.teamPreview) return choosePreview(battle, side, req, rng, opts);
    if (req.forceSwitch) return chooseForceSwitch(battle, side, req, opts);
    if (req.active) return chooseActive(battle, side, req, rng, opts);
  } catch (e) {
    if (opts && opts.throwErrors) throw e;
    return 'default';
  }
  return 'default';
}

globalThis.Bot = { decide, Ctx, PARAM_DEFAULTS, PARAM_RANGE, resolveParams };

})();
