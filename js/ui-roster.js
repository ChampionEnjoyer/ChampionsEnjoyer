// Roster dossiers and the consensus view: who each Pokémon is, how fast it is, why its moves are there, and where the team is weak.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const pct = (x) => Math.round(x * 100);
  const LAB = { hp: 'HP', atk: 'ATK', def: 'DEF', spa: 'SPA', spd: 'SPD', spe: 'SPE' };
  const KEYS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

  const natureOf = (n) => (Core.LEGAL.natures || []).find(x => x.n === n) || { plus: null, minus: null };
  const natMult = (nat, k) => { const n = natureOf(nat); return n.plus === k ? 1.1 : n.minus === k ? 0.9 : 1; };
  function finalStats(s) {
    const sp = Core.specInfo(s.species); if (!sp) return null;
    const out = {}; KEYS.forEach((k, i) => { const sv = (s.evs && s.evs[k]) || 0; out[k] = i === 0 ? sp.b[0] + 75 + sv : Math.floor((sp.b[i] + 20 + sv) * natMult(s.nature, k)); });
    return out;
  }

  // ---------- speed benchmark ----------
  function speedBench(s, stats) {
    const own = stats.spe; const db = A.db;
    const top = db.species.filter(x => x.usage > 0 && x.n !== s.species).sort((a, b) => b.usage - a.usage).slice(0, 14);
    const scale = Math.max(260, own * 2 + 10, ...top.map(x => x.speed.max)) * 1.02;
    const x = (v) => (v / scale * 100).toFixed(1) + '%';
    const ticks = top.map(m => `<s style="left:${x(m.speed.max)}" title="${esc(m.n)} ${m.speed.max}"></s>`).join('');
    const below = top.filter(m => m.speed.max < own).sort((a, b) => b.speed.max - a.speed.max);
    const above = top.filter(m => m.speed.max >= own).sort((a, b) => a.speed.max - b.speed.max);
    const list = (arr) => arr.slice(0, 3).map(m => `${esc(m.n)} <span class="mono">${m.speed.max}</span>`).join(', ') || 'none of them';
    const tw = own * 2;
    return `<div class="spd" aria-hidden="true"><i style="width:${x(own)}"></i>${ticks}<u style="left:${x(tw)}" title="Under Tailwind ${tw}"></u></div>
<div class="spd-leg"><span>0</span><span>You: ${own}</span><span>Tailwind: ${tw}</span></div>
<div class="small muted" style="margin-top:4px">Outspeeds ${below.length} of the ${top.length} most used (at 32 SP, neutral): ${list(below)}. Slower than: ${list(above)}.</div>`;
  }

  // ---------- move rationale ----------
  function moveReason(s, m, form) {
    const d = Core.dex().moves.get(m); if (!d || !d.exists) return { m, why: 'Not found in the move data.' };
    const id = d.id;
    if (['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'silktrap', 'burningbulwark', 'obstruct'].includes(id)) return { m, why: 'Protect lets you scout the opponent for a turn, burns their Tailwind or Trick Room turns, and gets you into the second half of a fight on your terms.' };
    if (id === 'fakeout') return { m, why: 'Flinches one target on the first turn out. It buys a free turn for your partner, which is worth more than most attacks on turn one.' };
    if (id === 'tailwind') return { m, why: 'Doubles your side\'s Speed for four turns. Most of what outspeeds you in this field stops mattering while it is up.' };
    if (id === 'trickroom') return { m, why: 'Reverses move order for five turns, so your slowest Pokémon go first.' };
    if (id === 'helpinghand') return { m, why: 'Raises your partner\'s damage by half this turn. It is a strong pairing with a partner that already threatens a knock out.' };
    if (id === 'followme' || id === 'ragepowder') return { m, why: 'Redirects single-target moves to this Pokémon, so your partner gets a free turn to set up or attack.' };
    if (d.category === 'Status') return { m, why: d.shortDesc || 'Utility move.' };
    const stab = form.types.includes(d.type);
    const se = Core.TYPES.filter(t => Core.typeMult([t], d.type) >= 2);
    const bp = d.basePower ? d.basePower + ' base power' : 'variable power';
    const spread = /allAdjacent|allAdjacentFoes/.test(d.target) ? ' It hits both opponents, at three quarters damage on each.' : '';
    if (stab) return { m, why: `Same-type attack (${d.type}, ${bp}). It is your main source of damage.${spread} Super effective against ${se.join(', ') || 'nothing'}.` };
    return { m, why: `Coverage (${d.type}, ${bp}). It is not a same-type move, so it is there to hit ${se.join(', ') || 'a few targets'} that your same-type moves do not.${spread}` };
  }

  // how often each slot is brought under the pick plan
  function bringRates(t) {
    const r = t.result; if (!r || UI.teamSig(t.sets) !== r.sig) return null;
    const out = t.sets.map(() => 0); let tot = 0;
    r.rows.forEach(row => { const w = r.W[row.j]; tot += w; const add = (pick, f) => r.picks[pick].forEach(i => { out[i] += w * f; }); add(row.best, row.mix > 0 ? 1 - row.mix : 1); if (row.mix > 0) add(row.bestStar, row.mix); });
    return tot ? out.map(v => v / tot) : null;
  }


  // ---------- Mega check ----------
  const mcCapable = (s) => { const sp = Core.specInfo(s.species); return !!(sp && sp.mg && sp.mg.length); };
  const mcBudget = () => (MegaCheck.BUDGETS[A.mcBudget] && !MegaCheck.BUDGETS[A.mcBudget].hidden ? A.mcBudget : 'standard');
  const mcWhen = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : UI.fmtDate(ms); };
  function mcRowHtml(row) {
    const pill = row.verdict === 'alt-better' ? `<span class="pill gold">Switch to ${esc(row.alts.slice().sort((a, b) => b.diff - a.diff)[0].label)}</span>` : row.verdict === 'base-better' ? `<span class="pill good">Keep ${esc(row.currentLabel)}</span>` : '<span class="pill">No clear gap</span>';
    const bp = (x) => (x * 100).toFixed(1) + '%';
    const alts = row.alts.map(a => `<tr><td>${esc(a.label)}${a.mega ? ' <span class="tag gold">Mega</span>' : ''}</td><td class="mono">${bp(a.wr)}</td><td class="mono">${MegaCheck.pts(a.diff)}</td><td class="mono muted">${MegaCheck.pts(a.lo)} to ${MegaCheck.pts(a.hi)}</td></tr>`).join('');
    const tried = row.tried.map(x => `${esc(x.item)} ${Math.round(x.screen * 100)}%`).join(' · ');
    return `<div class="card flat" style="margin-top:8px"><div class="row spread"><b>${esc(row.species)}</b>${pill}</div>
 <p class="small" style="margin:6px 0">${esc(row.headline)}</p>
 <div class="scroll"><table class="tbl"><thead><tr><th>Option</th><th>Win rate</th><th>vs current</th><th>95% range</th></tr></thead><tbody>
 <tr><td>${esc(row.currentLabel)}${row.holdsStone ? ' <span class="tag gold">Mega</span>' : ''} <span class="muted">(current)</span></td><td class="mono">${bp(row.base.wr)}</td><td class="mono muted">—</td><td class="mono muted">${row.base.n.toLocaleString()} games</td></tr>${alts}</tbody></table></div>
 <details class="drawer"><summary>Every item tried in the quick screen</summary><p class="small muted" style="margin:6px 0 0">Win rate of ${esc(row.species)}'s team in short games, held back by noise. Only the best were replayed above. ${tried}</p></details></div>`;
  }
  function megaCardHtml(t) {
    const capable = t.sets.map((s, i) => mcCapable(s) ? i : -1).filter(i => i >= 0);
    if (!capable.length) return '';
    const holders = t.sets.filter(s => Core.megaOf(s)).length;
    const b = mcBudget(), F = (A.meta && A.meta.teams ? A.meta.teams.length : 25), busy = UI.runBusy();
    const mc = t.megaCheck && t.megaCheck.sig === UI.teamSig(t.sets) ? t.megaCheck : null;
    const est = (n, teamRow) => { const g = MegaCheck.estimateGames(b, n, F, teamRow); const r = PoolKit.etaRange(g, UI.gpsKnown(), true); return `about ${(Math.round(g / 100) * 100).toLocaleString()} games${r ? ', ' + PoolKit.fmtRange(r) : ''}`; };
    let h = `<div class="card"><h3>Mega check</h3><p class="muted small">Only one Pokémon can Mega Evolve in a battle, and the Mega Stone takes the item slot. This tests whether the Mega is better than the best other item for a Pokémon, using the same games against the ${F} most used teams. The Pokémon is always brought, so the gap is about the item and not about being left at home.</p>
 <div class="row tight" style="margin:8px 0" role="group" aria-label="Depth">${Object.keys(MegaCheck.BUDGETS).filter(k => !MegaCheck.BUDGETS[k].hidden).map(k => `<button class="chip-btn" aria-pressed="${k === b}" data-act="mega-depth" data-b="${k}">${esc(MegaCheck.BUDGETS[k].label)}</button>`).join('')}</div>
 <div class="small muted">At this depth it usually catches ${esc(MegaCheck.BUDGETS[b].note)}. A smaller real gap can look like noise.</div>
 <div class="row tight" style="margin-top:10px">${holders ? `<button class="btn primary small" data-act="mega-run" data-slot="" ${busy ? 'disabled' : ''}>Check ${holders === 1 ? 'the Mega' : 'all ' + holders + ' Megas'}</button><span class="small muted">${est(holders, holders > 0)}</span>` : '<span class="small muted">No Pokémon here holds a Mega Stone. Use the button on a Pokémon below to test whether giving it one would help.</span>'}</div>`;
    if (t.megaCheck && !mc) h += '<div class="small muted" style="margin-top:8px">The team was edited after the last Mega check, so that result is hidden. Run it again to see a current one.</div>';
    if (mc) {
      h += `<div class="small muted" style="margin:10px 0 0">Checked ${esc(mcWhen(mc.at))} at ${esc(MegaCheck.BUDGETS[mc.budget] ? MegaCheck.BUDGETS[mc.budget].label : mc.budget)} depth.</div>`;
      if (mc.team) {
        const tm = mc.team; const pill = tm.verdict === 'mega-better' ? '<span class="pill good">Megas help</span>' : tm.verdict === 'free-better' ? '<span class="pill gold">Megas cost wins</span>' : '<span class="pill">No clear gap</span>';
        h += `<div class="card flat" style="margin-top:8px"><div class="row spread"><b>Whole team</b>${pill}</div><p class="small" style="margin:6px 0">${esc(tm.headline)}</p><div class="small muted">The Mega-free version swaps ${tm.changed.map(c => `${esc(c.species)} to ${esc(c.item)}`).join(', ')}. Win rate with the Megas ${(tm.base.wr * 100).toFixed(1)}%, without ${(tm.free.wr * 100).toFixed(1)}%, over ${tm.base.n.toLocaleString()} games each.</div></div>`;
      }
      h += mc.rows.map(mcRowHtml).join('');
    }
    return h + '</div>';
  }
  const mcCardButton = (t, i, s) => {
    if (!mcCapable(s)) return '';
    const mc = t.megaCheck && t.megaCheck.sig === UI.teamSig(t.sets) ? t.megaCheck : null; const row = mc && mc.rows.find(r => r.slot === i);
    const note = row ? `<span class="pill ${row.verdict === 'base-better' ? 'good' : row.verdict === 'alt-better' ? 'gold' : ''}">${row.verdict === 'base-better' ? 'Keep ' + esc(row.currentLabel) : row.verdict === 'alt-better' ? 'Item swap helps' : 'No clear gap'}</span>` : '';
    return `<div class="row tight" style="margin-top:8px"><button class="btn small" data-act="mega-run" data-slot="${i}" ${UI.runBusy() ? 'disabled' : ''}>Mega check</button>${note}</div>`;
  };

  // ---------- Counter test ----------
  const lgBudget = () => (League.BUDGETS[A.lgBudget] && !League.BUDGETS[A.lgBudget].hidden ? A.lgBudget : 'quick');
  function leagueRowHtml(r) {
    const bp = (x) => (x * 100).toFixed(1) + '%';
    const losing = r.before < 0.08; // nothing to learn: the team already loses almost every game against it
    const pill = losing ? '<span class="pill">Already losing</span>' : r.verdict === 'counter' ? '<span class="pill gold">Counter found</span>' : r.verdict === 'small' ? '<span class="pill">Small edge</span>' : '<span class="pill good">No counter found</span>';
    const ch = losing ? 'Your team already loses almost every game against this one, so there is little left for it to adapt.' : r.changes.length ? r.changes.map(c => esc(c.desc)).join('; ') : 'It found nothing that beat your team, so it stayed as it was.';
    return `<div class="card flat" style="margin-top:8px"><div class="row spread"><b>${esc(r.label)}</b>${pill}</div>
 <p class="small" style="margin:6px 0">Your win rate against it: <b class="mono">${bp(r.before)}</b> before, <b class="mono">${bp(r.after)}</b> after adapting (${League.pts(-r.drop)} points, ${r.n.toLocaleString()} games each).</p>
 <div class="small muted">${losing ? '' : 'What it changed: '}${ch}</div></div>`;
  }
  function leagueCardHtml(t) {
    if (!globalThis.League) return '';
    const b = lgBudget(), F = (A.meta && A.meta.teams ? A.meta.teams.length : 25), busy = UI.runBusy();
    const lg = t.league && t.league.sig === UI.teamSig(t.sets) ? t.league : null;
    const g = League.estimateGames(b, F), r = PoolKit.etaRange(g, UI.gpsKnown(), true);
    let h = `<div class="card"><h3>Counter test</h3><p class="muted small">Real opponents scout you. This lets the most used teams change items, moves and spreads, and sometimes a Pokémon, to beat your team in particular, then measures how much your win rate falls against them on new games. A big drop means your team works partly because nobody has prepared for it. It is a stress test, not a forecast: each team gets a short search, and the opponents are the same game AI that plays your side.</p>
 <div class="row tight" style="margin:8px 0" role="group" aria-label="Depth">${Object.keys(League.BUDGETS).filter(k => !League.BUDGETS[k].hidden).map(k => `<button class="chip-btn" aria-pressed="${k === b}" data-act="league-depth" data-b="${k}">${esc(League.BUDGETS[k].label)}</button>`).join('')}</div>
 <div class="small muted">${esc(League.BUDGETS[b].note)}.</div>
 <div class="row tight" style="margin-top:10px"><button class="btn primary small" data-act="league-run" ${busy ? 'disabled' : ''}>Run the counter test</button><span class="small muted">about ${(Math.round(g / 100) * 100).toLocaleString()} games${r ? ', ' + PoolKit.fmtRange(r) : ''}</span></div>`;
    if (t.league && !lg) h += '<div class="small muted" style="margin-top:8px">The team was edited after the last counter test, so that result is hidden. Run it again to see a current one.</div>';
    if (lg) {
      const s = lg.summary; const pill = s.verdict === 'exposed' ? '<span class="pill gold">Can be countered</span>' : s.verdict === 'robust' ? '<span class="pill good">Holds up</span>' : '<span class="pill">Unclear</span>';
      h += `<div class="small muted" style="margin:10px 0 0">Ran ${esc(mcWhen(lg.at))} at ${esc(League.BUDGETS[lg.budget] ? League.BUDGETS[lg.budget].label : lg.budget)} depth, ${lg.games.toLocaleString()} games.</div>
 <div class="card flat" style="margin-top:8px"><div class="row spread"><b>Overall</b>${pill}</div><p class="small" style="margin:6px 0">${esc(s.headline)}</p><div class="small muted">Weighted by how much each team is played: your win rate ${(s.before * 100).toFixed(1)}% against the teams as they are, ${(s.after * 100).toFixed(1)}% after they adapt.</div></div>`;
      h += lg.rows.map(leagueRowHtml).join('');
    }
    return h + '</div>';
  }

  function rosterHtml(t) {
    const r = t.result; const fresh = r && UI.teamSig(t.sets) === r.sig;
    const rates = bringRates(t);
    const lowest = rates ? rates.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)[0].i : -1;
    const sorted = fresh ? r.marginals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v) : [];
    let h = '<div class="stack">';
    h += '<div class="muted small">Each card is a dossier for one Pokémon: its set, its final stats at level 50, where its Speed sits against the most used Pokémon, and why its moves are there. Edit sets on the Sets tab.</div>';
    h += megaCardHtml(t);
    h += leagueCardHtml(t);
    t.sets.forEach((s, i) => {
      const sp = Core.specInfo(s.species); const stats = finalStats(s); if (!sp || !stats) return;
      const form = Core.battleForm(s, false); const mg = Core.megaOf(s); const nat = natureOf(s.nature);
      const total = Core.spTotal(s); const entry = A.db.byName.get(s.species);
      const bars = KEYS.map(k => { const v = (s.evs && s.evs[k]) || 0; return `<div><i><b style="height:${(v / 32 * 100).toFixed(0)}%"></b></i>${LAB[k]}<em>${v}</em></div>`; }).join('');
      const evEq = KEYS.map(k => Math.min(252, ((s.evs && s.evs[k]) || 0) * 8)).join('/');
      const spLine = KEYS.map(k => `${(s.evs && s.evs[k]) || 0}`).join(' / ');
      const finalLine = KEYS.map(k => `${LAB[k]} ${stats[k]}`).join(' · ');
      const reasons = s.moves.filter(Boolean).map(m => moveReason(s, m, form));
      const roles = (entry ? entry.roles : []).map(x => `<span class="tag cyan">${esc(x)}</span>`).join(' ');
      let bottom = '';
      if (rates) {
        const mrg = r.marginals[i];
        bottom = `<li><strong>Brought in ${pct(rates[i])}% of the plan.</strong> ${mrg >= 0.03 ? `Win rate is ${(mrg * 100).toFixed(1)} points higher when it is in the four.` : mrg <= -0.03 ? `Win rate is ${(-mrg * 100).toFixed(1)} points lower when it is in the four, so it is costing you.` : 'Win rate barely changes whether it is in the four or not.'}${i === lowest ? ' <strong>It is the bottom choice:</strong> the plan leaves it home most often, so it is the first one to cut or swap if you need a slot.' : ''}${t.star === i ? ' It is pinned as the star, so the plan brings it at least ' + pct(t.share == null ? 0.35 : t.share) + '% of the time.' : ''}</li>`;
      } else bottom = '<li>Run the simulation to see how often the plan brings it and whether it is the bottom choice.</li>';
      h += `<article class="card dossier" id="dos-${i}">
 <div class="portrait">${Sprites.mon(s.species, { size: 72, types: form.types, base: sp.b, mega: false })}${mg ? `<span class="tag gold" title="${esc(mg.forme)}">Mega</span>` : ''}</div>
 <div>
  <div class="name">${esc(s.species)}</div>
  <div class="row tight" style="margin:4px 0">${UI.typeChips(form.types)}${t.star === i ? '<span class="pill gold">★ star</span>' : ''}${entry && entry.tier ? `<span class="tier ${entry.tier}" title="Usage tier ${entry.tier}">${entry.tier}</span>` : ''}</div>
  <div class="facts">
   <div><b>Item</b><span class="row tight" style="display:flex;flex-wrap:nowrap">${s.item ? Sprites.item(s.item, { size: 22 }) : ''}<span>${esc(s.item || 'None')}</span></span></div>
   <div><b>Ability</b>${esc(s.ability || '')}</div>
   <div><b>Nature</b>${esc(s.nature)}${nat.plus ? ` <span class="mono dim">+${LAB[nat.plus]} −${LAB[nat.minus]}</span>` : ''}</div>
  </div>
  ${mg ? `<div class="small" style="margin-top:6px"><span class="tag gold">${esc(mg.forme)}</span> ${UI.typeChips(mg.types)} <span class="muted">${esc(mg.abilities[0])}</span></div>` : ''}
  ${mcCardButton(t, i, s)}
 </div>
 <div style="grid-column:1 / -1">
  <div class="sp-bars" aria-label="Stat Points">${bars}</div>
  <div class="spread-line" style="margin-top:6px">SP <span>${spLine}</span> · total ${total}/66 <span>(≈ EVs ${evEq})</span></div>
  <div class="spread-line">${esc(finalLine)}</div>
  <div class="small muted" style="margin:8px 0 0">SPEED BENCHMARK</div>
  ${speedBench(s, stats)}
  <div class="row tight" style="margin-top:8px">${roles}</div>
  <details class="drawer"><summary>Role &amp; bottom-choice rationale</summary>
   <ul class="why">${bottom}${reasons.map(x => `<li><strong>${esc(x.m)}.</strong> ${esc(x.why)}</li>`).join('')}</ul>
  </details>
 </div>
</article>`;
    });
    if (fresh && sorted.length) h += `<div class="small muted">Slot order by value: ${sorted.slice().reverse().map(x => esc(t.sets[x.i].species)).join(' > ')}</div>`;
    return h + '</div>';
  }

  // ---------- opponent archetypes ----------
  const WEATHER = { Drizzle: 'Rain', Drought: 'Sun', 'Sand Stream': 'Sand', 'Snow Warning': 'Snow', 'Orichalcum Pulse': 'Sun', 'Desolate Land': 'Sun' };
  function archetype(o) {
    const tags = new Set();
    o.team.forEach(s => {
      const f = Core.battleForm(s, false); if (WEATHER[f.ability]) tags.add(WEATHER[f.ability]);
      const mg = Core.megaOf(s); if (mg && WEATHER[mg.abilities[0]]) tags.add(WEATHER[mg.abilities[0]]);
      (s.moves || []).forEach(m => { if (m === 'Trick Room') tags.add('Trick Room'); if (m === 'Tailwind') tags.add('Tailwind'); });
    });
    if (tags.has('Trick Room')) return 'Trick Room';
    const w = ['Rain', 'Sun', 'Sand', 'Snow'].find(x => tags.has(x)); if (w) return w;
    if (tags.has('Tailwind')) return 'Tailwind';
    return 'Balance';
  }

  // ---------- swap suggestions ----------
  function swapIdeas(t, r) {
    const rows = r.rows.map((x, j) => ({ x, j })).filter(o => o.x.wr < 0.5).sort((a, b) => a.x.wr - b.x.wr).slice(0, 5);
    if (!rows.length) return [];
    const weakTypes = {}; rows.forEach(({ j }) => { A.meta.teams[j].team.forEach(s => { const f = Core.battleForm(s, false); const sp = Core.specInfo(s.species); (sp ? sp.t : f.types).forEach(ty => { weakTypes[ty] = (weakTypes[ty] || 0) + r.W[j]; }); }); });
    const ta = Core.typeAnalysis(t.sets, A.meta);
    const shared = new Set(ta.shared || []);
    const mine = new Set(t.sets.map(s => s.species));
    const lowIdx = r.marginals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)[0].i;
    const out = [];
    A.db.species.filter(s => s.usage >= 1 && !mine.has(s.n) && s.sim).forEach(c => {
      let cover = 0; Object.entries(weakTypes).forEach(([ty, w]) => { if (c.t.some(ct => Core.typeMult([ty], ct) >= 2)) cover += w; });
      let resist = 0; shared.forEach(ty => { if (Core.typeMult(c.t, ty) < 1) resist += 1; });
      const score = cover + resist * 0.6 + c.usage / 100;
      out.push({ c, score, cover, resist });
    });
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 3).map(o => ({ name: o.c.n, out: lowIdx, outName: t.sets[lowIdx].species, why: `${o.c.n} (${o.c.t.join('/')}) has same-type moves that are super effective against types your weakest matchups lean on${o.resist ? ' and resists a type that hits several of your Pokémon' : ''}.` }));
  }

  function consensusHtml(t) {
    const r = t.result; if (!r) return '';
    const fresh = UI.teamSig(t.sets) === r.sig; if (!fresh) return '';
    let h = '<div class="card"><h3>Consensus view</h3><p class="muted small">Everything the simulations agree on, in one place. Win rates are against the ' + r.field.length + ' most used teams, weighted by use.</p>';
    // archetypes
    const groups = {};
    A.meta.teams.forEach((o, j) => { if (!r.rows[j]) return; const a = archetype(o); const g = groups[a] = groups[a] || { s: 0, w: 0, n: 0 }; g.s += r.W[j] * r.rows[j].wr; g.w += r.W[j]; g.n++; });
    const arche = Object.entries(groups).map(([k, g]) => ({ label: `${k} (${g.n})`, value: g.s / g.w, color: g.s / g.w >= 0.5 ? 'cyan' : 'red' })).sort((a, b) => a.value - b.value);
    h += '<div class="small muted" style="margin:8px 0 4px">VS THE MOST USED ARCHETYPES</div>' + Charts.barRows(arche.map(x => ({ label: x.label, value: x.value, note: pct(x.value) + '%', color: x.color })));
    // progression
    const hist = t.evo && t.evo.history && t.evo.history.length > 1 ? t.evo.history : null;
    if (hist) {
      h += '<div class="small muted" style="margin:12px 0 4px">WIN-RATE PROGRESSION ACROSS TOURNAMENT EPOCHS</div>' + Charts.lineChart([
        { name: 'Top meta teams (search estimate)', color: 'cyan', points: hist.map(p => ({ x: p.epoch, y: p.meta })) },
        { name: 'Random legal teams', color: 'gold', dashed: true, points: hist.map(p => ({ x: p.epoch, y: p.off })) },
      ], { xFmt: (x) => 'E' + x, ref: 0.5, label: 'Win rate by tournament epoch' });
    } else h += '<div class="small muted" style="margin-top:12px">Run a tournament (Meta sprint, Focused or Rigorous) from Evolve to see the win rate improve epoch by epoch.</div>';
    // off-meta
    const om = t.offCheck && t.offCheck.sig === r.sig ? t.offCheck : null;
    h += `<div class="small muted" style="margin:12px 0 4px">VS RANDOM LEGAL TEAMS</div>${om ? `<div class="row"><b class="mono" style="font-size:20px">${pct(om.wr)}%</b><span class="muted small">over ${om.n} games against ${om.teams} random legal teams. Treat this as a floor check: random teams are weak, so a good team should win nearly all of these. A low number means the team has a hole the field does not exploit.</span></div>` : '<div class="muted small">Not run yet for this version of the team.</div>'}<div class="row" style="margin-top:6px"><button class="btn small" data-act="offmeta-run" ${UI.runBusy() ? 'disabled' : ''}>${om ? 'Run it again' : 'Test against random teams'}</button><span id="offmeta-prog" class="small muted"></span></div>`;
    // weak matchups
    const weak = r.rows.map((x, j) => ({ x, j })).filter(o => o.x.wr < 0.5).sort((a, b) => a.x.wr - b.x.wr).slice(0, 5);
    h += '<div class="small muted" style="margin:12px 0 4px">WEAK MATCHUPS</div>' + (weak.length ? weak.map(({ x, j }) => `<div class="row spread" style="padding:4px 0;border-bottom:1px solid var(--line)"><span class="small">${esc(r.field[j].join(' · '))}</span><b class="mono err">${pct(x.wr)}%</b></div>`).join('') : '<div class="ok small">No matchup is below 50%.</div>');
    // swaps
    const ideas = swapIdeas(t, r);
    if (ideas.length) {
      h += '<div class="small muted" style="margin:12px 0 4px">SWAP IDEAS</div><div class="muted small">Chosen from type coverage, not tested. A copy lets you simulate the swap without touching this team.</div>' + ideas.map((s, k) => `<div class="row spread" style="padding:6px 0;border-bottom:1px solid var(--line)"><div class="small" style="flex:1;min-width:180px"><b>${esc(s.name)}</b> for ${esc(s.outName)}<div class="muted">${esc(s.why)}</div></div><button class="btn small" data-act="swap-copy" data-k="${k}">Make a copy with it</button></div>`).join('');
      A.swapIdeas = ideas;
    }
    return h + '</div>';
  }

  UI.rosterHtml = rosterHtml; UI.consensusHtml = consensusHtml;

  // random-team check using the engine's own opponent generator
  async function runOffMeta() {
    const t = Store.get(A.route.id); if (!t || !t.result) return; if (UI.runBusy()) return;
    const sig = t.result.sig; const teams = Core.offMetaField(8, Date.now() % 100000, A.meta.library, A.meta.usage);
    await A.pool.init(); A.pool.beginRun();
    const jobs = teams.map((tm, j) => ({ id: 'o' + j, A: Core.clone(t.sets), B: tm.team || tm, n: 30, seed: 4400 + j * 97 }));
    const note = $('offmeta-prog'); let done = 0; let a = 0, b = 0;
    try {
      await A.pool.run(jobs, (res) => { done++; a += res.a + 0.5 * res.t; b += res.b + 0.5 * res.t; if (note) note.textContent = `${done} of ${jobs.length} teams played`; });
      const n = a + b; const cur = Store.get(t.id); if (cur) Store.saveTeam(Object.assign({}, cur, { offCheck: { sig, wr: n ? a / n : 0, n: jobs.length * 30, teams: jobs.length, at: Date.now() } }));
      render2();
    } catch (e) { UI.toast('The check stopped: ' + (e && e.message || e), 5000); }
  }
  const render2 = () => UI.rerender(true);

  Object.assign(UI.actions, {
    'offmeta-run': () => runOffMeta(),
    'league-depth': (el) => { if (League.BUDGETS[el.dataset.b]) { A.lgBudget = el.dataset.b; render2(); } },
    'league-run': () => { const t = Store.get(A.route.id); if (!t || UI.runBusy()) return; UI.startLeague(t.id, lgBudget()); },
    'mega-depth': (el) => { if (MegaCheck.BUDGETS[el.dataset.b]) { A.mcBudget = el.dataset.b; render2(); } },
    'mega-run': (el) => {
      const t = Store.get(A.route.id); if (!t || UI.runBusy()) return;
      const slot = el.dataset.slot === '' || el.dataset.slot == null ? null : +el.dataset.slot;
      UI.startMegaCheck(t.id, slot, mcBudget());
    },
    'swap-copy': (el) => {
      const t = Store.get(A.route.id); const idea = (A.swapIdeas || [])[+el.dataset.k]; if (!t || !idea) return;
      const c = Core.clone(t); const set = UI.defaultSet(idea.name); if (!set) return;
      const used = new Set(c.sets.filter((_, i) => i !== idea.out).map(s => s.item)); if (used.has(set.item)) set.item = '';
      c.sets[idea.out] = set; let star = t.star; if (star === idea.out) star = -1;
      const n = Store.saveTeam(Object.assign(c, { id: Store.newId(), name: `${t.name} with ${idea.name}`, star, createdAt: Date.now(), result: null, evo: null, guideText: null, offCheck: null, megaCheck: null }));
      UI.toast('Copy made. Run the simulation to test it.'); UI.go('team', n.id || c.id, 'sets');
    },
  });
})();
