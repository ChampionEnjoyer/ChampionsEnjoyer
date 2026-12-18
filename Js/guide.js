// How-to guide: turns the simulation results and the type analysis into a plan with the reasoning shown.
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = (x) => Math.round(x * 100) + '%';
  const natMult = (nature) => { const n = Core.dex().natures.get(nature); return { plus: n.plus || null, minus: n.minus || null }; };
  function stat(set, key) {
    const sp = Core.specInfo(set.species); const idx = Core.STATS.indexOf(key); const base = sp ? sp.b[idx] : 80;
    const raw = base + (key === 'hp' ? 75 : 20) + ((set.evs && set.evs[key]) || 0);
    if (key === 'hp') return raw;
    const n = natMult(set.nature); const m = n.plus === key ? 1.1 : n.minus === key ? 0.9 : 1;
    return Math.floor(raw * m);
  }
  const names = (team, idx) => idx.map(i => team[i].species);
  const list = (arr) => arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
  const hasMove = (s, ids) => (s.moves || []).some(m => ids.includes(Core.toId(m)));

  // ---- what the team is built to do (read from moves, abilities, items)
  function identity(team) {
    const out = [];
    const find = (fn) => team.filter(fn).map(s => s.species);
    const tw = find(s => hasMove(s, ['tailwind'])), tr = find(s => hasMove(s, ['trickroom']));
    if (tr.length) out.push(`Trick Room from ${list(tr)}: slow, hard-hitting Pokémon move first once it is up.`);
    if (tw.length) out.push(`Tailwind from ${list(tw)}: doubles your team's Speed for four turns. Only one Tailwind can help at a time, so bring one setter, not two, unless the second is a backup.`);
    const fo = find(s => hasMove(s, ['fakeout'])); if (fo.length) out.push(`Fake Out from ${list(fo)} on turn one buys a free turn for a setup move or a partner's big attack.`);
    const red = find(s => hasMove(s, ['followme', 'ragepowder'])); if (red.length) out.push(`Redirection from ${list(red)}: pull attacks away from a Pokémon that needs a turn.`);
    const intim = team.filter(s => Core.toId(s.ability) === 'intimidate' || (Core.megaOf(s) && Core.toId(Core.megaOf(s).abilities[0]) === 'intimidate')).map(s => s.species);
    if (intim.length) out.push(`Intimidate from ${list(intim)} cuts the Attack of physical opponents when it enters.`);
    const weather = { drizzle: 'rain', drought: 'sun', sandstream: 'sand', snowwarning: 'snow', orichalcumpulse: 'sun', grassysurge: 'Grassy Terrain', electricsurge: 'Electric Terrain', psychicsurge: 'Psychic Terrain', mistysurge: 'Misty Terrain', hadronengine: 'Electric Terrain' };
    for (const s of team) { const w = weather[Core.toId(s.ability)]; if (w) out.push(`${s.species} sets ${w} on entry, which powers its allies' matching moves.`); }
    const beat = team.some(s => hasMove(s, ['beatup'])), just = team.some(s => Core.toId(s.ability) === 'justified');
    if (beat && just) out.push('Beat Up on an ally with Justified: each hit is Dark-type, so every hit raises that ally\'s Attack by one stage. One turn of Beat Up can give +4.');
    const megas = team.filter(s => Core.megaOf(s)).map(s => `${s.species} (${Core.megaOf(s).forme})`);
    if (megas.length > 1) out.push(`Mega choices: ${list(megas)}. Only one Mega can evolve per battle, so the other becomes a normal Pokémon. Decide at team preview which one fits the matchup.`);
    else if (megas.length === 1) out.push(`Mega: ${megas[0]}.`);
    if (!out.length) out.push('No speed control, redirection or setter was found in the moves, so this team wins on raw damage and bulk. That works, but it has little to fall back on against faster teams.');
    return out;
  }

  // ---- facts about one matchup for a chosen four
  function matchupFacts(team, pick, opp) {
    const mine = pick.map(i => team[i]);
    const hits = mine.map(m => { // which of their mons my moves hit super effectively
      const mt = Core.moveTypes(m).filter(x => x.bp >= 40 || x.bp === 0);
      return opp.filter(o => { const f = Core.battleForm(o); return mt.some(x => Core.typeMult(f.types, x.type, f.ability, f.mega ? '' : o.item) >= 2); }).map(o => o.species);
    });
    const threats = mine.map(m => { // which of their mons carry a damaging move my mon is weak to
      const f = Core.battleForm(m);
      return opp.filter(o => Core.moveTypes(o).filter(x => x.bp >= 40 || x.bp === 0).some(x => Core.typeMult(f.types, x.type, f.ability, f.mega ? '' : m.item) >= 2)).map(o => o.species);
    });
    const covered = new Set(hits.flat());
    const mySpe = mine.map(m => stat(m, 'spe')), theirSpe = opp.map(o => stat(o, 'spe'));
    const fastMine = Math.max(...mySpe);
    const outspeeds = theirSpe.filter(s => fastMine > s).length;
    const control = mine.filter(m => hasMove(m, ['tailwind', 'trickroom'])).map(m => m.species);
    const theirControl = opp.filter(o => hasMove(o, ['tailwind', 'trickroom'])).map(o => o.species);
    const support = mine.filter(m => hasMove(m, ['fakeout', 'followme', 'ragepowder', 'helpingHand'.toLowerCase()])).map(m => m.species);
    return { hits, threats, covered: [...covered], uncovered: opp.map(o => o.species).filter(n => !covered.has(n)), outspeeds, fastest: mine[mySpe.indexOf(fastMine)].species, fastMine, control, theirControl, support };
  }

  function buildFacts(team, result, ta, meta, evo) {
    const f = { team: team.map(s => s.species), identity: identity(team), matchups: [], result: !!result };
    f.type = { shared: ta.shared, gaps: ta.gaps, exposure: ta.exposure ? ta.exposure.score : null, worstExposure: ta.exposure ? ta.exposure.rows.filter(r => r.avg > 1.05).slice(0, 3).map(r => ({ type: r.type, share: r.share, avg: r.avg, worst: r.worst })) : [] };
    if (!result) return f;
    const order = result.rows.map((r, j) => ({ r, j, use: result.fieldUses[j] })).sort((a, b) => b.use - a.use);
    for (const { r, j } of order) {
      const opp = meta.teams[j] ? meta.teams[j].team : null; if (!opp) continue;
      const pick = result.picks[r.best];
      const mf = matchupFacts(team, pick, opp);
      f.matchups.push({ j, oppNames: result.field[j], uses: result.fieldUses[j], pick: names(team, pick), lead: r.lead ? names(team, r.lead.idx) : null, back: r.lead ? names(team, pick.filter(i => !r.lead.idx.includes(i))) : null, wr: r.wr, n: r.n, screen: r.screen, screen2: r.screen2, second: r.second >= 0 ? names(team, result.picks[r.second]) : null, mix: r.mix, alt: r.alt ? { pick: names(team, result.picks[r.alt.pick]), wr: r.alt.wr, lead: r.alt.lead ? names(team, r.alt.lead.idx) : null } : null, baseline: r.baseline, facts: mf });
    }
    f.summary = { planWR: result.planWR, planSE: result.planSE, baseWR: result.baseWR, baseSE: result.baseSE, fixedWR: result.fixedWR, starShare: result.starShare, star: result.star >= 0 ? team[result.star].species : null, share: result.share, games: result.games, budget: result.budget, seconds: result.seconds };
    f.marginals = team.map((s, i) => ({ species: s.species, value: result.marginals[i] })).sort((a, b) => b.value - a.value);
    f.worst = [...f.matchups].sort((a, b) => a.wr - b.wr).slice(0, 5);
    f.best = [...f.matchups].sort((a, b) => b.wr - a.wr).slice(0, 3);
    return f;
  }

  const bullet = (t) => `<li>${t}</li>`;
  function matchupBullets(m) {
    const fx = m.facts; const out = [];
    const lead = m.lead ? `Lead ${esc(list(m.lead))}${m.back && m.back.length ? `, keep ${esc(list(m.back))} in the back` : ''}.` : '';
    if (lead) out.push(lead);
    const cov = fx.covered.length;
    out.push(`Your four hit ${cov} of their six super effectively${fx.uncovered.length && cov ? ` (not ${esc(list(fx.uncovered.slice(0, 3)))})` : ''}.`);
    const weak = m.pick.map((n, k) => ({ n, t: fx.threats[k] })).filter(x => x.t.length >= 2);
    if (weak.length) out.push(`Be careful with ${esc(weak.map(x => `${x.n} (weak to ${list(x.t.slice(0, 3))})`).join('; '))}. Protect it on the turn they are likely to attack it.`);
    if (fx.control.length && fx.theirControl.length) out.push(`Both sides have speed control. ${esc(list(fx.theirControl))} will try to set it; ${esc(list(fx.control))} should move first or you lose the turn order.`);
    else if (fx.control.length) out.push(`${esc(list(fx.control))} sets speed control, and they have none in this matchup. Use it on turn one.`);
    else if (fx.theirControl.length) out.push(`They have speed control (${esc(list(fx.theirControl))}) and you brought none. Pressure it with Fake Out, a faster attacker, or take the damage while it is up.`);
    if (m.screen2 != null && m.screen - m.screen2 >= 0.04) out.push(`In screening this four beat the next best four (${esc(list(m.second))}) by ${Math.round((m.screen - m.screen2) * 100)} points.`);
    return out;
  }

  function renderHtml(f, evoInfo) {
    let h = '';
    h += `<section class="g-sec"><h3>What your team is built to do</h3><ul>${f.identity.map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>`;
    if (!f.result) {
      h += `<section class="g-sec"><h3>Run a simulation to unlock the pick plan</h3><p>The plan below this point (which four to bring, who leads, and why) comes from games played against the current top teams. Press <b>Run simulation</b> on the Results tab.</p></section>`;
    } else {
      const s = f.summary;
      h += `<section class="g-sec"><h3>How good is it, honestly</h3><p>Playing your pick plan against the current top ${f.matchups.length} teams, usage-weighted, your team won <b>${pct(s.planWR)}</b> of games (±${(s.planSE * 196).toFixed(1)} points at 95%). If you let the bot choose its own four every time it won ${pct(s.baseWR)}, and the single best fixed four won ${pct(s.fixedWR)}. ${s.planWR - s.fixedWR > 0.06 ? 'A single default four is clearly worse than choosing per opponent (' + pct(s.fixedWR) + ' against ' + pct(s.planWR) + '), so use the pick plan below and read the team preview.' : 'One default four is close to the plan, so the pick plan matters less on this team.'}${Math.abs(s.planWR - s.baseWR) <= 0.03 ? ' The bot picked about as well as the plan, so the plan is a good guide, not a trick.' : s.baseWR - s.planWR > 0.03 ? ' The bot did a little better with its own picks than the plan does, so do not follow the plan against a matchup that looks wrong to you.' : ' The plan beat the bot\'s own picks, so it finds real improvements.'}</p><p class="muted">Opponents were played by the same bot with open team sheets. A strong human who counter-picks will do better against you than these numbers show, typically by several points.</p></section>`;
      h += `<section class="g-sec"><h3>The pick plan</h3><p>Team preview shows their six, so decide per matchup. Most common teams first.</p>`;
      f.matchups.slice(0, 12).forEach(m => {
        h += `<div class="g-match"><div class="g-head"><span class="g-opp">${esc(m.oppNames.join(' · '))}</span><span class="g-wr ${m.wr >= 0.55 ? 'good' : m.wr < 0.45 ? 'bad' : ''}">${pct(m.wr)}</span></div><div class="g-pick">Bring ${esc(m.pick.join(', '))}</div><ul>${matchupBullets(m).map(x => `<li>${x}</li>`).join('')}</ul>${m.mix > 0 && m.alt ? `<p class="muted">About ${pct(m.mix)} of the time against this team, bring ${esc(m.alt.pick.join(', '))} instead, so ${esc(s.star || 'your star')} reaches its ${pct(s.share)} share of games.</p>` : ''}</div>`;
      });
      h += `</section>`;
      h += `<section class="g-sec"><h3>Your weak matchups</h3><ul>${f.worst.map(m => `<li><b>${esc(m.oppNames.join(' · '))}</b> (${pct(m.wr)}). Best four found: ${esc(m.pick.join(', '))}. ${m.facts.uncovered.length ? `You have no super-effective answer to ${esc(list(m.facts.uncovered.slice(0, 3)))}.` : ''}</li>`).join('')}</ul></section>`;
      h += `<section class="g-sec"><h3>Who earns their slot</h3><p>Average win rate when a Pokémon is brought minus when it is left home, across every four tested.</p><ul>${f.marginals.map(m => `<li><b>${esc(m.species)}</b>: ${m.value >= 0 ? '+' : ''}${(m.value * 100).toFixed(1)} points</li>`).join('')}</ul><p class="muted">Differences under about three points are within noise.</p></section>`;
      if (s.star) h += `<section class="g-sec"><h3>Your star: ${esc(s.star)}</h3><p>The plan brings ${esc(s.star)} in ${pct(s.starShare)} of games (your minimum was ${pct(s.share)}). Where it is not the strongest choice the solver picks the matchups where bringing it costs the least, shown above as the "about X% of the time" lines.</p></section>`;
    }
    h += `<section class="g-sec"><h3>Typing</h3><ul>${f.type.shared.length ? `<li>Shared weakness: three or more of your six take double damage from ${esc(list(f.type.shared))} with at most one resist. Cover it with a resist berry, a Pokémon that resists it, or Protect on the turn it is likely.</li>` : '<li>No type hits three or more of your Pokémon without a resist. Good.</li>'}${f.type.gaps.length ? `<li>None of your moves hits ${esc(list(f.type.gaps))} super effectively.</li>` : '<li>Your moves hit every type super effectively at least once.</li>'}${f.type.worstExposure.map(e => `<li>${esc(e.type)} makes up ${pct(e.share)} of the attacking moves in the field and your team takes ${e.avg.toFixed(2)}× on average (${esc(list(e.worst))} weakest).</li>`).join('')}</ul></section>`;
    h += `<section class="g-sec"><h3>How these decisions were made</h3><ul>
<li>Every four-Pokémon pick (15 of them) played short sets against each top team. The sides alternate, and both use the same seeds so luck is shared.</li>
<li>For each opponent the plan takes the four with the best shrunk win rate. Shrinking pulls small samples toward 50% so one lucky game cannot decide.</li>
<li>The chosen four is then replayed on fresh games the screening never saw. The numbers above come only from those fresh games, because the best of fifteen noisy results is always optimistic.</li>
<li>If you set a star Pokémon, a small linear program flips the cheapest matchups to include it until its share is reached.</li>
<li>Opponent sets use the most popular moves, items and abilities. Natures and Stat Points are not published, so they use standard max investment.</li>
</ul></section>`;
    return h;
  }

  // facts block handed to Claude for the optional written coach guide
  function claudePrompt(team, f) {
    const compact = { team: team.map(s => ({ mon: s.species, item: s.item, ability: s.ability, nature: s.nature, moves: s.moves, sp: s.evs })), identity: f.identity, summary: f.summary || null, typing: f.type, matchups: f.matchups.slice(0, 10).map(m => ({ vs: m.oppNames, bring: m.pick, lead: m.lead, winRate: Math.round(m.wr * 100), coveredTheirMons: m.facts.covered.length, weakTo: m.facts.threats.map((t, k) => ({ mon: m.pick[k], theirThreats: t })).filter(x => x.theirThreats.length >= 2), speedControl: { yours: m.facts.control, theirs: m.facts.theirControl } })), marginals: f.marginals || null, weakest: (f.worst || []).map(m => ({ vs: m.oppNames, winRate: Math.round(m.wr * 100) })) };
    return `You are a Pokémon Champions Reg M-D (doubles, bring 6 pick 4, level 50, open team sheets) coach. Write a how-to guide for the player who owns this team, using ONLY the facts in the JSON below. Do not invent numbers, moves or matchups.

Structure: (1) the team's plan in two sentences; (2) turn-one rules by archetype of opponent, citing the listed matchups; (3) a decision checklist for team preview; (4) the three biggest risks and how to play around them; (5) one honest sentence on how reliable the numbers are (they come from simulated games versus a bot, not humans). Plain text with short headings, no markdown tables, under 450 words.

FACTS:\n${JSON.stringify(compact)}`;
  }

  globalThis.Guide = { buildFacts, renderHtml, claudePrompt, identity, stat, esc };
})();
