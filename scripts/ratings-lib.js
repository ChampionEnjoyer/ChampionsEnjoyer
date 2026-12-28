// Shared maths for the ratings job (scripts/build-ratings.js plays the games, scripts/merge-ratings.js fits them).
// No game code in here: it only turns "this team of six won this share of its games" into a rating for every Pokémon and a synergy for pairs.
//
// The model, for one kind of opponent (top teams, or the off-meta mix):
//     win rate of a team  =  baseline + (rating of each of its six Pokémon) + (synergy of each of its 15 pairs) + (a small shift for the job it was played in)
// The numbers are found by penalised weighted least squares: a Pokémon or pair seen only a few times is pulled toward zero (or toward last
// week's value), so a lucky handful of games cannot make a rating. The penalty grows with how much evidence last week already held,
// which lets the file learn week after week without keeping every game ever played.
'use strict';

function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

const STD_GAMES = 16;            // a team that played this many games against one kind of opponent counts as one standard observation
const DEFAULTS = {
  lamSpecies: 10,                // pull of a Pokémon's rating toward zero, in standard observations
  lamPair: 40,                   // pairs are noisier, so they are pulled harder
  lamSlice: 1,                   // the small per-job shift
  priorWeight: 0.5,              // last week's evidence counts half as much as this week's
  priorCap: 3000,                // but never more than this many observations' worth
  minPair: 6,                    // a pair seen fewer times than this is not fitted at all
  iters: 400, tol: 1e-7,
};

// obs: [{ sp: [six species indices], sl: job index, y: win fraction (0 to 1), w: weight (games / 16) }]
// S: how many species. prior (all optional): { sp: Float64Array(S) rating, spN: Float64Array(S) evidence, pairs: Map(a*S+b -> {b, n}) } with a < b.
function fitOutcome(obs, S, options) {
  const o = Object.assign({}, DEFAULTS, options || {});
  const prior = o.prior || {};
  const N = obs.length;
  if (!N) return { ok: false, reason: 'no observations' };

  // which pairs get a column
  const cnt = new Map();
  for (const r of obs) { const s = r.sp; for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) { const a = Math.min(s[i], s[j]), b = Math.max(s[i], s[j]); const k = a * S + b; cnt.set(k, (cnt.get(k) || 0) + 1); } }
  const pairKeys = []; const pairCol = new Map();
  for (const [k, c] of cnt) if (c >= o.minPair) { pairCol.set(k, S + pairKeys.length); pairKeys.push(k); }
  const P = pairKeys.length;
  let L = 0; for (const r of obs) if (r.sl + 1 > L) L = r.sl + 1;
  const D = S + P + L;

  // feature columns of each observation
  const idx = new Array(N);
  for (let n = 0; n < N; n++) {
    const r = obs[n], s = r.sp, f = [];
    for (let i = 0; i < 6; i++) f.push(s[i]);
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) { const a = Math.min(s[i], s[j]), b = Math.max(s[i], s[j]); const c = pairCol.get(a * S + b); if (c !== undefined) f.push(c); }
    f.push(S + P + r.sl);
    idx[n] = Int32Array.from(f);
  }

  // starting point (last week's values) and penalties
  const b0 = new Float64Array(D), lam = new Float64Array(D);
  for (let s = 0; s < S; s++) { b0[s] = prior.sp ? (prior.sp[s] || 0) : 0; lam[s] = o.lamSpecies + o.priorWeight * Math.min(o.priorCap, prior.spN ? (prior.spN[s] || 0) : 0); }
  for (let p = 0; p < P; p++) { const pr = prior.pairs && prior.pairs.get(pairKeys[p]); b0[S + p] = pr ? pr.b : 0; lam[S + p] = o.lamPair + o.priorWeight * Math.min(o.priorCap, pr ? pr.n : 0); }
  for (let l = 0; l < L; l++) lam[S + P + l] = o.lamSlice;

  // residual against the starting point, with a fresh baseline
  let sw = 0, sy = 0; const xb0 = new Float64Array(N);
  for (let n = 0; n < N; n++) { let t = 0; const f = idx[n]; for (let k = 0; k < f.length; k++) t += b0[f[k]]; xb0[n] = t; sw += obs[n].w; sy += obs[n].w * (obs[n].y - t); }
  const mu = sy / sw;
  const g = new Float64Array(D); const diag = new Float64Array(D); const evid = new Float64Array(D);
  for (let n = 0; n < N; n++) { const w = obs[n].w, res = obs[n].y - mu - xb0[n], f = idx[n]; for (let k = 0; k < f.length; k++) { g[f[k]] += w * res; diag[f[k]] += w; evid[f[k]] += w; } }
  for (let j = 0; j < D; j++) diag[j] += lam[j];

  // conjugate gradient on (X'WX + penalty) delta = X'W residual, with the diagonal as preconditioner
  const tmp = new Float64Array(N);
  const mulA = (v, out) => {
    for (let n = 0; n < N; n++) { let t = 0; const f = idx[n]; for (let k = 0; k < f.length; k++) t += v[f[k]]; tmp[n] = t * obs[n].w; }
    for (let j = 0; j < D; j++) out[j] = lam[j] * v[j];
    for (let n = 0; n < N; n++) { const t = tmp[n], f = idx[n]; for (let k = 0; k < f.length; k++) out[f[k]] += t; }
  };
  const x = new Float64Array(D), r = Float64Array.from(g), z = new Float64Array(D), p = new Float64Array(D), Ap = new Float64Array(D);
  for (let j = 0; j < D; j++) { z[j] = r[j] / diag[j]; p[j] = z[j]; }
  let rz = 0, g2 = 0; for (let j = 0; j < D; j++) { rz += r[j] * z[j]; g2 += g[j] * g[j]; }
  let it = 0;
  for (; it < o.iters && g2 > 0; it++) {
    mulA(p, Ap);
    let pAp = 0; for (let j = 0; j < D; j++) pAp += p[j] * Ap[j];
    if (!(pAp > 0)) break;
    const alpha = rz / pAp; let r2 = 0;
    for (let j = 0; j < D; j++) { x[j] += alpha * p[j]; r[j] -= alpha * Ap[j]; r2 += r[j] * r[j]; }
    if (Math.sqrt(r2) <= o.tol * Math.sqrt(g2)) { it++; break; }
    let rzNew = 0; for (let j = 0; j < D; j++) { z[j] = r[j] / diag[j]; rzNew += r[j] * z[j]; }
    const beta = rzNew / rz; rz = rzNew;
    for (let j = 0; j < D; j++) p[j] = z[j] + beta * p[j];
  }

  const beta = new Float64Array(D); for (let j = 0; j < D; j++) beta[j] = b0[j] + x[j];
  // the ratings only mean something relative to each other, so centre them (weighted by how often each Pokémon was seen) and let the baseline take the rest
  let mw = 0, ms = 0; for (let s = 0; s < S; s++) { mw += evid[s]; ms += evid[s] * beta[s]; }
  const centre = mw > 0 ? ms / mw : 0;
  const rating = new Float64Array(S); for (let s = 0; s < S; s++) rating[s] = beta[s] - centre;

  // how noisy one standard observation is, and so how far to trust each rating
  let sse = 0; for (let n = 0; n < N; n++) { let t = mu; const f = idx[n]; for (let k = 0; k < f.length; k++) t += beta[f[k]]; const e = obs[n].y - t; sse += obs[n].w * e * e; }
  const sigma = Math.sqrt(sse / Math.max(1, sw));
  const teams = new Int32Array(S); for (let n = 0; n < N; n++) for (let i = 0; i < 6; i++) teams[obs[n].sp[i]]++;
  const se = new Float64Array(S); for (let s = 0; s < S; s++) se[s] = sigma / Math.sqrt(Math.max(1e-9, evid[s] + lam[s]));
  const pairs = pairKeys.map((k, i) => ({ a: Math.floor(k / S), b: k % S, syn: beta[S + i], n: cnt.get(k), se: sigma / Math.sqrt(Math.max(1e-9, evid[S + i] + lam[S + i])) }));
  return { ok: true, mu: mu + centre * 6, rating, se, teams, evidence: evid.slice(0, S), pairs, sigma, iterations: it, features: { species: S, pairs: P, jobs: L }, observations: N };
}

function pearson(a, b) {
  const n = a.length; if (n < 3) return null;
  let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
}

// Split the games in two at random, rate the Pokémon from each half on its own (no help from last week) and see how well the two agree.
// A high number means the ratings are mostly signal; near zero means they are mostly luck at this sample size.
// "full" estimates how reliable the rating from all the games is (the Spearman-Brown step-up of the half-to-half correlation).
function reliability(obs, S, seed, options) {
  const rng = mulberry(seed || 7); const A = [], B = [];
  for (const r of obs) (rng() < 0.5 ? A : B).push(r);
  const o = Object.assign({}, options || {}); delete o.prior;
  const fa = fitOutcome(A, S, o), fb = fitOutcome(B, S, o);
  if (!fa.ok || !fb.ok) return { r: null, full: null, species: 0 };
  const xa = [], xb = []; const minTeams = 15;
  for (let s = 0; s < S; s++) if (fa.teams[s] >= minTeams && fb.teams[s] >= minTeams) { xa.push(fa.rating[s]); xb.push(fb.rating[s]); }
  const r = pearson(xa, xb);
  return { r, full: r === null ? null : (r <= 0 ? 0 : 2 * r / (1 + r)), species: xa.length };
}

module.exports = { mulberry, fitOutcome, reliability, pearson, STD_GAMES, DEFAULTS };
