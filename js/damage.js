// Damage and speed telemetry. Damage comes from the real battle engine: it sets two Pokémon on the field, then asks the
// engine for the damage of every move at all 16 random rolls (85% to 100%). Nothing here re-implements the damage formula.
(function () {
  'use strict';
  const FORMAT = 'gen9championsvgc2026regmd';
  const WEATHER = { none: '', sun: 'sunnyday', rain: 'raindance', sand: 'sandstorm', snow: 'snowscape' };
  const TERRAIN = { none: '', electric: 'electricterrain', grassy: 'grassyterrain', psychic: 'psychicterrain', misty: 'mistyterrain' };
  const KEYS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  const FILL = (n) => ({ species: n, item: '', ability: '', nature: 'Hardy', level: 50, gender: '', moves: ['Protect'], evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 } });
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const trunc = Math.trunc;

  // Build a two-on-two battle where p1's lead is `a` and p2's lead is `d`; fillers keep the other slots from changing anything.
  function setup(a, d, field) {
    const { Battle } = globalThis.PSEngine; field = field || {};
    const A = clone(a), D = clone(d);
    const mk = (x) => [x].concat(['Ditto', 'Magikarp', 'Feebas'].map(FILL));
    const b = new Battle({ formatid: FORMAT, seed: [1, 2, 3, 4], p1: { name: 'A', team: mk(A) }, p2: { name: 'B', team: mk(D) }, send() { } });
    b.choose('p1', 'team 1234'); b.choose('p2', 'team 1234');
    const att = b.sides[0].active[0], def = b.sides[1].active[0];
    b.field.clearWeather(); b.field.clearTerrain(); // start from an empty field: the lab sets the field you choose, not whatever the leads' abilities made
    const w = WEATHER[field.weather || 'none']; if (w) b.field.setWeather(w, att);
    const t = TERRAIN[field.terrain || 'none']; if (t) b.field.setTerrain(t, att);
    [att, def].forEach(p => { if (p && p.clearBoosts) p.clearBoosts(); });
    return { b, att, def };
  }

  // All 16 rolls for one move. Returns {name, type, cat, bp, spread, immune, rolls:[hp damage ×16], pct:[×16], ohko, ko2, min, max}
  function move(ctx, name, opts) {
    const { b, att, def } = ctx; opts = opts || {};
    const m = b.dex.getActiveMove(name);
    const out = { name: m.name, type: m.type, cat: m.category, bp: m.basePower, target: m.target };
    if (m.category === 'Status' || (!m.basePower && !m.damage && !m.damageCallback && !m.ohko)) { out.status = true; return out; }
    if (m.ohko) { out.special = 'One-hit KO move'; out.status = true; return out; }
    if (m.damage || m.damageCallback) { out.special = 'Fixed damage'; out.status = true; return out; }
    const spread = /^(allAdjacentFoes|allAdjacent)$/.test(m.target) && opts.spread !== false;
    out.spread = spread;
    const dt = def.getTypes ? def.getTypes() : def.types;
    if (globalThis.Core && Core.typeMult(dt, m.type, def.ability, def.item) === 0 && m.type !== '???') { out.immune = true; out.rolls = new Array(16).fill(0); out.pct = out.rolls.slice(); out.min = out.max = 0; out.ohko = out.ko2 = 0; return out; }
    const rolls = [];
    for (let k = 0; k < 16; k++) {
      b.randomizer = (d) => trunc(trunc(d * (100 - k)) / 100);
      const mv = b.dex.getActiveMove(name); if (mv.willCrit !== true) mv.willCrit = false; if (spread) mv.spreadHit = true;
      let dmg = 0;
      try { dmg = b.actions.getDamage(att, def, mv); } catch (e) { dmg = 0; }
      rolls.push(typeof dmg === 'number' ? dmg : 0);
    }
    const hp = def.maxhp;
    out.rolls = rolls; out.hp = hp; out.pct = rolls.map(x => x / hp);
    out.min = Math.min(...out.pct); out.max = Math.max(...out.pct);
    out.immune = rolls.every(x => x === 0);
    out.ohko = rolls.filter(x => x >= hp).length / 16;
    let c = 0; for (const x of rolls) for (const y of rolls) if (x + y >= hp) c++;
    out.ko2 = c / 256;
    return out;
  }

  // Everything one Pokémon's moves do to another: {moves, best, atk, def}
  function matchup(a, d, field) {
    const ctx = setup(a, d, field);
    const moves = a.moves.filter(Boolean).map(n => move(ctx, n));
    const dmg = moves.filter(m => !m.status && !m.immune);
    const best = dmg.sort((x, y) => (y.ohko - x.ohko) || (y.ko2 - x.ko2) || (y.max - x.max))[0] || null;
    return { moves, best, hp: ctx.def.maxhp, defName: ctx.def.name, atkName: ctx.att.name };
  }

  // 'Chance to KO' class for colouring: o = can OHKO, 2 = likely 2HKO, 3 = 3HKO, n = more
  function koClass(m) {
    if (!m) return 'n';
    if (m.ohko > 0) return 'o';
    if (m.ko2 >= 0.5) return '2';
    if (m.min * 3 >= 1 || m.max * 3 >= 1) return '3';
    return 'n';
  }
  function koText(m) {
    if (!m) return 'No damaging move';
    if (m.ohko >= 1) return 'Guaranteed OHKO';
    if (m.ohko > 0) return (m.ohko < 0.005 ? '<1' : Math.round(m.ohko * 100)) + '% OHKO';
    if (m.ko2 >= 1) return 'Guaranteed 2HKO';
    if (m.ko2 > 0) return (m.ko2 < 0.005 ? '<1' : Math.round(m.ko2 * 100)) + '% 2HKO';
    if (m.min * 3 >= 1) return 'Guaranteed 3HKO';
    if (m.max * 3 >= 1) return 'Possible 3HKO';
    return '4+ hits';
  }

  // ---------- speed ----------
  // Final Speed of a set, with the modifiers that the chosen scenario turns on. Returns {spe, notes[]}
  function speedOf(set, scn) {
    scn = scn || {}; const D = Core.dex();
    const sp = Core.specInfo(set.species); if (!sp) return { spe: 0, notes: [] };
    const nat = (Core.LEGAL.natures || []).find(x => x.n === set.nature) || {};
    const mult = (k) => nat.plus === k ? 1.1 : nat.minus === k ? 0.9 : 1;
    const form = Core.battleForm(set, false);
    const stat = (i, k) => Math.floor((sp.b[i] + 20 + ((set.evs && set.evs[k]) || 0)) * mult(k));
    let spe = stat(5, 'spe'); const notes = [];
    const ab = form.ability || set.ability; const it = set.item;
    if (ab === 'Protosynthesis' || ab === 'Quark Drive') {
      const on = (ab === 'Protosynthesis' && scn.weather === 'sun') || (ab === 'Quark Drive' && scn.terrain === 'electric') || it === 'Booster Energy';
      if (on) {
        const st = { atk: stat(1, 'atk'), def: stat(2, 'def'), spa: stat(3, 'spa'), spd: stat(4, 'spd'), spe }; const top = Object.keys(st).sort((x, y) => st[y] - st[x])[0];
        if (top === 'spe') { spe = Math.floor(spe * 1.5); notes.push(ab + ' boosts Speed'); } else notes.push(ab + ' boosts ' + top.toUpperCase() + ', not Speed');
      } else notes.push(ab + ' off');
    }
    if (it === 'Choice Scarf') { spe = Math.floor(spe * 1.5); notes.push('Choice Scarf'); }
    if (ab === 'Unburden' && scn.unburden) { spe *= 2; notes.push('Unburden after the item is used'); } else if (ab === 'Unburden') notes.push('Unburden is ready');
    if (ab === 'Swift Swim' && scn.weather === 'rain') { spe *= 2; notes.push('Swift Swim'); }
    if (ab === 'Chlorophyll' && scn.weather === 'sun') { spe *= 2; notes.push('Chlorophyll'); }
    if (ab === 'Sand Rush' && scn.weather === 'sand') { spe *= 2; notes.push('Sand Rush'); }
    if (ab === 'Slush Rush' && scn.weather === 'snow') { spe *= 2; notes.push('Slush Rush'); }
    if (ab === 'Surge Surfer' && scn.terrain === 'electric') { spe *= 2; notes.push('Surge Surfer'); }
    return { spe, notes };
  }

  globalThis.Dmg = { setup, move, matchup, koClass, koText, speedOf, WEATHER, TERRAIN, FORMAT };
})();
