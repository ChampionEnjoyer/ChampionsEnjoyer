// Team screen: Sets editor, Types, Results, Guide.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const BUDGET_LABEL = { quick: 'Quick', standard: 'Standard', thorough: 'Thorough' };
  const NATURES = () => Core.LEGAL.natures.map(n => n.n);
  const pct = (x) => Math.round(x * 100);
  const curTeam = () => Store.get(A.route.id);
  const save = (t, keep) => { Store.saveTeam(t); UI.rerender(keep !== false); };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function headerHtml(t, problems) {
    const legal = !problems.length;
    const g = Evaluate.estimateGames(A.budget || 'standard', A.meta.teams.length, t.star >= 0).total;
    const bud = A.budget || 'standard';
    const unf = [...Store.runs.values()].find(r => r.status === 'running' && r.teamId === t.id && !(A.run && A.run.id === r.id));
    return `<div class="stack">${unf ? UI.unfinishedCard(unf) : ''}${UI.queueCard(t.id)}
<div class="row"><button class="btn small" data-act="back-home" aria-label="Back to my teams">← Teams</button><div class="grow"><label class="f" style="margin:0"><span>Team name</span><input type="text" id="team-name" value="${esc(t.name)}" data-chg="name" maxlength="60"></label></div></div>
<div class="row tight">${legal ? '<span class="pill good">Legal for Reg M-D</span>' : `<span class="pill bad">${problems.length} legality problem${problems.length > 1 ? 's' : ''}</span>`}<span class="pill">Doubles · bring 6, pick 4 · level 50</span>${t.star >= 0 ? `<span class="pill gold">★ ${esc(t.sets[t.star].species)} in ${pct(t.share == null ? 0.35 : t.share)}%+ of games</span>` : ''}</div>
<div class="card flat stack">
 <div class="row"><label class="f grow" style="min-width:150px"><span>Simulation depth</span><select id="budget" data-chg="budget">${['quick', 'standard', 'thorough'].map(k => `<option value="${k}"${bud === k ? ' selected' : ''}>${BUDGET_LABEL[k]} · ${esc(Evaluate.BUDGETS[k].note)}</option>`).join('')}</select></label></div>
 <div class="muted small" id="est-line">${esc(UI.estLine(g))}</div>
 <div class="row"><button class="btn primary" data-act="run-eval" ${UI.runBusy() || !legal ? 'disabled' : ''}>Run simulation</button>${UI.queueAvailable() ? `<button class="btn" data-act="q-eval" ${!legal ? 'disabled' : ''} title="Runs in the background on the server, even with the app closed">Run on server</button>` : ''}<button class="btn" data-act="open-evolve" data-id="${esc(t.id)}" ${UI.runBusy() || !legal ? 'disabled' : ''}>Evolve this team</button><button class="btn" data-act="export-team">Export</button><button class="btn" data-act="dup-team">Duplicate</button><button class="btn danger" data-act="del-team">Delete</button></div>
</div>
<div class="tabs" role="tablist">${[['sets', 'Sets'], ['roster', 'Roster'], ['types', 'Types'], ['results', 'Results'], ['guide', 'How to play it']].map(([k, l]) => `<button class="tab" role="tab" aria-selected="${A.route.tab === k}" data-act="tab" data-tab="${k}">${l}</button>`).join('')}</div>
</div>`;
  }

  UI.views.team = () => {
    const t = curTeam(); if (!t) return '<p>Team not found.</p>';
    const problems = Core.validate(t.sets);
    const tab = A.route.tab || 'sets';
    let body = '';
    if (tab === 'sets') body = setsHtml(t, problems);
    else if (tab === 'roster') body = UI.rosterHtml(t);
    else if (tab === 'types') body = typesHtml(t);
    else if (tab === 'results') body = resultsHtml(t);
    else body = guideHtml(t);
    return headerHtml(t, problems) + `<div id="tabbody">${body}</div>`;
  };

  // ---------- Sets ----------
  function setsHtml(t, problems) {
    const L = Core.LEGAL;
    let h = '';
    if (problems.length && t.sets.length) h += `<div class="card flat" style="border-color:var(--bad)"><b class="err">Fix these before simulating</b><ul class="err small">${problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>`;
    if (!t.sets.length) h += addBarHtml(t);
    const starOpts = t.sets.map((s, i) => `<option value="${i}"${t.star === i ? ' selected' : ''}>${esc(s.species)}</option>`).join('');
    if (t.sets.length) h += `<div class="row"><label class="f" style="min-width:200px"><span>Star Pokémon</span><select id="star" data-chg="star"><option value="-1">No star, let the plan choose freely</option>${starOpts}</select></label><label class="f" style="width:150px"><span>Minimum share of games</span><input type="number" id="share" min="10" max="100" step="5" value="${pct(t.share == null ? 0.35 : t.share)}" data-chg="share" ${t.star >= 0 ? '' : 'disabled'}></label></div>`;
    h += '<div class="stack" style="margin-top:12px">' + t.sets.map((s, i) => setCard(t, s, i)).join('') + '</div>';
    if (t.sets.length && t.sets.length < 6) h += addBarHtml(t);
    else if (t.sets.length && hasBlanks(t)) h += `<div class="row" style="margin-top:12px"><button class="btn" data-act="fill-blanks">Fill the empty items and moves</button><span class="muted small">Uses what the meta runs on each Pokémon.</span></div>`;
    return h;
  }
  const hasBlanks = (t) => t.sets.some(s => !s.item || (s.moves || []).filter(Boolean).length < 4);
  // add one Pokémon by name, or let Fill choose the rest
  function addBarHtml(t) {
    const n = t.sets.length, left = 6 - n, empty = !n;
    return `<div class="card${empty ? '' : ' flat'}" style="margin-top:12px"><h3>${empty ? 'Build your team' : `Pokémon ${n + 1} of 6`}</h3>
 <p class="muted small">${empty ? 'A team has six Pokémon. Pick them one at a time, or tap Fill and the lab builds a team that covers its own weaknesses, with an item and four moves on each. Every part can be changed afterwards.' : `Pick the next one, or let Fill choose ${left === 1 ? 'the last one' : 'the other ' + left}. Fill looks for Pokémon that cover your team's weak types and add speed control or Fake Out if you have none.`}</p>
 <div class="row" style="align-items:flex-end">${UI.comboField('species-new', empty ? 'Pick a Pokémon' : 'Add Pokémon ' + (n + 1), 'species', n, null, '')}<button class="btn primary" data-act="fill-team">${empty ? 'Fill the whole team' : `Fill ${left === 1 ? 'the last slot' : 'the other ' + left + ' slots'}`}</button></div></div>`;
  }
  function setCard(t, s, i) {
    const sp = Core.specInfo(s.species); const f = sp ? Core.battleForm(s, false) : { types: [] }; const mg = sp ? Core.megaOf(s) : null;
    const total = Core.spTotal(s); const over = total > 66;
    const abilities = sp ? sp.a : [s.ability];
    const spIn = Core.STATS.map(k => `<label class="f"><span>${Core.STAT_LABEL[k]}</span><input type="number" min="0" max="32" inputmode="numeric" value="${(s.evs && s.evs[k]) || 0}" data-chg="sp" data-i="${i}" data-k="${k}" id="sp-${i}-${k}"></label>`).join('');
    const spr = globalThis.Sprites ? Sprites.mon(s.species, { size: 36, types: f.types && f.types.length ? f.types : undefined }) : '';
    const I = UI.Info;
    return `<div class="card setcard" id="set-${i}"><div class="row spread sethead"><div class="row tight sethead-id">${spr}<b style="font-family:var(--display);font-size:17px">${esc(s.species)}</b>${UI.typeChips(f.types)}${mg ? `<span class="pill accent">Mega ${esc(mg.forme)} · ${esc(mg.types.join('/'))} · ${esc(mg.abilities[0])}</span>` : ''}${t.star === i ? '<span class="pill gold">★ star</span>' : ''}</div><button class="btn small danger" data-act="rm-mon" data-i="${i}">Remove</button></div>
<div class="setgrid">
 <div class="info-slot">${UI.comboField('species-' + i, 'Pokémon', 'species', i, null, s.species)}${I ? I.formNote(s) : ''}</div>
 <div class="info-slot">${UI.comboField('item-' + i, 'Item', 'item', i, null, s.item)}${I ? I.itemInline(s) : ''}</div>
 <div class="info-slot"><label class="f"><span>Ability</span><select data-chg="field" data-f="ability" data-i="${i}" id="ability-${i}">${abilities.map(a => `<option${a === s.ability ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></label>${I ? I.abilityInline(s) : ''}</div>
 <label class="f"><span>Nature</span><select data-chg="field" data-f="nature" data-i="${i}" id="nature-${i}">${NATURES().map(n => `<option${n === s.nature ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
</div>
<div><div class="row spread small muted" style="margin-bottom:4px"><span>Stat Points (0 to 32 each)</span><span class="mono ${over ? 'err' : ''}">${total} / 66</span></div><div class="spgrid">${spIn}</div></div>
<div class="movegrid">${[0, 1, 2, 3].map(k => `<div class="info-slot">${UI.comboField('move-' + i + '-' + k, 'Move ' + (k + 1), 'move', i, k, s.moves[k] || '')}${I ? I.moveInline(s, s.moves[k] || '') : ''}</div>`).join('')}</div></div>`;
  }

  Object.assign(UI.changes, {
    name: (el) => { const t = curTeam(); Store.saveTeam(Object.assign({}, t, { name: el.value.trim() || 'Untitled team' })); },
    budget: (el) => { A.budget = el.value; const t = curTeam(); const g = Evaluate.estimateGames(A.budget, A.meta.teams.length, t.star >= 0).total; $('est-line').textContent = UI.estLine(g); },
    star: (el) => { const t = Core.clone(curTeam()); t.star = parseInt(el.value, 10); save(t); },
    share: (el) => { const t = Core.clone(curTeam()); t.share = clamp(parseInt(el.value, 10) || 35, 10, 100) / 100; save(t); },
    species: (el) => {
      const t = Core.clone(curTeam()); const i = +el.dataset.i; const name = el.value.trim();
      const hit = Core.LEGAL.species.find(s => s.n.toLowerCase() === name.toLowerCase());
      if (!hit) { UI.toast(`"${name}" is not legal in Reg M-D.`); UI.rerender(true); return; }
      if (t.sets.some((s, q) => q !== i && s.species === hit.n)) { UI.toast('Species Clause: you already have ' + hit.n); UI.rerender(true); return; }
      t.sets[i] = UI.defaultSet(hit.n, t.sets.filter((_, q) => q !== i)); const used = new Set(t.sets.filter((_, q) => q !== i).map(s => s.item)); if (used.has(t.sets[i].item)) t.sets[i].item = '';
      save(t);
    },
    field: (el) => { const t = Core.clone(curTeam()); const i = +el.dataset.i; t.sets[i][el.dataset.f] = el.value.trim(); save(t); },
    move: (el) => { const t = Core.clone(curTeam()); const i = +el.dataset.i, k = +el.dataset.k; t.sets[i].moves[k] = el.value.trim(); t.sets[i].moves = t.sets[i].moves.filter((m, q) => m || q < 4); save(t); },
    sp: (el) => { const t = Core.clone(curTeam()); const i = +el.dataset.i; t.sets[i].evs[el.dataset.k] = clamp(parseInt(el.value, 10) || 0, 0, 32); save(t); },
  });

  // ---------- Types ----------
  function multCell(m) { const c = m === 0 ? 'm0' : m >= 4 ? 'm4' : m >= 2 ? 'm2' : m === 1 ? 'm1' : m <= 0.25 ? 'm025' : 'm05'; const txt = m === 0 ? '0' : m === 0.5 ? '½' : m === 0.25 ? '¼' : m === 1 ? '' : m + '×'; return `<div class="cell ${c}" title="${m}×">${txt}</div>`; }
  function typesHtml(t) {
    const ta = Core.typeAnalysis(t.sets, A.meta);
    const T = Core.TYPES;
    let h = '<div class="stack">';
    h += `<div class="card"><h3>What hits your team</h3><p class="muted small">Damage multiplier each attacking type deals to each Pokémon, using its Mega form where it holds a Mega Stone, and abilities that absorb or halve a type (Levitate, Flash Fire, Thick Fat and similar).</p><div class="scroll"><table class="heat"><thead><tr><th></th>${ta.def.map(r => `<th class="h" title="${esc(r.species)}${r.mega ? ' (Mega)' : ''}"><span class="vh">${esc(r.species.replace(/-Mega.*/, ''))}${r.mega ? ' ★' : ''}</span></th>`).join('')}<th class="h wr" title="Weak / resist count"><span class="vh">Weak · Resist</span></th></tr></thead><tbody>${T.map((x, i) => { const sm = ta.summary[i]; const res = sm.resist + sm.immune; return `<tr><th style="text-align:left;padding-right:6px"><span class="tchip t-${x}">${x}</span></th>${ta.def.map(r => `<td>${multCell(r.row[i])}</td>`).join('')}<td><div class="cell wrc ${sm.weak >= 3 && res <= 1 ? 'm2' : 'm1'}">${sm.weak}<span class="muted"> · </span>${res}</div></td></tr>`; }).join('')}</tbody></table></div><p class="muted small" style="margin-top:6px">★ means the Pokémon is shown in its Mega form.</p>
 <p style="margin-top:10px">${ta.shared.length ? `<b class="err">Shared weakness:</b> ${esc(ta.shared.join(', '))}. Three or more of your Pokémon are weak to it with at most one resist.` : '<b class="ok">No shared weakness.</b> No type hits three or more of your Pokémon without a resist.'}</p></div>`;
    h += `<div class="card"><h3>What your moves hit</h3><p class="muted small">How many of your Pokémon carry a damaging move that is super effective against a single-typed target. Zero means a coverage gap.</p><div class="scroll"><table class="tbl"><thead><tr><th>Target type</th><th>Super effective from</th><th>Best multiplier</th></tr></thead><tbody>${ta.off.table.map(r => `<tr><td><span class="tchip t-${r.type}">${r.type}</span></td><td>${r.count ? esc(ta.off.rows.filter((_, q) => r.by[q] >= 2).map(x => x.species).join(', ')) : '<span class="err">No Pokémon</span>'}</td><td class="mono">${r.best}×</td></tr>`).join('')}</tbody></table></div>${ta.gaps.length ? `<p class="err">Coverage gaps: ${esc(ta.gaps.join(', '))}.</p>` : ''}</div>`;
    if (ta.exposure) {
      const ex = ta.exposure;
      h += `<div class="card"><h3>How you fare against the current field</h3><p class="muted small">Share of damaging moves in the top ${A.meta.teams.length} teams, weighted by team usage, and how your team takes each type on average (1.00 is neutral, lower is better). Overall exposure: <b class="mono">${ex.score.toFixed(2)}</b>.</p><div class="scroll"><table class="tbl"><thead><tr><th>Type</th><th>Share of field</th><th>You take</th><th>Weakest</th></tr></thead><tbody>${ex.rows.filter(r => r.share > 0.005).map(r => `<tr><td><span class="tchip t-${r.type}">${r.type}</span></td><td><div class="wr"><div class="bar"><i style="width:${Math.min(100, r.share * 400)}%"></i></div><b>${(r.share * 100).toFixed(0)}%</b></div></td><td class="mono ${r.avg > 1.1 ? 'err' : r.avg < 0.9 ? 'ok' : ''}">${r.avg.toFixed(2)}×</td><td class="small">${esc(r.worst.join(', ') || '-')}</td></tr>`).join('')}</tbody></table></div></div>`;
    }
    return h + '</div>';
  }

  // ---------- Results ----------
  function byTyping(t, r) {
    const out = [];
    A.meta.teams.forEach((o, j) => { o._types = o._types || new Set(o.team.flatMap(s => { const f = Core.battleForm(s); const sp = Core.specInfo(s.species); return [...(sp ? sp.t : []), ...f.types]; })); });
    for (const ty of Core.TYPES) {
      let s = 0, w = 0, n = 0;
      A.meta.teams.forEach((o, j) => { if (o._types.has(ty)) { s += r.W[j] * r.rows[j].wr; w += r.W[j]; n++; } });
      if (n >= 2) out.push({ type: ty, wr: s / w, n });
    }
    return out.sort((a, b) => a.wr - b.wr);
  }
  function resultsHtml(t) {
    const r = t.result;
    if (!r) return `<div class="card"><h3>No simulation yet</h3><p>The simulation plays your team against the ${A.meta.teams.length} most-used teams, tries every four-Pokémon pick, and builds a plan for which four to bring against each. ${t.star >= 0 ? `It will bring ${esc(t.sets[t.star].species)} in at least ${pct(t.share == null ? 0.35 : t.share)}% of games.` : ''}</p><button class="btn primary" data-act="run-eval" ${UI.runBusy() ? 'disabled' : ''}>Run simulation</button></div>`;
    const stale = UI.teamSig(t.sets) !== r.sig;
    const team = t.sets;
    const nm = (idx) => idx.map(i => team[i] ? team[i].species : '?').join(', ');
    let h = '<div class="stack">';
    if (stale) h += '<div class="card flat" style="border-color:var(--warn)"><b>These results are for an earlier version of this team.</b><div class="muted small">Run the simulation again to update them.</div></div>';
    h += `<div class="hero"><div class="tile"><b>${pct(r.planWR)}%</b><span>With the pick plan (±${(r.planSE * 196).toFixed(1)} pts, 95%)</span></div><div class="tile"><b>${pct(r.baseWR)}%</b><span>Bot chooses its own four</span></div><div class="tile"><b>${pct(r.fixedWR)}%</b><span>Best single fixed four</span></div>${r.star >= 0 ? `<div class="tile"><b>${pct(r.starShare)}%</b><span>Games with ${esc(team[r.star] ? team[r.star].species : 'star')}${r.feasible ? '' : ' (below your minimum)'}</span></div>` : ''}</div>`;
    h += `<div class="muted small">${r.games.toLocaleString()} games in ${PoolKit.fmtDur(r.seconds)} · ${esc(Evaluate.BUDGETS[r.budget] ? Evaluate.BUDGETS[r.budget].label : r.budget)} depth · meta ${esc(r.metaVersion || '')} · vs ${r.field.length} teams, weighted by usage. Opponents are played by the same bot with open team sheets, so a good human who counter-picks will beat these numbers.</div>`;
    const rowsSorted = r.rows.map((x, j) => ({ x, j })).sort((a, b) => r.fieldUses[b.j] - r.fieldUses[a.j]);
    h += `<div class="card"><h3>Pick plan by opponent</h3><p class="muted small">Most common teams first. Win rates come from fresh games, not the screening that chose the four.</p>${rowsSorted.map(({ x, j }) => `<div class="g-match"><div class="g-head"><span class="small">${esc(r.field[j].join(' · '))}</span><div class="wr" style="min-width:120px"><div class="bar"><i style="width:${pct(x.wr)}%;background:${x.wr >= 0.55 ? 'var(--good)' : x.wr < 0.45 ? 'var(--bad)' : 'var(--accent)'}"></i></div><b>${pct(x.wr)}%</b></div></div><div class="small"><b>Bring</b> ${esc(nm(r.picks[x.best]))}${x.lead ? ` · <b>Lead</b> ${esc(nm(x.lead.idx))}` : ''}</div>${x.mix > 0 && x.alt ? `<div class="muted small">${pct(x.mix)}% of the time bring ${esc(nm(r.picks[x.alt.pick]))} instead${x.alt.lead ? ` (lead ${esc(nm(x.alt.lead.idx))})` : ''}, so the star reaches its share.</div>` : ''}<div class="muted small">${r.fieldUses[j]} uses in the sample</div></div>`).join('')}</div>`;
    const mv = r.marginals.map((v, i) => ({ s: team[i] ? team[i].species : '?', v })).sort((a, b) => b.v - a.v);
    const mx = Math.max(0.01, ...mv.map(m => Math.abs(m.v)));
    h += `<div class="card"><h3>Who earns their slot</h3><p class="muted small">Win rate when brought minus win rate when left home, over every four tested. Under about 3 points is noise.</p>${mv.map(m => `<div class="row" style="margin:4px 0"><span style="width:110px">${esc(m.s)}</span><div class="bar grow" style="position:relative"><i style="position:absolute;${m.v >= 0 ? 'left:50%' : 'right:50%'};width:${Math.abs(m.v) / mx * 50}%;background:${m.v >= 0 ? 'var(--good)' : 'var(--bad)'}"></i></div><span class="mono" style="width:56px;text-align:right">${m.v >= 0 ? '+' : ''}${(m.v * 100).toFixed(1)}</span></div>`).join('')}</div>`;
    const ty = byTyping(t, r);
    if (ty.length) h += `<div class="card"><h3>Win rate against teams that carry a type</h3><p class="muted small">Weighted win rate over opponent teams with at least one Pokémon of that type. Lowest first, so your problem typings are on top.</p><div class="scroll"><table class="tbl"><tbody>${ty.map(x => `<tr><td style="width:90px"><span class="tchip t-${x.type}">${x.type}</span></td><td><div class="wr"><div class="bar"><i style="width:${pct(x.wr)}%;background:${x.wr >= 0.55 ? 'var(--good)' : x.wr < 0.45 ? 'var(--bad)' : 'var(--accent)'}"></i></div><b>${pct(x.wr)}</b></div></td><td class="muted small">${x.n} teams</td></tr>`).join('')}</tbody></table></div></div>`;
    h += UI.consensusHtml(t);
    return h + '<div class="row"><button class="btn primary" data-act="run-eval" ' + (UI.runBusy() ? 'disabled' : '') + '>Run again</button></div></div>';
  }

  // ---------- Guide ----------
  function guideHtml(t) {
    const ta = Core.typeAnalysis(t.sets, A.meta);
    const f = Guide.buildFacts(t.sets, t.result, ta, A.meta);
    const body = Guide.renderHtml(f);
    let h = `<div class="stack">`;
    if (t.result && UI.teamSig(t.sets) !== t.result.sig) h += '<div class="card flat" style="border-color:var(--warn)"><b>The plan below uses results from an earlier version of this team.</b><div class="muted small">Run the simulation again to refresh it.</div></div>';
    h += `<div class="card" id="guide-body">${body}</div>`;
    h += `<div class="card"><h3>A written coaching guide</h3><p class="muted small">Claude reads the same facts as the guide above and writes a short coaching note. It does not see anything else.</p><div id="coach-out">${t.guideText ? `<div style="white-space:pre-wrap">${esc(t.guideText)}</div>` : ''}</div><div class="row" style="margin-top:8px"><button class="btn" data-act="coach-write" id="coach-btn">${t.guideText ? 'Write it again' : 'Write it with Claude'}</button><span class="muted small" id="coach-note"></span></div></div>`;
    return h + '</div>';
  }

  Object.assign(UI.actions, {
    tab: (el) => { UI.go('team', A.route.id, el.dataset.tab); },
    'run-eval': () => { const t = curTeam(); UI.startEvaluate(t.id, A.budget || 'standard'); },
    'open-evolve': (el) => UI.go('evolve', el.dataset.id),
    'fill-team': () => {
      const t = Core.clone(curTeam()); if (t.sets.length >= 6) return;
      const r = Fill.complete(t.sets, A.meta, 6); if (!r.added.length) { UI.toast('Could not find a Pokémon that fits.'); return; }
      t.sets = r.sets; save(t);
      UI.toast('Added ' + r.added.join(', ') + (r.filled.length ? ', and filled the empty items and moves' : '') + '.', 6000);
    },
    'fill-blanks': () => {
      const t = Core.clone(curTeam()); const r = Core.fillBlanks(t.sets, A.meta); if (!r.changes.length) { UI.toast('Nothing to fill in.'); return; }
      t.sets = r.sets; save(t); UI.toast('Filled in: ' + r.changes.join('; ') + '.', 7000);
    },
    'rm-mon': (el) => { const t = Core.clone(curTeam()); const i = +el.dataset.i; if (!t.sets.length) return; t.sets.splice(i, 1); if (t.star === i) t.star = -1; else if (t.star > i) t.star--; save(t); },
    'export-team': () => { const t = curTeam(); UI.dialog(`<h3>Export ${esc(t.name)}</h3><p class="muted small">Showdown format. Paste it into Pokémon Showdown or share it.</p><textarea readonly id="exp-text">${esc(Core.exportTeam(t.sets))}</textarea><div class="row" style="margin-top:10px"><button class="btn primary" data-act="copy-export">Copy</button><button class="btn" data-act="dlg-close">Close</button></div>`, () => { const ta = $('exp-text'); ta.focus(); ta.select(); }); },
    'copy-export': () => UI.copy($('exp-text').value),
    'dup-team': () => { const t = Core.clone(curTeam()); const n = Store.saveTeam(Object.assign(t, { id: Store.newId(), name: t.name + ' copy', createdAt: Date.now(), result: null, evo: null, guideText: null })); UI.toast('Duplicated'); UI.go('team', n.id, 'sets'); },
    'del-team': () => { const t = curTeam(); UI.dialog(`<h3>Delete ${esc(t.name)}?</h3><p>This removes the team and its results from every device. It cannot be undone.</p><div class="row"><button class="btn danger" data-act="del-confirm">Delete team</button><button class="btn" data-act="dlg-close">Keep it</button></div>`); },
    'del-confirm': () => { const id = A.route.id; UI.closeDialog(); Store.deleteTeam(id); UI.toast('Team deleted'); UI.go('home'); },
    'coach-write': async () => {
      const t = curTeam(); const btn = $('coach-btn'); const note = $('coach-note'); const out = $('coach-out');
      let sample = null; try { sample = globalThis.claude && claude.use ? await claude.use('sample') : null; } catch (e) { sample = null; }
      if (!sample) { note.textContent = 'Asking Claude is not available in this view.'; return; }
      const ta = Core.typeAnalysis(t.sets, A.meta); const f = Guide.buildFacts(t.sets, t.result, ta, A.meta);
      btn.disabled = true; note.textContent = 'Claude is writing…';
      try {
        const res = await sample(Guide.claudePrompt(t.sets, f), { modelTier: 'default', cache: false, onText: ({ text }) => { out.innerHTML = `<div style="white-space:pre-wrap">${esc(text)}</div>`; } });
        const cur = Store.get(t.id); Store.saveTeam(Object.assign({}, cur, { guideText: res.text, guideSig: UI.teamSig(t.sets) })); note.textContent = 'Saved with this team.';
      } catch (e) { note.textContent = e && e.code === 'not_granted' ? 'Asking Claude is not enabled for this page.' : 'Claude could not answer right now. ' + (e && e.message || ''); }
      finally { btn.disabled = false; }
    },
  });
})();
