// Evolve wizard: 1 keep, 2 lock, 3 limit, 4 star, 5 meta and run, 6 result.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const pct = (x) => Math.round(x * 100);
  const isTour = (k) => k === 'sprint' || k === 'focused' || k === 'rigorous';
  const gamesFor = (k, n) => isTour(k) ? Tournament.estimateGames(k, n).total : Evolve.BUDGET_GAMES[k] + n * 32;
  const BUDGET = { quick: ['Quick', 'a few changes, mostly confirms your team'], standard: ['Standard', 'a fair search, recommended'], thorough: ['Thorough', 'the most changes tested, longest wait'], sprint: ['Meta sprint', 'a short tournament against the 12 most-played meta teams only. A fast first read: confirm anything promising with a Rigorous run'], focused: ['Focused tournament', 'a mid-size tournament against the whole field, about an hour on the server queue'], rigorous: ['Rigorous tournament', 'dozens of variants play elimination rounds against the field and each other, then the winner is checked on fresh games'] };
  const team = () => Store.get(A.route.id);

  function initWiz(t) {
    A.wiz = { teamId: t.id, step: 1, keep: t.sets.map(() => false), lock: t.sets.map(() => ({ item: false, ability: false, nature: false, sp: false, moves: [false, false, false, false] })), allow: t.sets.map(() => ({ item: true, moves: true, ability: true, spread: true })), allowSwap: true, allowSwapAny: true, starIndex: t.star >= 0 ? t.star : -1, share: t.share == null ? 0.35 : t.share, budget: 'standard' };
    if (A.wiz.starIndex >= 0) A.wiz.keep[A.wiz.starIndex] = true;
  }
  const dots = (n) => `<div class="steps" aria-hidden="true">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</div>`;
  const nav = (step, canNext) => `<div class="row spread" style="margin-top:16px"><button class="btn" data-act="wiz-back">${step === 1 ? 'Cancel' : 'Back'}</button>${step < 5 ? `<button class="btn primary" data-act="wiz-next" ${canNext === false ? 'disabled' : ''}>Next</button>` : ''}</div>`;

  UI.views.evolve = () => {
    const t = team(); if (!t) return '<p>Team not found.</p>';
    if (!A.wiz || A.wiz.teamId !== t.id) initWiz(t);
    const w = A.wiz; const sets = t.sets;
    const I = UI.Info;
    const head = `<div class="row"><button class="btn small" data-act="wiz-exit">← ${esc(t.name)}</button></div>`;
    if (w.step === 6) return `<div class="stack">${head}${resultHtml(t)}</div>`;
    let h = `<div class="stack">${head}<h2>Evolve this team</h2>${dots(w.step)}`;
    if (w.step === 1) {
      h += `<h3>Which Pokémon must stay?</h3><p class="muted">Tap to keep. Keeping none lets any Pokémon be swapped out.</p><div class="lockgrid">${sets.map((s, i) => `<button class="chip-btn" style="min-height:48px;padding:6px 14px" aria-pressed="${w.keep[i]}" data-act="wiz-keep" data-i="${i}">${esc(s.species)}</button>`).join('')}</div>`;
      if (t.evo) h += `<div class="card flat row spread" style="margin-top:14px"><div><b>Last evolution</b><div class="muted small">${esc(UI.fmtDate(t.evo.at))} · ${t.evo.changed ? t.evo.accepted.length + ' change(s) kept' : 'no change beat your team'}</div></div><button class="btn small" data-act="wiz-show-last">See it</button></div>`;
      h += nav(1);
    } else if (w.step === 2) {
      h += `<h3>What else must stay?</h3><p class="muted">Lock the pieces you do not want touched: item, ability, nature, Stat Points or any single move. Tap <b>i</b> for effects, STAB and matchups.</p>`;
      h += sets.map((s, i) => {
        const l = w.lock[i];
        const all = l.item && l.ability && l.nature && l.sp && l.moves.every(Boolean);
        const fieldChips = [['item', 'Item: ' + (s.item || 'none'), s.item], ['ability', 'Ability: ' + s.ability, s.ability], ['nature', 'Nature: ' + s.nature, ''], ['sp', 'Stat Points', '']].map(([k, lab, rawName]) => {
          const btn = `<button class="chip-btn" aria-pressed="${l[k]}" data-act="wiz-lock" data-i="${i}" data-k="${k}">${esc(lab)}</button>`;
          return (I && rawName && (k === 'item' || k === 'ability')) ? `<span class="chip-wrap">${btn}${I.icoBtn(k, rawName, s, 'info-ico-chip')}</span>` : btn;
        }).join('');
        const moveChips = s.moves.map((m, q) => {
          const btn = `<button class="chip-btn" aria-pressed="${l.moves[q]}" data-act="wiz-lock-move" data-i="${i}" data-q="${q}">${esc(m)}</button>`;
          return I ? `<span class="chip-wrap">${btn}${I.icoBtn('move', m, s, 'info-ico-chip')}</span>` : btn;
        }).join('');
        return `<div class="card flat"><div class="row spread"><b>${esc(s.species)}${w.keep[i] ? ' <span class="pill accent">stays</span>' : ''}</b><button class="chip-btn" aria-pressed="${all}" data-act="wiz-lockall" data-i="${i}">Lock all</button></div><div class="lockgrid" style="margin-top:8px">${fieldChips}${moveChips}</div></div>`;
      }).join('');
      h += nav(2);
    } else if (w.step === 3) {
      h += `<h3>What may be replaced?</h3><p class="muted">Pressed means the search may change it. Changing nothing here means it tries everything that is not locked.</p>`;
      h += sets.map((s, i) => `<div class="card flat"><b>${esc(s.species)}</b><div class="lockgrid" style="margin-top:8px">${[['item', 'Items'], ['moves', 'Moves'], ['ability', 'Ability'], ['spread', 'Nature and Stat Points']].map(([k, lab]) => `<button class="chip-btn" aria-pressed="${w.allow[i][k]}" data-act="wiz-allow" data-i="${i}" data-k="${k}">${lab}</button>`).join('')}</div></div>`).join('');
      h += `<div class="card flat"><div class="lockgrid"><button class="chip-btn" aria-pressed="${w.allowSwap}" data-act="wiz-swap">Swap in other Pokémon</button>${w.allowSwap ? `<button class="chip-btn" aria-pressed="${w.allowSwapAny !== false}" data-act="wiz-swap-any">Any legal Pokémon, not only the top teams</button>` : ''}</div><div class="muted small" style="margin-top:6px">${w.allowSwap ? (w.keep.every(Boolean) ? 'Every Pokémon is kept, so nothing will be swapped.' : (w.allowSwapAny !== false ? 'Only Pokémon you did not keep can be replaced, by any legal Pokémon that fits the team. A swap is kept only if it beats your current team on 1,200 fresh games, so a lucky streak cannot sneak one in. That adds a few minutes when a swap looks promising.' : 'Only Pokémon you did not keep can be replaced, by Pokémon from the current top teams.')) : 'Pokémon stay as they are; only their sets change.'}</div></div>`;
      h += nav(3);
    } else if (w.step === 4) {
      h += `<h3>Which Pokémon is the star?</h3><p class="muted">The star stays on the team, and every pick plan brings it in at least the share you set.</p><div class="lockgrid"><button class="chip-btn" aria-pressed="${w.starIndex < 0}" data-act="wiz-star" data-i="-1">No star, optimize freely</button>${sets.map((s, i) => `<button class="chip-btn" aria-pressed="${w.starIndex === i}" data-act="wiz-star" data-i="${i}">${esc(s.species)}</button>`).join('')}</div>`;
      if (w.starIndex >= 0) h += `<div class="card flat" style="margin-top:12px"><label class="f"><span>Minimum share of games: ${pct(w.share)}%</span><input type="range" min="10" max="100" step="5" value="${pct(w.share)}" data-chg="wiz-share" id="wiz-share" aria-label="Minimum share of games"></label></div>`;
      h += nav(4);
    } else if (w.step === 5) {
      const n = A.meta.teams.length; const games = gamesFor(w.budget, n);
      h += `<h3>Your team plays against the current meta</h3><p class="muted">It is tested against the ${n} most-used teams, weighted by how often each appears. Changes are kept only if they beat your current team on fresh games, then the final team is checked against your original on games the search never saw.</p>
<div class="stack">${Object.keys(BUDGET).map(k => { const g = gamesFor(k, n); return `<button class="card flat team-card" style="${w.budget === k ? 'border-color:var(--accent);outline:2px solid var(--accent)' : ''}" data-act="wiz-budget" data-k="${k}" aria-pressed="${w.budget === k}"><div class="row spread"><b>${BUDGET[k][0]}</b><span class="mono small">${UI.gpsKnown() > 0 ? esc(UI.estimate(g)) : 'measuring…'}</span></div><div class="muted small">${BUDGET[k][1]} · about ${g.toLocaleString()} games</div></button>`; }).join('')}</div>
${UI.whereChooser(games)}
<label class="row tight" style="margin-top:12px;align-items:flex-start;flex-wrap:nowrap"><input type="checkbox" data-chg="wiz-auto" id="wiz-auto" ${w.autoApply === false ? '' : 'checked'} style="width:20px;height:20px;margin-top:2px;flex:none"><span class="small">When it finishes, give the improvements it found (items, moves, spreads) to this team. The earlier sets are kept so you can undo it. Empty items and move slots are always filled first.</span></label>
<div class="tip" style="margin-top:12px">The time is an estimate from this device's speed (${UI.gpsKnown() > 0 ? Math.round(UI.gpsKnown() * 60) + ' games a minute' : 'still being measured'}). It updates while it runs. Keep the page open: it saves progress and can be resumed on another device, but it cannot compute while the app is closed.</div>
<a class="gh-hint" href="https://github.com/ChampionEnjoyer/ChampionsEnjoyer#run-long-evolutions--tournaments-with-your-screen-off-free-on-your-own-github" target="_blank" rel="noopener" title="Opens GitHub in a new tab"><span>Want this to finish with your screen locked?</span> <b>Run it free on your own GitHub →</b></a>
<div class="row spread" style="margin-top:16px"><button class="btn" data-act="wiz-back">Back</button><button class="btn primary" data-act="wiz-start" ${UI.runBusy() ? 'disabled' : ''}>Start evolving${UI.gpsKnown() > 0 ? ' · ' + esc(UI.estimate(games)) : ''}</button></div>`;
      return h + '</div>';
    }
    return h + '</div>';
  };

  function renderMonRolesHtml(summary, starSpecies) {
    if (!summary || !Array.isArray(summary.monStats)) return '';
    const stars = new Set(starSpecies || []);
    const rows = summary.monStats.map(m => {
      const starTag = stars.has(m.species) ? ' <span class="pill gold">Star</span>' : '';
      const roleCls = m.role === 'Core' ? 'good' : m.role === 'Bench' ? 'bad' : '';
      const vs = (m.bestVs || []).map(x => `${esc(x.species)} (${Math.round(x.share * 100)}%)`).join(', ') || '—';
      return `<tr><td><b>${esc(m.species)}</b>${starTag}</td><td><span class="pill ${roleCls}">${esc(m.role)}</span></td><td class="mono">${(m.bringRate * 100).toFixed(0)}%</td><td class="mono">${(m.leadRateWhenBrought * 100).toFixed(0)}%</td><td class="mono">${m.kosPerGame.toFixed(2)}</td><td class="mono">${(m.aliveRateWhenBrought * 100).toFixed(0)}%</td><td class="small muted">${vs}</td></tr>`;
    }).join('');
    return `<div class="card"><h3>How the AI uses this team</h3><p class="small muted">Based on ${summary.games.toLocaleString()} self-play games — use as direction, not an oracle. Gaps ≤0.5% may be noise.</p><div class="scroll"><table class="tbl"><thead><tr><th>Pokémon</th><th>Role</th><th>Bring</th><th>Lead</th><th>KOs/g</th><th>Alive end</th><th>Brought vs</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }

  function resultHtml(t) {
    const e = t.evo; if (!e) return '<div class="card"><h3>No result yet</h3><p class="muted small">A run that is stopped before it finishes leaves no result.</p><button class="btn primary" data-act="wiz-restart">Evolve again</button></div>';
    const I = UI.Info;
    const link = (s) => I ? I.linkify(s) : esc(s);
    const v = e.validation; const lo = (v.diff - 1.96 * v.se) * 100, hi = (v.diff + 1.96 * v.se) * 100;
    let verdict, cls;
    if (!e.changed) { verdict = 'No change beat your current team, so it stays as it is.'; cls = 'accent'; }
    else if (v.z >= 1.64) { verdict = 'The evolved team is better, and the check on fresh games agrees.'; cls = 'good'; }
    else if (v.diff > 0) { verdict = 'The evolved team looks slightly better, but the check on fresh games cannot tell it apart from your original. Treat it as a variant to try, not a proven upgrade.'; cls = 'gold'; }
    else { verdict = 'The changes did not hold up on fresh games. Keep your original.'; cls = 'bad'; }
    let h = `<h2>Evolution result</h2><div class="card"><span class="pill ${cls}">${e.changed ? 'Changes found' : 'No changes'}</span><p style="margin-top:8px"><b>${esc(verdict)}</b></p>
<div class="hero"><div class="tile"><b>${pct(v.origWR)}%</b><span>Your team, fresh games</span></div><div class="tile"><b>${pct(v.evoWR)}%</b><span>Evolved team, fresh games</span></div><div class="tile"><b>${v.diff >= 0 ? '+' : ''}${(v.diff * 100).toFixed(1)}</b><span>Points, 95% range ${lo.toFixed(1)} to ${hi.toFixed(1)}</span></div></div>
<div class="muted small" style="margin-top:8px">${v.gamesPerSide.toLocaleString()} games per team against the top ${A.meta.teams.length}, ${e.gens} search round${e.gens === 1 ? '' : 's'}, ${e.games.toLocaleString()} games in ${PoolKit.fmtDur(e.seconds)}. Fresh games were never used to choose the changes, so this check is not inflated by selection.</div></div>`;
    if (e.mode === 'tournament') {
      const hist = e.history || [];
      if (hist.length) h += `<div class="card"><h3>Search progress</h3><p class="muted small">The best team after each epoch of the tournament. The meta line is the champion's score in its finals, so selection makes it a little optimistic. The validated numbers above are the honest ones.</p>${Charts.lineChart([{ name: 'Top meta teams (search estimate)', color: 'cyan', points: hist.map(x => ({ x: x.epoch, y: x.meta })) }, { name: 'Random legal teams', color: 'gold', dashed: true, points: hist.map(x => ({ x: x.epoch, y: x.off })) }], { xFmt: (x) => 'E' + x, label: 'Champion win rate by epoch' })}</div>`;
      const lastEp = (e.board || []).length ? Math.max(...e.board.map(b => b.epoch)) : 0;
      const fin = (e.board || []).filter(b => b.epoch === lastEp);
      const bits = [];
      if (e.offMeta) bits.push(`Against random legal teams your team won ${pct(e.offMeta.orig)}% and the champion ${pct(e.offMeta.evo)}%. This only catches teams that lose to weak opposition.`);
      if (e.h2h) bits.push(`Head to head, the champion won ${pct(e.h2h.rate)}% of ${e.h2h.n} games against your original.`);
      if (bits.length || fin.length) h += `<div class="card"><h3>Tournament check</h3>${bits.map(b => `<p>${esc(b)}</p>`).join('')}${fin.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>Finalist, last epoch</th><th>Field</th><th>Head to head</th></tr></thead><tbody>${fin.map(b => `<tr><td>${link(b.desc)}</td><td class="mono">${pct(b.field)}%</td><td class="mono">${pct(b.h2h)}%</td></tr>`).join('')}</tbody></table></div>` : ''}</div>`;
    }
    if (e.finalSummary) h += renderMonRolesHtml(e.finalSummary, e.starSpecies || []);
    if (e.accepted.length) h += `<div class="card"><h3>Changes kept</h3><ul>${e.accepted.map(a => `<li>${link(a.desc)} <span class="muted small">${a.diff == null ? '' : `(round ${a.gen}, +${(a.diff * 100).toFixed(1)} points on its ${a.fresh ? `fresh ${a.fresh.games}-game test, z = ${a.fresh.z.toFixed(1)}` : 'confirm test'})`}</span>${a.wide ? ' <span class="pill accent">outside the top teams</span>' : ''}</li>`).join('')}</ul></div>`;
    const tried = (e.tried || []).filter(x => x.confirmed != null).sort((a, b) => b.confirmed - a.confirmed).slice(0, 12);
    if (tried.length) h += `<details class="card ex"><summary>What else was tested (${(e.tried || []).length} changes)</summary><div class="scroll"><table class="tbl"><thead><tr><th>Change</th><th>Confirm test</th></tr></thead><tbody>${tried.map(x => `<tr><td>${link(x.desc)}</td><td class="mono">${x.confirmed >= 0 ? '+' : ''}${(x.confirmed * 100).toFixed(1)}${x.swapCheck ? `<div class="muted small">fresh test ${x.swapCheck.diff >= 0 ? '+' : ''}${(x.swapCheck.diff * 100).toFixed(1)}, z ${x.swapCheck.z.toFixed(1)}${x.verdict === 'swap-not-significant' ? ', not enough to keep' : ''}</div>` : ''}</td></tr>`).join('')}</tbody></table></div><p class="muted small">Single tests carry roughly ±4 points of noise, which is why a change must clear a threshold and the final check uses new games.</p></details>`;
    const setsDetail = I ? `<details class="ex" style="margin-top:10px"><summary>Inspect sets, STAB & move details</summary><div class="stack" style="margin-top:8px">${e.evolved.map(s => `<div class="card flat" style="padding:8px 10px"><b>${esc(s.species)}</b> <span class="small muted">${esc(s.nature)}</span><div class="small" style="margin-top:4px"><b>Item:</b> ${esc(s.item || 'None')}${I.itemInline(s)}</div><div class="small" style="margin-top:4px"><b>Ability:</b> ${esc(s.ability)}${I.abilityInline(s)}</div><div class="info-evo-moves" style="margin-top:6px">${(s.moves || []).map(mv => `<div class="info-evo-mv"><span class="small"><b>${esc(mv)}</b></span>${I.moveInline(s, mv)}</div>`).join('')}</div></div>`).join('')}</div></details>` : '';
    h += `<div class="card"><h3>Evolved team</h3><div class="monrow">${e.evolved.map(s => UI.monChip(s, false)).join('')}</div>${setsDetail}<textarea readonly style="margin-top:10px" id="evo-text">${esc(Core.exportTeam(e.evolved))}</textarea><div class="row" style="margin-top:10px">${t.undoSets && e.applied ? '<span class="pill good">Applied to this team</span><button class="btn" data-act="evo-undo">Undo</button>' : (e.changed && !e.applied ? '<button class="btn primary" data-act="evo-apply">Apply to this team</button>' : '')}<button class="btn" data-act="evo-save-new">Save as a new team</button><button class="btn" data-act="evo-copy">Copy</button><button class="btn" data-act="wiz-restart">Evolve again</button></div></div>`;
    return h;
  }

  Object.assign(UI.actions, {
    'evolve-open': (el, id) => { const t = Store.get(id || A.route.id); if (t && (!A.wiz || A.wiz.teamId !== t.id)) initWiz(t); },
    'wiz-exit': () => UI.go('team', A.route.id, 'results'),
    'wiz-back': () => { const w = A.wiz; if (w.step === 1) { UI.go('team', A.route.id, 'sets'); return; } w.step--; UI.rerender(); },
    'wiz-next': () => { A.wiz.step++; UI.rerender(); },
    'wiz-keep': (el) => { const w = A.wiz; const i = +el.dataset.i; if (w.starIndex === i && w.keep[i]) { UI.toast('The star always stays.'); return; } w.keep[i] = !w.keep[i]; UI.rerender(true); },
    'wiz-lock': (el) => { const l = A.wiz.lock[+el.dataset.i]; l[el.dataset.k] = !l[el.dataset.k]; UI.rerender(true); },
    'wiz-lock-move': (el) => { const l = A.wiz.lock[+el.dataset.i]; l.moves[+el.dataset.q] = !l.moves[+el.dataset.q]; UI.rerender(true); },
    'wiz-lockall': (el) => { const l = A.wiz.lock[+el.dataset.i]; const all = l.item && l.ability && l.nature && l.sp && l.moves.every(Boolean); l.item = l.ability = l.nature = l.sp = !all; l.moves = l.moves.map(() => !all); UI.rerender(true); },
    'wiz-allow': (el) => { const a = A.wiz.allow[+el.dataset.i]; a[el.dataset.k] = !a[el.dataset.k]; UI.rerender(true); },
    'wiz-swap': () => { A.wiz.allowSwap = !A.wiz.allowSwap; UI.rerender(true); },
    'wiz-swap-any': () => { A.wiz.allowSwapAny = A.wiz.allowSwapAny === false; UI.rerender(true); },
    'wiz-star': (el) => { const w = A.wiz; w.starIndex = +el.dataset.i; if (w.starIndex >= 0) w.keep[w.starIndex] = true; UI.rerender(true); },
    'wiz-budget': (el) => { A.wiz.budget = el.dataset.k; UI.rerender(true); },
    'wiz-show-last': () => { A.wiz.step = 6; UI.rerender(); },
    'wiz-restart': () => { initWiz(team()); UI.rerender(); },
    'wiz-start': () => {
      const w = A.wiz; const t = team();
      const cfg = { autoApply: w.autoApply !== false, keep: w.keep.slice(), lock: w.lock.map(l => ({ item: l.item, ability: l.ability, nature: l.nature, sp: l.sp, moves: l.moves.slice() })), allow: w.allow.map(a => Object.assign({}, a)), allowSwap: w.allowSwap, allowSwapAny: w.allowSwap && w.allowSwapAny !== false, starIndex: w.starIndex, share: w.share, budget: w.budget, mode: (w.mode === 'tournament' || isTour(w.budget)) ? 'tournament' : 'evolve', seed: 1000 + Math.floor(Math.random() * 100000000) };
      if (A.where === 'server' && UI.queueAvailable()) { UI.enqueueEvolve(t, cfg).then(ok => { if (ok) { location.hash = 'team-' + t.id + '-sets'; } }); return; }
      UI.startEvolve(t.id, cfg);
    },
    'evo-copy': () => UI.copy($('evo-text').value),
    'evo-apply': () => { if (UI.applyEvolved(team().id, false)) UI.rerender(true); },
    'evo-undo': () => { if (UI.undoApply(team().id)) UI.rerender(true); },
    'evo-save-new': () => { const t = team(); const e = t.evo; const n = Store.saveTeam({ id: Store.newId(), name: t.name + ' (evolved)', sets: Core.clone(e.evolved), star: t.star, share: t.share == null ? 0.35 : t.share }); UI.toast('Saved as a new team'); UI.go('team', n.id, 'sets'); },
  });
  Object.assign(UI.changes, { 'wiz-auto': (el) => { A.wiz.autoApply = !!el.checked; }, 'wiz-share': (el) => { A.wiz.share = (+el.value) / 100; UI.rerender(true); } });
})();
