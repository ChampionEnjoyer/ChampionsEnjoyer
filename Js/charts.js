// Small inline-SVG charts. No dependencies, so they render anywhere the page runs.
(function () {
  'use strict';
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLORS = { cyan: 'var(--cyan)', red: 'var(--hot)', gold: 'var(--gold)', dim: 'var(--dim)' };

  // series: [{name, color, dashed, points:[{x, y}]}], y values are 0..1 when opts.pct is set
  function lineChart(series, opts) {
    opts = opts || {};
    const W = opts.w || 340, H = opts.h || 170, L = 34, R = 14, T = 12, B = 26;
    const xs = series.flatMap(s => s.points.map(p => p.x)); if (!xs.length) return '';
    const x0 = opts.xMin != null ? opts.xMin : Math.min(...xs), x1 = opts.xMax != null ? opts.xMax : Math.max(...xs);
    const ys = series.flatMap(s => s.points.map(p => p.y));
    let y0 = opts.yMin != null ? opts.yMin : Math.max(0, Math.floor((Math.min(...ys) - 0.05) * 10) / 10), y1 = opts.yMax != null ? opts.yMax : Math.min(1, Math.ceil((Math.max(...ys) + 0.05) * 10) / 10);
    if (y1 - y0 < 0.2) { y0 = Math.max(0, y0 - 0.1); y1 = Math.min(1, y1 + 0.1); }
    const sx = (x) => L + (x1 === x0 ? (W - L - R) / 2 : (x - x0) / (x1 - x0) * (W - L - R));
    const sy = (y) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
    const fmt = opts.fmt || ((v) => Math.round(v * 100) + '%');
    let g = '';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) { const v = y0 + (y1 - y0) * i / ticks; g += `<line x1="${L}" x2="${W - R}" y1="${sy(v).toFixed(1)}" y2="${sy(v).toFixed(1)}" class="ch-grid"/><text x="${L - 5}" y="${(sy(v) + 3).toFixed(1)}" class="ch-t" text-anchor="end">${fmt(v)}</text>`; }
    if (opts.ref != null && opts.ref >= y0 && opts.ref <= y1) g += `<line x1="${L}" x2="${W - R}" y1="${sy(opts.ref).toFixed(1)}" y2="${sy(opts.ref).toFixed(1)}" class="ch-ref"/>`;
    const xl = opts.xLabels || xs.filter((v, i, a) => a.indexOf(v) === i);
    xl.forEach(x => { g += `<text x="${sx(x).toFixed(1)}" y="${H - 8}" class="ch-t" text-anchor="middle">${esc(opts.xFmt ? opts.xFmt(x) : x)}</text>`; });
    series.forEach(s => {
      const pts = s.points.map(p => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
      g += `<polyline points="${pts}" fill="none" stroke="${COLORS[s.color] || s.color}" stroke-width="2" ${s.dashed ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round" stroke-linecap="round"/>`;
      s.points.forEach(p => { g += `<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3" fill="${COLORS[s.color] || s.color}"><title>${esc(s.name)}: ${fmt(p.y)}</title></circle>`; });
      const last = s.points[s.points.length - 1];
      g += `<text x="${Math.min(W - R, sx(last.x) + 2).toFixed(1)}" y="${(sy(last.y) - 7).toFixed(1)}" class="ch-v" text-anchor="end" fill="${COLORS[s.color] || s.color}">${fmt(last.y)}</text>`;
    });
    const legend = series.map(s => `<span class="ch-key"><i style="background:${COLORS[s.color] || s.color}"></i>${esc(s.name)}</span>`).join('');
    const label = opts.label || series.map(s => s.name).join(', ');
    return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${g}</svg><figcaption>${legend}</figcaption></figure>`;
  }

  // horizontal bars: rows [{label, value (0..1), note, color}]
  function barRows(rows, opts) {
    opts = opts || {};
    return `<div class="bars">${rows.map(r => `<div class="bar-row"><span class="bar-l">${esc(r.label)}</span><span class="bar-t"><i style="width:${Math.max(0, Math.min(100, r.value * 100)).toFixed(1)}%;background:${COLORS[r.color] || r.color || 'var(--cyan)'}"></i></span><span class="bar-v mono">${esc(r.note != null ? r.note : Math.round(r.value * 100) + '%')}</span></div>`).join('')}</div>`;
  }

  // momentum: points [{turn, v}] where v in -1..1 (positive favours side 1); events [{turn, text, kind}]
  function momentumChart(points, events, opts) {
    opts = opts || {};
    const W = opts.w || 340, H = opts.h || 190, L = 30, R = 10, T = 12, B = 24;
    if (!points.length) return '';
    const x0 = Math.min(...points.map(p => p.turn)), x1 = Math.max(...points.map(p => p.turn));
    const sx = (x) => L + (x1 === x0 ? 0 : (x - x0) / (x1 - x0)) * (W - L - R);
    const sy = (v) => T + (1 - (v + 1) / 2) * (H - T - B);
    let g = `<line x1="${L}" x2="${W - R}" y1="${sy(0)}" y2="${sy(0)}" class="ch-ref"/>`;
    [-1, -0.5, 0.5, 1].forEach(v => { g += `<line x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}" class="ch-grid"/>`; });
    g += `<text x="${L - 5}" y="${sy(1) + 3}" class="ch-t" text-anchor="end">P1</text><text x="${L - 5}" y="${sy(-1) + 3}" class="ch-t" text-anchor="end">P2</text>`;
    const area = points.map(p => `${sx(p.turn).toFixed(1)},${sy(p.v).toFixed(1)}`);
    g += `<polygon points="${sx(points[0].turn)},${sy(0)} ${area.join(' ')} ${sx(points[points.length - 1].turn)},${sy(0)}" fill="var(--cyan)" opacity=".14"/>`;
    g += `<polyline points="${area.join(' ')}" fill="none" stroke="var(--cyan)" stroke-width="2" stroke-linejoin="round"/>`;
    (events || []).forEach(e => {
      const p = points.find(q => q.turn === e.turn) || points[points.length - 1];
      const col = e.kind === 'ko' ? 'var(--hot)' : e.kind === 'flag' ? 'var(--gold)' : 'var(--cyan)';
      g += `<circle cx="${sx(e.turn).toFixed(1)}" cy="${sy(p.v).toFixed(1)}" r="4.5" fill="${col}" stroke="var(--bg)" stroke-width="1.5"><title>Turn ${e.turn}: ${esc(e.text)}</title></circle>`;
    });
    const tl = []; for (let t = x0; t <= x1; t += Math.max(1, Math.ceil((x1 - x0) / 8))) tl.push(t);
    tl.forEach(t => { g += `<text x="${sx(t).toFixed(1)}" y="${H - 8}" class="ch-t" text-anchor="middle">${t}</text>`; });
    return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label || 'Momentum by turn')}">${g}</svg><figcaption><span class="ch-key"><i style="background:var(--cyan)"></i>Advantage (HP lead)</span><span class="ch-key"><i style="background:var(--hot)"></i>KO</span><span class="ch-key"><i style="background:var(--gold)"></i>Review</span></figcaption></figure>`;
  }

  globalThis.Charts = { lineChart, barRows, momentumChart, esc };
})();
