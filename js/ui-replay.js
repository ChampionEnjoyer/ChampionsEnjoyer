// Replay analyzer: paste or load a Showdown battle log, or play a sample game from one of your teams.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const R = A.replay = { text: '', res: null, side: 'p1', err: '' };
  const pct = (x) => Math.round(x * 100);

  function analyze(text) {
    const r = Replay.parse(text);
    if (r.error) { R.err = r.error; R.res = null; } else { R.err = ''; R.res = r; }
    R.text = text;
  }

  function resultHtml() {
    const r = R.res; if (!r) return '';
    const link = (s) => UI.Info ? UI.Info.linkify(s) : esc(s);
    const me = R.side, them = me === 'p1' ? 'p2' : 'p1'; const nm = (s) => esc(r.players[s]);
    const youWon = r.winSide === me;
    let h = `<div class="hero"><div class="tile"><b>${r.winSide ? (youWon ? 'Win' : 'Loss') : 'No result'}</b><span>${r.winner ? esc(r.winner) + ' won' : 'The log has no winner line'}</span></div><div class="tile"><b>${r.turns}</b><span>Turns</span></div><div class="tile"><b>${r.tally[me].kos} : ${r.tally[them].kos}</b><span>Knock-outs, you : them</span></div></div>`;
    // momentum (keep plain text for SVG chart tooltips)
    const evs = r.events.filter(e => e.kind === 'ko' || (e.kind === 'flag' && e.side === me)).map(e => ({ turn: Math.min(e.turn, r.points[r.points.length - 1].turn), text: e.text, kind: e.kind }));
    const pts = r.points.map(p => ({ turn: p.turn, v: me === 'p1' ? p.v : -p.v }));
    h += `<div class="card"><h3>Momentum</h3><p class="muted small">HP lead after each turn: the total HP fraction of your brought Pokémon minus theirs. Above the middle line you are ahead. Red dots are knock-outs, gold dots are review flags for your side.</p>${Charts.momentumChart(pts, evs, { label: 'HP lead by turn' })}`;
    if (r.swing && Math.abs(r.swing.d) >= 0.08) {
      const dd = me === 'p1' ? r.swing.d : -r.swing.d;
      h += `<p><b>Biggest swing: turn ${r.swing.turn}.</b> The lead moved ${dd >= 0 ? 'toward you' : 'toward them'} by ${Math.round(Math.abs(dd) * 100)} points${r.swing.events && r.swing.events.length ? '. ' + link(r.swing.events.slice(0, 2).join(' ')) : ''}</p>`;
    }
    h += '</div>';
    // key KOs
    const kos = r.events.filter(e => e.kind === 'ko');
    h += `<div class="card"><h3>Key knock-outs</h3>${kos.length ? kos.map(e => `<div class="event ko"><span class="t">T${e.turn}</span><span><b class="${e.side === me ? 'err' : 'ok'}">${e.side === me ? 'Lost' : 'Took'}</b> ${link(e.text)}</span></div>`).join('') : '<div class="muted small">No Pokémon fainted in this log.</div>'}</div>`;
    // flags
    const fl = r.flags[me];
    h += `<div class="card"><h3>Review flags for ${nm(me)}</h3><p class="muted small">Read from the log, not judged by a strong player: turns where your attack was blocked by Protect, had no effect, was heavily resisted or failed. A flag is a place to ask "was there a better move?", not proof of a mistake. A blocked attack into Protect is often a fair read that went wrong. Tap any highlighted move, item or ability for details.</p>
<div class="row tight" style="margin:6px 0"><span class="pill">${r.tally[me].blocked} blocked by Protect</span><span class="pill">${r.tally[me].immune} had no effect</span><span class="pill">${r.tally[me].resisted} resisted hits</span><span class="pill">${r.tally[me].miss} misses</span></div>
${fl.length ? fl.map(e => `<div class="event flag"><span class="t">T${e.turn}</span><span>${link(e.text)}</span></div>`).join('') : '<div class="ok small">Nothing flagged. Every attack of yours landed on something.</div>'}</div>`;
    // damage
    const sideMons = (s) => r.mons.filter(m => m.side === s);
    const mx = Math.max(0.01, ...r.mons.map(m => m.dealt));
    const bars = (s) => Charts.barRows(sideMons(s).map(m => ({ label: m.species, value: m.dealt / mx, note: Math.round(m.dealt * 100) + '% · ' + m.kos + ' KO' + (m.kos === 1 ? '' : 's'), color: s === me ? 'cyan' : 'red' })));
    h += `<div class="card"><h3>Damage dealt</h3><p class="muted small">Percent of the target's HP, added up across hits. A spread move counts once for each target.</p><div class="small muted">${nm(me)} (you)</div>${bars(me)}<div class="small muted" style="margin-top:8px">${nm(them)}</div>${bars(them)}</div>`;
    // setup events
    const info = r.events.filter(e => e.kind === 'info');
    if (info.length) h += `<div class="card"><h3>Field and Mega events</h3>${info.map(e => `<div class="event"><span class="t">T${e.turn}</span><span>${link(e.text)}</span></div>`).join('')}</div>`;
    return h;
  }

  UI.views.replay = () => {
    const teams = Store.list(); const r = R.res;
    return `<div class="stack">
<div class="row spread"><h2>Replay analyzer</h2><span class="pill gold">${esc(A.db.label)}</span></div>
<div class="card flat stack">
 <label class="f"><span>Showdown battle log</span><textarea id="rp-text" class="logbox" placeholder="Paste the log from a Showdown replay (the lines that start with | such as |switch| and |move|), or the replay's JSON." data-inp="rp-text">${esc(R.text)}</textarea></label>
 <div class="row"><label class="btn" style="cursor:pointer">Load a file<input type="file" id="rp-file" accept=".log,.txt,.json,.html,text/*,application/json" data-chg="rp-file" style="display:none"></label><button class="btn primary" data-act="rp-run">Analyze</button><button class="btn" data-act="rp-clear">Clear</button></div>
 ${teams.length ? `<div class="row"><label class="f" style="flex:1;min-width:180px"><span>Or play a sample game with</span><select id="rp-team">${teams.map(t => `<option value="${esc(t.id)}">${esc(t.name || 'Untitled team')}</option>`).join('')}</select></label><button class="btn" data-act="rp-sample">Play and analyze</button></div><div class="small muted">The sample is one game against a random top team, played by the simulator's bot.</div>` : ''}
 ${R.err ? `<div class="err small" role="alert">${esc(R.err)}</div>` : ''}
 ${r ? `<label class="f" style="max-width:260px"><span>Review as</span><select id="rp-side" data-chg="rp-side"><option value="p1"${R.side === 'p1' ? ' selected' : ''}>${esc(r.players.p1)} (player 1)</option><option value="p2"${R.side === 'p2' ? ' selected' : ''}>${esc(r.players.p2)} (player 2)</option></select></label>` : ''}
</div>
<div class="stack" id="rp-out">${resultHtml()}</div>
</div>`;
  };

  Object.assign(UI.inputs, { 'rp-text': (el) => { R.text = el.value; } });
  Object.assign(UI.changes, {
    'rp-side': (el) => { R.side = el.value; UI.rerender(true); },
    'rp-file': (el) => {
      const f = el.files && el.files[0]; if (!f) return; if (f.size > 4e6) { UI.toast('That file is too big for a battle log.'); return; }
      const fr = new FileReader(); fr.onload = () => { analyze(String(fr.result || '')); UI.rerender(true); }; fr.onerror = () => UI.toast('The file could not be read.'); fr.readAsText(f);
    },
  });
  Object.assign(UI.actions, {
    'rp-run': () => { const ta = $('rp-text'); analyze(ta ? ta.value : R.text); UI.rerender(true); },
    'rp-clear': () => { R.text = ''; R.res = null; R.err = ''; UI.rerender(true); },
    'rp-sample': async () => {
      const t = Store.get($('rp-team').value); if (!t) return; if (Core.validate(t.sets).length) { UI.toast('Fix this team\'s legality problems first.'); return; }
      UI.toast('Playing a game…'); await new Promise(r => setTimeout(r, 30));
      try {
        const opp = A.meta.teams[Math.floor(Math.random() * Math.min(12, A.meta.teams.length))];
        const g = Sim.playGame(Core.clone(t.sets), Core.clone(opp.team), Math.floor(Math.random() * 1e6), { keepLog: true });
        const mine = String(t.name || 'Your team').replace(/\|/g, ' '); const theirs = 'Top team: ' + (opp.names || opp.team.map(s => s.species)).slice(0, 3).join(', ');
        const lines = g.log.map(l => l.replace(/^\|player\|p1\|[^|]*/, '|player|p1|' + mine).replace(/^\|player\|p2\|[^|]*/, '|player|p2|' + theirs.replace(/\|/g, ' ')).replace(/^\|win\|A$/, '|win|' + mine).replace(/^\|win\|B$/, '|win|' + theirs.replace(/\|/g, ' ')));
        R.side = 'p1'; analyze(lines.join('\n')); R.text = lines.join('\n'); UI.rerender(true);
      } catch (e) { console.error(e); UI.toast('The sample game could not be played: ' + (e && e.message || e), 5000); }
    },
  });
})();
