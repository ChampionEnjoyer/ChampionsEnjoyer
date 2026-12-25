// js/eval-stats.js
(function (root) {
  'use strict';

  function createTracker(teamSets) {
    const mons = {};
    for (const s of teamSets) {
      mons[s.species] = {
        species: s.species,
        brought: 0,
        leads: 0,
        kos: 0,
        aliveEnd: 0,
        winsWhenBrought: 0,
        oppCounts: Object.create(null),
      };
    }
    return { games: 0, wins: 0, mons };
  }

  function recordGame(tracker, summary) {
    tracker.games++;
    if (summary.won) tracker.wins++;
    const leadSet = new Set(summary.leads || []);
    const aliveSet = new Set(summary.aliveAtEnd || []);
    for (const sp of summary.brought || []) {
      const m = tracker.mons[sp];
      if (!m) continue;
      m.brought++;
      if (leadSet.has(sp)) m.leads++;
      if (aliveSet.has(sp)) m.aliveEnd++;
      if (summary.won) m.winsWhenBrought++;
      m.kos += Number((summary.kosBySpecies && summary.kosBySpecies[sp]) || 0);
      for (const opp of summary.oppTeam || []) {
        m.oppCounts[opp] = (m.oppCounts[opp] || 0) + 1;
      }
    }
  }

  function summarize(tracker) {
    const g = Math.max(1, tracker.games);
    const monStats = Object.values(tracker.mons).map(m => {
      const bringRate = m.brought / g;
      const b = Math.max(1, m.brought);
      const role = bringRate >= 0.65 ? 'Core' : bringRate >= 0.20 ? 'Specialist' : 'Bench';
      const bestVs = Object.entries(m.oppCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([sp, n]) => ({ species: sp, share: +(n / b).toFixed(2) }));
      return {
        species: m.species,
        bringRate,
        leadRate: m.leads / g,
        leadRateWhenBrought: m.brought ? m.leads / b : 0,
        kosPerGame: m.brought ? m.kos / b : 0,
        aliveRateWhenBrought: m.brought ? m.aliveEnd / b : 0,
        winRateWhenBrought: m.brought ? m.winsWhenBrought / b : 0,
        role,
        bestVs,
      };
    }).sort((a, b) => b.bringRate - a.bringRate);

    return { games: tracker.games, wins: tracker.wins, winRate: tracker.wins / g, monStats };
  }

  function passesStarRule(summary, starCfg) {
    if (!starCfg || !Array.isArray(starCfg.species) || !starCfg.species.length) {
      return { ok: true, missing: [] };
    }
    const minRate = starCfg.minBringRate ?? 0.5;
    const missing = [];
    for (const sp of starCfg.species) {
      const ms = summary.monStats.find(x => x.species === sp);
      if (!ms || ms.bringRate < minRate) {
        missing.push({ species: sp, bringRate: ms ? ms.bringRate : 0, minRate });
      }
    }
    return { ok: missing.length === 0, missing };
  }

  // Soft-penalized fitness score so early generations climb toward minBringRate instead of flatlining
  function scoreWithStarPenalty(summary, starCfg) {
    const check = passesStarRule(summary, starCfg);
    if (check.ok) return summary.winRate;
    const shortfall = check.missing.reduce((acc, m) => acc + (m.minRate - m.bringRate), 0);
    return summary.winRate - 2 * shortfall;
  }

  function shouldPromote(cand, base, opts = {}) {
    const z = opts.zAccept ?? 1.645;
    const tieMargin = opts.tieMargin ?? 0.005;
    const n1 = Math.max(1, cand.games);
    const n0 = Math.max(1, base.games);
    const p1 = cand.winRate;
    const p0 = base.winRate;
    const diff = p1 - p0;
    const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p0 * (1 - p0)) / n0);

    if (Math.abs(diff) <= Math.max(tieMargin, z * se)) {
      return { promote: false, verdict: 'too-close', diff, se, zScore: se > 0 ? diff / se : 0 };
    }
    const promote = diff > z * se;
    return { promote, verdict: promote ? 'significant-gain' : 'worse', diff, se, zScore: se > 0 ? diff / se : 0 };
  }

  root.EvalStats = { createTracker, recordGame, summarize, passesStarRule, scoreWithStarPenalty, shouldPromote };
})(typeof globalThis !== 'undefined' ? globalThis : window);
