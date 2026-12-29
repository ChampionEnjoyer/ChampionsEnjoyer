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

// Extra game knowledge (opts.knowledge: 2 = everything, the default; 1 = only the first set below; 0 = the bot exactly as it played before any of this, for comparing).
// LEVEL 1
//   Disguise: the first hit on an intact Mimikyu only pops the disguise (it then costs 1/8 of its HP); Mold Breaker ignores it
//   status moves: not wasted on Good as Gold / Magic Bounce / status-immune targets, Prankster vs Dark types;
//     burn valued by how physical the target is, paralysis by whether the target is faster than the bot's side
//   secondary stat drops (Icy Wind, Snarl, Electroweb ...), and Intimidate when a Pokémon switches in, are worth a little
// LEVEL 2 (needs knowledge 2)
//   Substitute (blocks hits and status moves until broken), Counter / Mirror Coat / Metal Burst / Comeuppance (they send back what the user took),
//   Destiny Bond (whoever knocks the user out goes down too), Perish Song (a Pokémon on its last count should switch out)
//   weather and terrain (moves and the abilities that set them), entry hazards, stat-lowering and ally-boosting status moves, confusion, Leech Seed, Yawn,
//   recovery that depends on weather or on the bench (Synthesis, Rest, Wish, Pain Split, Heal Pulse), Roar and Whirlwind, Trick, Skill Swap and the other ability moves
const KNOWLEDGE_DEFAULT = 2;
function know(ctx) { const v = ctx && ctx.opts && ctx.opts.knowledge; return v == null ? KNOWLEDGE_DEFAULT : v; }
const IGNORE_ABILITY = new Set(['moldbreaker', 'teravolt', 'turboblaze']);
const STATUS_WALL = new Set(['goodasgold', 'magicbounce']);       // status moves aimed at these do nothing useful
const COND_WALL = new Set(['purifyingsalt', 'comatose']);          // these cannot be given a status condition
const STATUS_LIKES = new Set(['guts', 'quickfeet', 'marvelscale', 'poisonheal', 'magicguard', 'flareboost', 'toxicboost']);
const NO_SLEEP = new Set(['insomnia', 'vitalspirit', 'sweetveil']);   // (this format has no Sleep Clause, so a second sleeper is allowed)
const NO_BURN = new Set(['waterveil', 'waterbubble', 'flashfire', 'wellbakedbody']);
const NO_PSN = new Set(['immunity', 'pastelveil']);
const NO_INTIMIDATE = new Set(['clearbody', 'whitesmoke', 'fullmetalbody', 'innerfocus', 'oblivious', 'owntempo', 'scrappy', 'guarddog', 'hypercutter', 'mirrorarmor']);
const NO_DROP = new Set(['clearbody', 'whitesmoke', 'fullmetalbody', 'shielddust', 'mirrorarmor']);
// an intact Disguise on this Pokémon (a real or scratch Pokémon)
function disguiseIntact(mon) { return !!mon && mon.ability === 'disguise' && mon.species && mon.species.id === 'mimikyu'; }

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
    // Choice items (and anything else that locks a move) need a "current move" while the calculation runs. Without one the engine throws, the
    // catch below turned it into "0 damage", and a Choice Band/Specs/Scarf holder looked harmless on the turn it came in.
    const K = know(this), hadLock = !!(a.volatiles && a.volatiles['choicelock']);
    const save = K ? [sc.activeMove, sc.activePokemon, sc.activeTarget] : null;
    if (K) { sc.activeMove = mv; sc.activePokemon = a; sc.activeTarget = d; }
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
    if (K) {
      [sc.activeMove, sc.activePokemon, sc.activeTarget] = save;
      if (!hadLock && a.volatiles && a.volatiles['choicelock']) delete a.volatiles['choicelock']; // the calculation must not leave the scratch Pokémon locked into a move
    }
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
      if (know(ctx) >= 2 && m.id === 'healpulse' && alive(ctx.real.sides[sideIdx].active[1 - slot])) locs.push(-(1 - slot) - 1);
      for (const tloc of locs) {
        const tu = targetUnits(ctx, sideIdx, slot, mvd, tloc);
        if (!tu) continue;
        out.push(Object.assign({}, base, { tloc, targets: tu, single: true, spread: false }));
      }
    } else if (know(ctx) >= 2 && COUNTER_IDS.has(m.id)) {
      // Counter, Mirror Coat, Metal Burst and Comeuppance pick their own target: the Pokémon that hit the user
      out.push(Object.assign({}, base, { kind: 'counter', tloc: null, targets: [], single: false, spread: false }));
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
    spd: ctx.speed(mon), val: monValue(mon), sash: (mon.item === 'focussash' || mon.ability === 'sturdy') && mon.hp >= mon.maxhp, abil: sm.ability, item: sm.item,
    disg: know(ctx) && disguiseIntact(sm) ? 1 : 0,
    // level 2: Substitute (its HP left, and the chance it is still up), Destiny Bond, a Perish Song count of 1, and what the Pokémon has been hit for so far this turn (for Counter and the like)
    sub: know(ctx) >= 2 && sm.volatiles && sm.volatiles.substitute ? (sm.volatiles.substitute.hp || 0) : 0, subP: know(ctx) >= 2 && sm.volatiles && sm.volatiles.substitute ? 1 : 0,
    bond: know(ctx) >= 2 && sm.volatiles && sm.volatiles.destinybond ? 1 : 0,
    perish1: know(ctx) >= 2 && sm.volatiles && sm.volatiles.perishsong && sm.volatiles.perishsong.duration <= 1 ? 1 : 0,
    physIn: 0, specIn: 0, anyIn: 0, physFrom: -1, specFrom: -1, anyFrom: -1 };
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

// ---------- knowledge level 2: tables and helpers ----------
const COUNTER_IDS = new Set(['counter', 'mirrorcoat', 'metalburst', 'comeuppance']);
// weather / terrain: [kind, id]
const FIELD_MOVES = { raindance: ['w', 'raindance'], sunnyday: ['w', 'sunnyday'], sandstorm: ['w', 'sandstorm'], snowscape: ['w', 'snowscape'],
  grassyterrain: ['t', 'grassyterrain'], electricterrain: ['t', 'electricterrain'], psychicterrain: ['t', 'psychicterrain'], mistyterrain: ['t', 'mistyterrain'] };
const ABILITY_FIELD = { drought: ['w', 'sunnyday'], orichalcumpulse: ['w', 'sunnyday'], drizzle: ['w', 'raindance'], sandstream: ['w', 'sandstorm'], snowwarning: ['w', 'snowscape'],
  electricsurge: ['t', 'electricterrain'], hadronengine: ['t', 'electricterrain'], grassysurge: ['t', 'grassyterrain'], psychicsurge: ['t', 'psychicterrain'], mistysurge: ['t', 'mistyterrain'] };
// roughly how much a Pokémon gains from having this ability (used to judge Skill Swap, Gastro Acid, Role Play and the like)
const ABILITY_SCORE = { hugepower: 0.9, purepower: 0.9, speedboost: 0.6, intimidate: 0.55, prankster: 0.6, magicbounce: 0.6, goodasgold: 0.5, regenerator: 0.5,
  multiscale: 0.45, adaptability: 0.4, protean: 0.4, libero: 0.4, sheerforce: 0.3, moldbreaker: 0.3, technician: 0.3, unaware: 0.3, fluffy: 0.3, thickfat: 0.25, levitate: 0.25,
  lightningrod: 0.3, stormdrain: 0.3, defiant: 0.3, competitive: 0.3, drought: 0.35, drizzle: 0.35, sandstream: 0.3, snowwarning: 0.3, electricsurge: 0.3, grassysurge: 0.3, psychicsurge: 0.3,
  mistysurge: 0.2, orichalcumpulse: 0.4, hadronengine: 0.4, sapsipper: 0.2, voltabsorb: 0.2, waterabsorb: 0.2, flashfire: 0.15, intrepidsword: 0.2, dauntlessshield: 0.2, guts: 0.3,
  toughclaws: 0.3, strongjaw: 0.3, galewings: 0.3, parentalbond: 0.5, supremeoverlord: 0.4, beadsofruin: 0.4, swordofruin: 0.4, tabletsofruin: 0.4, vesselofruin: 0.4, disguise: 0.35,
  truant: -0.8, slowstart: -0.6, defeatist: -0.5, klutz: -0.4, stall: -0.3, normalize: -0.2, comatose: 0.1 };
// item values for Trick / Switcheroo: >0 helps the holder, <0 hurts
function itemScore(item, holder) {
  if (!item) return 0;
  const sm = holder && holder.moveSlots ? holder.moveSlots : [];
  let status = 0; for (const m of sm) { if (m.id === 'protect' || m.id === 'detect') status++; }
  if (item.startsWith('choice')) return status ? -0.1 : 0.2;
  const T = { lifeorb: 0.2, leftovers: 0.12, sitrusberry: 0.1, focussash: 0.15, assaultvest: 0.15, safetygoggles: 0.08, rockyhelmet: 0.06, lumberry: 0.1, covertcloak: 0.08, clearamulet: 0.08,
    flameorb: -0.2, toxicorb: -0.2, stickybarb: -0.25, ironball: -0.12, laggingtail: -0.2, blacksludge: holder && holder.hasType && holder.hasType('Poison') ? 0.12 : -0.2, widelens: 0.02, scopelens: 0.02 };
  return T[item] != null ? T[item] : 0.03;
}
// Stealth Rock, Spikes, Toxic Spikes and Sticky Web hurt (or slow) a Pokémon that switches in on the side that has them
function hazardCost(ctx, sideIdx, sm) {
  const sc = ctx.real.sides[sideIdx].sideConditions; if (!sc) return 0;
  if (sm.item === 'heavydutyboots') return 0;
  let c = 0;
  try {
    if (sc.stealthrock && sm.ability !== 'magicguard') { let m = 1; for (const t of sm.getTypes()) m *= Math.pow(2, ctx.sc.dex.getEffectiveness('Rock', t)); c += 0.125 * m; }
    const grounded = sm.isGrounded();
    if (grounded) {
      if (sc.spikes && sm.ability !== 'magicguard') c += [0, 0.125, 0.1667, 0.25][Math.min(3, sc.spikes.layers || 1)];
      if (sc.toxicspikes && !sm.hasType('Poison') && !sm.hasType('Steel')) c += 0.1 * (sc.toxicspikes.layers || 1);
      if (sc.stickyweb) c += 0.08;
    }
  } catch (e) { return 0; }
  return c;
}
// How much better the board gets for `sideIdx` if this weather or terrain is on: the change in the best damage each Pokémon can do, the speed order, and the chip damage.
// It asks the real damage calculator, so Swift Swim, Thunder in rain, Grassy Terrain, Solar Beam and the rest are counted without being listed.
function fieldSwing(ctx, sideIdx, eff) {
  const isW = eff[0] === 'w', name = eff[1], f = ctx.sc.field;
  if (isW ? f.weather === name : f.terrain === name) return 0;
  if (!ctx.swingMemo) ctx.swingMemo = new Map();
  const key = sideIdx + name; if (ctx.swingMemo.has(key)) return ctx.swingMemo.get(key);
  const sides = ctx.real.sides;
  const score = () => {
    let mine = 0, theirs = 0, fast = 0, np = 0, chip = 0, heal = 0;
    for (let s = 0; s < 2; s++) for (const att of sides[s].active) {
      if (!alive(att)) continue;
      const am = ctx.mon(att); let tot = 0, n = 0;
      for (const def of sides[1 - s].active) {
        if (!alive(def)) continue; let best = 0;
        for (const ms of am.moveSlots) { const d = ctx._dmg(att, ms.id, def, false); if (d) best = Math.max(best, Math.min(1, d.per * d.hits * d.acc / def.maxhp)); }
        tot += best; n++;
      }
      if (n) { if (s === sideIdx) mine += tot / n; else theirs += tot / n; }
      const sm = ctx.mon(att); const sgn = s === sideIdx ? -1 : 1;     // sandstorm chip on my side counts against me, on their side for me
      try {
        if (f.isWeather && f.isWeather('sandstorm') && !sm.hasType('Rock') && !sm.hasType('Ground') && !sm.hasType('Steel') && !['sandveil', 'sandrush', 'sandforce', 'overcoat', 'magicguard'].includes(sm.ability)) chip += sgn * 0.0625;
        if (f.isTerrain && f.isTerrain('grassyterrain') && sm.isGrounded()) heal += (s === sideIdx ? 1 : -1) * 0.0625;
      } catch (e) { /* ignore */ }
    }
    for (const a of sides[sideIdx].active) for (const b of sides[1 - sideIdx].active) if (alive(a) && alive(b)) {
      np++; const sa = ctx.mon(a).getActionSpeed(), sb = ctx.mon(b).getActionSpeed(); fast += sa > sb ? 1 : sa === sb ? 0.5 : 0;
    }
    return { mine, theirs, fast: np ? fast / np : 0.5, chip, heal };
  };
  const save = [f.weather, f.weatherState, f.terrain, f.terrainState];
  let swing = 0;
  try {
    const before = score();
    if (isW) { f.weather = name; f.weatherState = { id: name, duration: 5 }; } else { f.terrain = name; f.terrainState = { id: name, duration: 5 }; }
    const after = score();
    swing = (after.mine - before.mine) - (after.theirs - before.theirs) + 0.3 * (after.fast - before.fast) + (after.chip - before.chip) + (after.heal - before.heal);
  } catch (e) { swing = 0; }
  [f.weather, f.weatherState, f.terrain, f.terrainState] = save;
  ctx.swingMemo.set(key, swing);
  return swing;
}
// Worth to `sideIdx` of lowering these stats on foe `tm` (a negative stage in `boosts` helps the user); negative when it would help the foe (Defiant, Contrary)
function dropValue(ctx, tm, boosts, sideIdx) {
  if (!tm || !alive(tm) || NO_DROP.has(tm.ability)) return 0;
  const phys = tm.getStat('atk', true, true) >= tm.getStat('spa', true, true);
  const mySide = ctx.real.sides[sideIdx]; let mp = 0, mn = 0;
  for (const m of mySide.active) if (alive(m)) { mn++; if (m.getStat('atk', true, true) >= m.getStat('spa', true, true)) mp++; }
  const fp = mn ? mp / mn : 0.5;
  let v = 0, dropped = false;
  for (const k in boosts) {
    const st = -boosts[k]; if (st > 0) dropped = true;
    let wgt = 0.02;
    if (k === 'atk') wgt = phys ? 0.11 : 0.02;
    else if (k === 'spa') wgt = phys ? 0.02 : 0.11;
    else if (k === 'def') wgt = 0.02 + 0.05 * fp;
    else if (k === 'spd') wgt = 0.02 + 0.05 * (1 - fp);
    else if (k === 'spe') { let m = false; for (const a of mySide.active) if (alive(a) && tm.getStat('spe') > a.getStat('spe')) m = true; wgt = m ? 0.07 : 0.02; }
    const cur = tm.boosts[k] || 0, room = st > 0 ? cur + 6 : 6 - cur;
    v += wgt * (st > 0 ? Math.min(st, room) : Math.max(st, -room));
  }
  if (dropped && (tm.ability === 'defiant' || tm.ability === 'competitive')) v -= 0.22;
  if (tm.ability === 'contrary') v = -v;
  return v;
}
// Worth of raising these stats on one of the user's own Pokémon
function raiseValue(am, boosts) {
  if (!am || !alive(am)) return 0;
  const phys = am.getStat('atk', true, true) >= am.getStat('spa', true, true);
  let v = 0;
  for (const k in boosts) {
    const st = boosts[k], cur = am.boosts[k] || 0; const g = Math.max(0, Math.min(st, 6 - cur));
    v += g * (k === 'atk' ? (phys ? 0.11 : 0.02) : k === 'spa' ? (phys ? 0.02 : 0.11) : k === 'spe' ? 0.05 : (k === 'def' || k === 'spd') ? 0.03 : 0);
  }
  return v;
}
function healthFrac(m) { return m.hp / m.maxhp; }

// The worth of a move that the AI had no value for before. All numbers are small on purpose: a status move has to beat a real attack to be chosen.
function extraValue(ctx, act, si) {
  const mvd = act.mvd, id = mvd.id, mon = act.mon;
  const sd = ctx.real.sides[si], fd = ctx.real.sides[1 - si], f = ctx.sc.field;
  const foes = fd.active.filter(alive), mine = sd.active.filter(alive);
  if (mvd.flags && mvd.flags.reflectable && foes.some(m => m.ability === 'magicbounce') && !IGNORE_ABILITY.has(mon.ability)) return 0;   // it would bounce back
  let t = null, tFoe = false;
  if (act.targets && act.targets.length === 1) { const ti = act.targets[0]; t = ctx.real.sides[ti >> 1].active[ti & 1]; tFoe = (ti >> 1) !== si; if (!alive(t)) t = null; }
  const acc = mvd.accuracy === true ? 1 : (mvd.accuracy || 100) / 100;
  const val = monValue(mon);
  const clampV = x => clamp(x, -0.1, 0.6);

  // weather and terrain
  if (FIELD_MOVES[id]) return clamp(0.55 * fieldSwing(ctx, si, FIELD_MOVES[id]), -0.1, 0.45);
  // entry hazards: they pay off when the foe has Pokémon still to come in
  if (id === 'stealthrock' || id === 'spikes' || id === 'toxicspikes' || id === 'stickyweb') {
    const nb = benchMons(fd).length; const c = fd.sideConditions[id];
    if (!nb || (c && (id === 'stealthrock' || id === 'stickyweb' || (id === 'spikes' && (c.layers || 1) >= 3) || (id === 'toxicspikes' && (c.layers || 1) >= 2)))) return 0;
    return nb * (id === 'stealthrock' ? 0.04 : id === 'spikes' ? 0.03 : id === 'toxicspikes' ? 0.025 : 0.05);
  }
  if (id === 'defog' || id === 'courtchange') {
    let v = 0; for (const k of ['stealthrock', 'spikes', 'toxicspikes', 'stickyweb']) if (sd.sideConditions[k]) v += 0.06;
    for (const k of ['reflect', 'lightscreen', 'auroraveil', 'tailwind']) if (fd.sideConditions[k]) v += 0.1;
    return id === 'defog' ? v : 0;
  }
  if (id === 'healbell' || id === 'aromatherapy') { let n = 0; for (const p of sd.pokemon) if (!p.fainted && p.status) n++; return 0.12 * n; }
  if (id === 'safeguard') return sd.sideConditions.safeguard ? 0 : 0.04;
  // stat drops on the foe, and boosts for the partner
  if (mvd.boosts && (mvd.target === 'normal' || mvd.target === 'allAdjacentFoes' || mvd.target === 'allAdjacent') && act.targets) {
    let v = 0;
    for (const ti of act.targets) { if ((ti >> 1) === si) continue; v += dropValue(ctx, ctx.real.sides[ti >> 1].active[ti & 1], mvd.boosts, si); }
    // Swagger, Flatter and the confusion moves also confuse
    if (mvd.volatileStatus === 'confusion' && t && tFoe && !t.volatiles.confusion && t.ability !== 'owntempo' && !(f.isTerrain('mistyterrain') && ctx.mon(t).isGrounded())) v += 0.18;
    return clampV(v * acc);
  }
  if (mvd.boosts && (mvd.target === 'adjacentAlly' || mvd.target === 'allies')) {
    let v = 0;
    if (mvd.target === 'adjacentAlly' && t && !tFoe) v += raiseValue(t, mvd.boosts);
    if (mvd.target === 'allies') for (const m of mine) v += raiseValue(m, mvd.boosts);
    return clampV(v);
  }
  // confusion, Attract, Leech Seed, Yawn, Torment, Disable
  const VOLV = { confuseray: 0.2, sweetkiss: 0.2, attract: 0.18, leechseed: 0.25, yawn: 0.3, torment: 0.08, disable: 0.08 };
  if (t && tFoe && (id === 'confuseray' || id === 'sweetkiss' || id === 'attract' || id === 'leechseed' || id === 'yawn' || id === 'torment' || id === 'disable')) {
    if (t.volatiles.substitute) return 0;
    const tm = ctx.mon(t);
    if (id === 'confuseray' || id === 'sweetkiss') { if (t.volatiles.confusion || t.ability === 'owntempo' || (f.isTerrain('mistyterrain') && tm.isGrounded())) return 0; }
    if (id === 'attract') { const opp = (mon.gender === 'M' && t.gender === 'F') || (mon.gender === 'F' && t.gender === 'M'); if (t.volatiles.attract || t.ability === 'oblivious' || !opp) return 0; }
    if (id === 'leechseed') { if (t.volatiles.leechseed || t.hasType('Grass') || t.ability === 'magicguard') return 0; }
    if (id === 'yawn') { if (t.volatiles.yawn || t.status || NO_SLEEP.has(t.ability) || (tm.isGrounded() && (f.isTerrain('mistyterrain') || f.isTerrain('electricterrain')))) return 0; }
    if (id === 'torment' && t.volatiles.torment) return 0;
    if (id === 'disable') { if (t.volatiles.disable || !t.lastMove) return 0; }
    if (fd.sideConditions.safeguard && mon.ability !== 'infiltrator') return 0;
    return clampV(VOLV[id] * acc);
  }
  if ((id === 'meanlook' || id === 'block') && t && tFoe) { if (t.volatiles.trapped || t.hasType('Ghost') || t.volatiles.substitute) return 0; return 0.12; }
  if (id === 'perishsong') {
    // everybody gets a count of three and can switch out of it, so it only pays when something cannot
    let trapped = 0; for (const m of foes) if (m.volatiles.trapped || m.volatiles.partiallytrapped || m.volatiles.octolock) trapped++;
    let mineTrapped = 0; for (const m of mine) if (m.volatiles.trapped || m.volatiles.partiallytrapped || m.volatiles.octolock) mineTrapped++;
    return Math.max(0, 0.32 * trapped - 0.25 * mineTrapped - 0.1);
  }
  // recovery
  if (id === 'synthesis' || id === 'morningsun' || id === 'moonlight') {
    const w = f.effectiveWeather ? f.effectiveWeather() : '';
    const fr = w === 'sunnyday' || w === 'desolateland' ? 2 / 3 : w ? 0.25 : 0.5;
    return clampV(Math.min(fr, 1 - healthFrac(mon)) * val);
  }
  if (id === 'rest') { if (mon.status === 'slp' || healthFrac(mon) > 0.55 || mon.hp === mon.maxhp || NO_SLEEP.has(mon.ability)) return 0; return clampV((1 - healthFrac(mon)) * val - 0.4); }
  if (id === 'wish') { let low = 1; for (const m of mine) low = Math.min(low, healthFrac(m)); return clampV(0.5 * Math.min(0.5, 1 - low) * val); }
  if (id === 'painsplit' && t && tFoe) { const avg = (mon.hp + t.hp) / 2; return clampV(0.5 * ((avg - mon.hp) / mon.maxhp * val + (t.hp - avg) / t.maxhp * monValue(t)) - 0.02); }
  if (id === 'healpulse' && t) { if (tFoe) return -0.3; return clampV(Math.min(0.5, 1 - healthFrac(t)) * monValue(t)); }
  if (id === 'aquaring' || id === 'ingrain') return mon.volatiles[id] ? 0 : 0.04;
  if (id === 'sleeptalk') return mon.status === 'slp' ? 0.25 : 0;
  // Belly Drum: maximum Attack for half the HP
  if (id === 'bellydrum') {
    if (healthFrac(mon) <= 0.52 || (mon.boosts.atk || 0) >= 3) return 0;
    let pot = 0.3, n = 0; for (const fo of foes) { let best = 0; for (const ms of mon.moveSlots) { const d = ctx.dmg(mon, ms.id, fo, false); if (d) best = Math.max(best, d.per * d.hits * d.acc / fo.maxhp); } pot += best; n++; }
    pot = clamp(n ? 0.3 + (pot - 0.3) / n : 0.3, 0.3, 1.2);
    return clampV(Math.min(1.1, 0.16 * (6 - (mon.boosts.atk || 0)) * pot) * ctx.P.setupMul - 0.5 * val);
  }
  // phazing: worth more the more the target has built up
  if ((id === 'roar' || id === 'whirlwind') && t && tFoe) {
    if (t.volatiles.substitute || t.ability === 'suctioncups' || t.volatiles.ingrain) return 0;
    let up = 0; for (const k in t.boosts) up += Math.max(0, t.boosts[k]);
    return clampV(0.04 + 0.12 * up);
  }
  // item and ability moves
  if ((id === 'trick' || id === 'switcheroo') && t && tFoe) {
    if (t.ability === 'stickyhold' || t.volatiles.substitute || !mon.item) return 0;
    const tm = ctx.mon(t), mm = ctx.mon(mon);
    const adv = (itemScore(t.item, mm) - itemScore(mon.item, mm)) - (itemScore(mon.item, tm) - itemScore(t.item, tm));
    return clampV(0.5 * adv);
  }
  if (id === 'skillswap' && t && tFoe) return clampV(0.24 * ((ABILITY_SCORE[t.ability] || 0) - (ABILITY_SCORE[mon.ability] || 0)));
  if (id === 'roleplay' && t && tFoe) return clampV(0.1 * ((ABILITY_SCORE[t.ability] || 0) - (ABILITY_SCORE[mon.ability] || 0)));
  if (id === 'gastroacid' && t && tFoe) return clampV(t.volatiles.gastroacid ? 0 : 0.12 * Math.max(0, ABILITY_SCORE[t.ability] || 0));
  if ((id === 'worryseed' || id === 'simplebeam') && t && tFoe) return clampV(0.1 * Math.max(0, ABILITY_SCORE[t.ability] || 0));
  if (id === 'entrainment' && t && tFoe) return clampV(0.1 * ((ABILITY_SCORE[t.ability] || 0) - (ABILITY_SCORE[mon.ability] || 0)));
  if (id === 'psychup' && t && tFoe) { let g = 0; for (const k in t.boosts) g += Math.max(0, t.boosts[k] - (mon.boosts[k] || 0)); return clampV(0.06 * g); }
  if (id === 'focusenergy') return mon.volatiles.focusenergy ? 0 : 0.04;
  if (id === 'imprison') return mon.volatiles.imprison ? 0 : 0.03;
  return 0;
}

function supportBonus(ctx, act, sideIdx) {
  const mvd = act.mvd, id = mvd.id, mon = act.mon;
  const SUP = supportLevel(ctx);
  const sd = ctx.real.sides[sideIdx], fd = ctx.real.sides[1 - sideIdx];
  const fa = fd.active.filter(alive);
  const K = know(ctx);
  if (K && act.single && act.targets && act.targets.length === 1) {
    const ti = act.targets[0], tm = ctx.real.sides[ti >> 1].active[ti & 1];
    if (tm && alive(tm) && (ti >> 1) !== sideIdx) {
      if (STATUS_WALL.has(tm.ability) && !IGNORE_ABILITY.has(mon.ability)) return 0;
      if (K >= 2 && tm.volatiles && tm.volatiles.substitute && !(mvd.flags && mvd.flags.bypasssub) && mon.ability !== 'infiltrator') return 0;
      if (mon.ability === 'prankster' && mvd.category === 'Status' && tm.hasType('Dark')) return 0;
    }
  }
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
    let v = mvd.status === 'slp' ? 0.7 : mvd.status === 'par' ? 0.35 : mvd.status === 'brn' ? 0.35 : 0.2;
    if (K && (act.targets[0] >> 1) !== sideIdx && !IGNORE_ABILITY.has(mon.ability)) {
      const ab = t.ability;
      if (COND_WALL.has(ab) || STATUS_LIKES.has(ab)) return 0;
      if (mvd.status === 'slp') {
        if (NO_SLEEP.has(ab)) return 0;
      } else if (mvd.status === 'brn') {
        if (NO_BURN.has(ab)) return 0;
        v = t.getStat('atk', true, true) >= t.getStat('spa', true, true) ? 0.5 : 0.14; // a burn halves physical damage only
      } else if (mvd.status === 'par') {
        if (ab === 'limber') return 0;
        const ts = t.getStat('spe'); let outspeeds = false;
        for (const m of sd.active) if (alive(m) && ts > m.getStat('spe')) outspeeds = true;
        v = outspeeds ? 0.42 : 0.18; // paralysis matters most when it slows something that was faster
      } else if (mvd.status === 'psn' || mvd.status === 'tox') {
        if (NO_PSN.has(ab) || ((t.hasType('Poison') || t.hasType('Steel')) && mon.ability !== 'corrosion')) return 0;
      }
    }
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
  return K >= 2 ? extraValue(ctx, act, sideIdx) : 0;
}

// does this two-turn move skip its charge turn right now?
function chargeFree(ctx, un, mvd) {
  if (un.item === 'powerherb') return true;
  const f = ctx.sc.field;
  if ((mvd.id === 'solarbeam' || mvd.id === 'solarblade') && f.isWeather && f.isWeather(['sunnyday', 'desolateland'])) return true;
  if (mvd.id === 'electroshot' && f.isWeather && f.isWeather(['raindance', 'primordialsea'])) return true;
  return false;
}

// Counter / Mirror Coat / Metal Burst / Comeuppance: they hit back the Pokémon that last hurt the user this turn, for double (or half as much again) what the user took
function counterHit(ctx, U, un, a, w, si) {
  const id = a.id; let taken, from;
  if (id === 'counter') { taken = un.physIn; from = un.physFrom; }
  else if (id === 'mirrorcoat') { taken = un.specIn; from = un.specFrom; }
  else { taken = un.anyIn; from = un.anyFrom; }
  if (!(taken > 0) || from < 0 || (from >> 1) === si) return;      // nothing hit it first, so the move fails
  const tf = U[from]; if (!tf || tf.alive < 0.002) return;
  try { if (ctx.sc.dex.getImmunity(a.mvd.type, ctx.mon(tf.mon).getTypes()) === false) return; } catch (e) { /* ignore */ }
  const avg = (id === 'metalburst' || id === 'comeuppance' ? 1.5 : 2) * taken;
  const hpb = tf.hp, tmax = avg * 100 / 92, tmin = avg * 85 / 92;
  const pKO = clamp((tmax - hpb + 1) / (tmax - tmin + 1), 0, 1) * (hpb > 0 ? 1 : 0);
  tf.dealt += w * Math.min(avg, hpb) / tf.maxhp;
  tf.hp = Math.max(0, hpb - w * avg);
  tf.alive *= (1 - w * pKO);
}

function simTurn(ctx, U0, acts, mySide) {
  const U = U0.map(u => u && Object.assign({}, u));
  const side = [{ red: null, wide: 0, quick: 0 }, { red: null, wide: 0, quick: 0 }];
  const bonus = [0, 0];
  // switches
  for (const a of acts) if (a.type === 'switch') {
    const u = a.sideIdx * 2 + a.slot;
    U[u] = newUnit(ctx, a.mon); bonus[a.sideIdx] -= ctx.P.switchCost;
    if (know(ctx) && U[u].abil === 'intimidate') {
      for (const f of ctx.real.sides[1 - a.sideIdx].active) {
        if (!alive(f) || NO_INTIMIDATE.has(f.ability)) continue;
        bonus[a.sideIdx] += f.getStat('atk', true, true) >= f.getStat('spa', true, true) ? 0.07 : 0.02;
      }
    }
    if (know(ctx) >= 2) {
      const fe = ABILITY_FIELD[U[u].abil];
      if (fe) bonus[a.sideIdx] += 0.35 * fieldSwing(ctx, a.sideIdx, fe);     // Drought, Drizzle, Electric Surge ... on the way in
      bonus[a.sideIdx] -= hazardCost(ctx, a.sideIdx, ctx.mon(a.mon));       // Stealth Rock, Spikes ... waiting there
    }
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
    if (kind === 'counter') { counterHit(ctx, U, un, a, w, si); continue; }
    if (kind === 'status') {
      if (know(ctx) >= 2 && a.id === 'substitute') {
        // costs a quarter of the HP and then takes the next hit; it also keeps status moves off the user
        if (un.sub <= 0 && un.hp > un.maxhp / 4 + 1) { un.hp -= w * un.maxhp / 4; un.dealt += w * 0.25; un.sub = Math.floor(un.maxhp / 4); un.subP = w; bonus[si] += 0.05 * w; }
        continue;
      }
      if (know(ctx) >= 2 && a.id === 'destinybond') { if (un.bond <= 0) un.bond = w; continue; }   // fails if it is already up
      bonus[si] += w * supportBonus(ctx, a, si); if (a.mvd.heal) { un.dealt -= w * Math.min(0.5, 1 - un.hp / un.maxhp); } continue; }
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
      let avg = d.per * d.hits * hh;
      if (tu.disg > 0 && !IGNORE_ABILITY.has(un.abil)) {
        // Disguise: the first hit only breaks the disguise (1/8 of max HP); later hits of a multi-hit move still land
        const chip = tu.maxhp / 8, rest = d.hits > 1 ? d.per * (d.hits - 1) * hh : 0;
        avg = tu.disg * (chip + rest) + (1 - tu.disg) * avg;
        tu.disg *= (1 - eff);
      }
      let subShare = 0;
      if (know(ctx) >= 2 && tu.sub > 0 && tu.subP > 0 && !(a.mvd.flags && a.mvd.flags.sound) && un.abil !== 'infiltrator') {
        // that share of the hit lands on the Substitute, not on the Pokémon; the first hit decides whether it holds
        subShare = tu.subP; avg *= 1 - subShare;
        const one = d.per * hh;
        if (one >= tu.sub) tu.subP *= 1 - eff; else tu.sub = Math.max(1, tu.sub - eff * one);
      }
      // two-turn moves (Fly, Dig, Solar Beam ...) only charge this turn unless the weather or a Power Herb lets them skip it
      if (know(ctx) >= 2 && a.mvd.flags && a.mvd.flags.charge && !(un.mon.volatiles && un.mon.volatiles.twoturnmove) && !chargeFree(ctx, un, a.mvd)) avg *= 0.5;
      const tmax = avg * 100 / 92, tmin = avg * 85 / 92;
      const hpb = tu.hp;
      let pKO = clamp((tmax - hpb + 1) / (tmax - tmin + 1), 0, 1) * (hpb > 0 ? 1 : 0);
      let dealtAbs = Math.min(avg, hpb);
      if (tu.sash && hpb >= tu.maxhp * 0.99) { pKO = 0; dealtAbs = Math.min(avg, hpb - 1); tu.sash = false; }
      tu.dealt += eff * dealtAbs / tu.maxhp;
      tu.hp = Math.max(0, hpb - eff * avg);
      tu.alive *= (1 - eff * pKO);
      if (know(ctx) >= 2 && ts !== si) {
        const dm = eff * dealtAbs; tu.anyIn += dm; tu.anyFrom = e.u;                                    // what Counter, Mirror Coat and Metal Burst will send back
        if (a.mvd.category === 'Physical') { tu.physIn += dm; tu.physFrom = e.u; } else if (a.mvd.category === 'Special') { tu.specIn += dm; tu.specFrom = e.u; }
        if (tu.bond > 0 && pKO > 0) un.alive *= 1 - tu.bond * eff * pKO;                               // Destiny Bond: the Pokémon that knocks it out goes too
      }
      if (ts !== si) totalDealtToFoe += eff * dealtAbs;
      const mvd = a.mvd;
      // flinch
      if (!tu.acted) {
        let fl = 0;
        if (a.id === 'fakeout' || a.id === 'firstimpression') fl = 1;
        else if (mvd.secondary && mvd.secondary.volatileStatus === 'flinch') fl = (mvd.secondary.chance || 0) / 100;
        if (tu.abil === 'innerfocus' || tu.abil === 'shielddust') fl = 0;
        fl *= 1 - subShare;
        if (fl) tu.flinch = 1 - (1 - tu.flinch) * (1 - eff * fl);
      }
      // recoil / drain / life orb
      if (mvd.recoil) un.dealt += eff * dealtAbs * mvd.recoil[0] / mvd.recoil[1] / un.maxhp;
      if (mvd.drain) un.dealt -= eff * dealtAbs * mvd.drain[0] / mvd.drain[1] / un.maxhp;
      if (un.item === 'lifeorb') un.dealt += 0.1 * eff;
      if (know(ctx) >= 2 && ts !== si) {
        // Rocky Helmet, Rough Skin and Iron Barbs hurt a Pokémon that makes contact; Static, Flame Body and Poison Point sometimes poison or burn it
        if (mvd.flags && mvd.flags.contact && un.abil !== 'longreach' && un.item !== 'protectivepads' && un.abil !== 'magicguard') {
          const fr = (tu.item === 'rockyhelmet' ? 1 / 6 : 0) + (tu.abil === 'roughskin' || tu.abil === 'ironbarbs' ? 1 / 8 : 0);
          if (fr) { un.dealt += eff * fr * (1 - subShare); un.hp = Math.max(0, un.hp - eff * fr * un.maxhp * (1 - subShare)); }
          if ((tu.abil === 'static' || tu.abil === 'flamebody' || tu.abil === 'poisonpoint') && !subShare) bonus[ts] += 0.03 * eff;
        }
        // Dragon Tail and Circle Throw send the target out: worth more when it has built up
        if (mvd.forceSwitch && !subShare) { let up = 0; for (const k in tu.mon.boosts) up += Math.max(0, tu.mon.boosts[k]); bonus[si] += (0.03 + 0.1 * up) * eff; }
      }
      if (mvd.selfSwitch) bonus[si] += 0.05 * w;
      // a chance to lower the foe's stats (Icy Wind, Snarl, Electroweb, Bulldoze ...): small, but it is what those moves are for
      if (know(ctx) && ts !== si && mvd.secondary && mvd.secondary.boosts && !NO_DROP.has(tu.abil) && tu.item !== 'covertcloak') {
        const bs = mvd.secondary.boosts, ch = (mvd.secondary.chance == null ? 100 : mvd.secondary.chance) / 100;
        let gain = 0;
        if (bs.spe < 0) {
          // a speed drop matters when the target is faster than one of the user's side (in Trick Room it hurts: the target would move sooner)
          let matters = false;
          for (let q = 0; q < 2; q++) { const am = U[si * 2 + q]; if (am && am.alive > 0.3 && tu.spd > am.spd) matters = true; }
          gain += (matters ? 0.07 : 0.025) * (trick ? -1 : 1) * -bs.spe;
        }
        if (bs.atk < 0 || bs.spa < 0) gain += 0.04 * -(bs.atk || bs.spa);
        if (bs.def < 0 || bs.spd < 0) gain += 0.03 * -(bs.def || bs.spd);
        bonus[si] += gain * eff * ch * (1 - subShare);
      }
      // status secondary (Dire Claw, etc) small bonus
      if (mvd.secondary && mvd.secondary.status && ts !== si) bonus[si] += 0.05 * eff * (mvd.secondary.chance || 0) / 100 * (1 - subShare);
      if (know(ctx) >= 2 && a.id === 'knockoff' && ts !== si && tu.item && !/ite$/.test(tu.item)) bonus[si] += 0.03 * eff * (1 - subShare);   // losing the item costs the target something
      // Justified etc: dark move hits justified target
      if (tu.abil === 'justified' && mvd.type === 'Dark') bonus[ts] += 0.08 * eff;
    }
    if (a.mvd.boosts && a.mvd.target === 'self') { /* e.g. Close Combat self-drop approx */ }
    if (know(ctx) >= 2) {
      const m2 = a.mvd, fl2 = m2.flags || {};
      if (m2.selfdestruct === 'always' || m2.selfdestruct === 'ifHit') { un.dealt += w * un.hp / un.maxhp; un.alive *= (1 - w); }          // Explosion, Self-Destruct, Final Gambit: the user faints
      if (m2.mindBlownRecoil && un.abil !== 'magicguard') { un.hp = Math.max(1, un.hp - w * 0.5 * un.maxhp); un.dealt += w * 0.5; }          // Steel Beam
      if (m2.hasCrashDamage && un.abil !== 'magicguard') un.dealt += w * 0.5 * (1 - (m2.accuracy === true ? 1 : m2.accuracy / 100));        // High Jump Kick and the like when they miss
      if (fl2.recharge) bonus[si] -= 0.25 * w;                                                                                          // Hyper Beam, Giga Impact: no move next turn
      if (m2.self && m2.self.volatileStatus === 'lockedmove') bonus[si] -= 0.05 * w;                                                    // Outrage, Thrash: confused afterwards
      if (fl2.charge && !(un.mon.volatiles && un.mon.volatiles.twoturnmove) && !chargeFree(ctx, un, m2) && ['fly', 'dig', 'dive', 'bounce', 'phantomforce', 'shadowforce'].includes(a.id)) un.prot = Math.max(un.prot, 0.8 * w);   // out of reach while charging
    }
    if (a.id === 'closecombat' || a.id === 'superpower' || a.id === 'dracometeor' || a.id === 'overheat' || a.id === 'leafstorm' || a.id === 'makeitrain') bonus[si] -= ctx.P.recoilCost * w;
    if (a.id === 'rockslide' ) { /* flinch handled */ }
  }
  if (know(ctx) >= 2) for (let u = 0; u < 4; u++) { const x = U[u]; if (x && x.perish1) x.alive = 0; }   // a Pokémon on the last Perish Song count faints at the end of the turn unless it switched out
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

// a Pokémon whose Disguise is intact takes about this much of the damage it looks like it takes (the first hit is wasted)
function disguiseFactor(ctx, mon) { return know(ctx) && disguiseIntact(mon) ? 0.7 : 1; }

function benchScore(ctx, mySideIdx, bm) {
  const foe = ctx.real.sides[1 - mySideIdx];
  let s = 0;
  for (const f of foe.active) {
    if (!alive(f)) continue;
    let off = 0, def = 0;
    for (const ms of bm.moveSlots) { const d = ctx.dmg(bm, ms.id, f, false); if (d) off = Math.max(off, d.per * d.hits * d.acc / f.maxhp); }
    for (const ms of f.moveSlots) { const d = ctx.dmg(f, ms.id, bm, false); if (d) def = Math.max(def, d.per * d.hits * d.acc / bm.maxhp); }
    off *= disguiseFactor(ctx, f); def *= disguiseFactor(ctx, bm);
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
    off[i].push(Math.min(o * disguiseFactor(ctx, foe[j]), 1.3)); } }
  for (let j = 0; j < m; j++) { def.push([]); for (let i = 0; i < n; i++) {
    let o = 0; for (const ms of foe[j].moveSlots) { const d = ctx.dmg(foe[j], ms.id, mine[i], false); if (d) o = Math.max(o, d.per * d.hits * d.acc / mine[i].maxhp); }
    def[j].push(Math.min(o * disguiseFactor(ctx, mine[i]), 1.3)); } }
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

globalThis.Bot = { decide, Ctx, PARAM_DEFAULTS, PARAM_RANGE, resolveParams, _t: { supportBonus, simTurn, baseUnits, enumMoves, extraValue, fieldSwing, hazardCost } }; // _t is only for tests

})();
