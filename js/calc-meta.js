// js/calc-meta.js
(function (root) {
  'use strict';

  function sweepMeta(attacker, moveName, metaTeams, calcFn, limit = 70) {
    const seen = new Map();
    for (const t of metaTeams || []) {
      const w = +t.uses || 1;
      for (const s of t.team || []) {
        const prev = seen.get(s.species);
        if (!prev || w > prev.uses) seen.set(s.species, { set: s, uses: w });
      }
    }
    const defs = [...seen.values()].sort((a, b) => b.uses - a.uses).slice(0, limit);
    const buckets = { ohko: [], roll: [], two: [], three: [], fourPlus: [], immune: [] };

    const t0 = performance.now();
    for (const { set: def } of defs) {
      const r = calcFn(attacker, moveName, def); // expects { min, max } as HP fractions (0..1+)
      if (!r || r.max <= 0) { buckets.immune.push({ def, r }); continue; }
      if (r.min >= 1) buckets.ohko.push({ def, r });
      else if (r.max >= 1) buckets.roll.push({ def, r });
      else if (r.min >= 0.5) buckets.two.push({ def, r });
      else if (r.min >= 1 / 3) buckets.three.push({ def, r });
      else buckets.fourPlus.push({ def, r });
    }
    return { total: defs.length, ms: +(performance.now() - t0).toFixed(2), buckets };
  }

  function minBulkToSurvive(attacker, moveName, defender, stat, calcFn) {
    const baseVal = Number((defender.evs && defender.evs[stat]) || 0);
    for (let pts = baseVal; pts <= 32; pts++) {
      const trial = Object.assign({}, defender, { evs: Object.assign({}, defender.evs, { [stat]: pts }) });
      const r = calcFn(attacker, moveName, trial);
      if (r && r.max < 1) {
        // Note: verify total spread points stay <= 66 before applying `targetPoints` to a live set.
        return { survives: true, targetPoints: pts, extraPoints: pts - baseVal, result: r };
      }
    }
    return { survives: false, targetPoints: 32, extraPoints: 32 - baseVal, result: null };
  }

  root.CalcMeta = { sweepMeta, minBulkToSurvive };
})(typeof globalThis !== 'undefined' ? globalThis : window);
