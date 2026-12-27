// Simulation pool: Web Workers (falls back to Blob workers, then to the page's own thread),
// with progress, a live time estimate, pause/cancel and a speed calibration kept on this device.
(function () {
  'use strict';

  // The ?v= cache-busting tag of the page's own ui.js, so workers load the same fresh sim.js and bot.js (the big engine files stay unversioned).
  const VQ = (() => { try { const s = document.querySelector('script[src*="js/ui.js"]'); const m = s && /[?&]v=([\w.-]+)/.exec(s.src); return m ? '?v=' + m[1] : ''; } catch (e) { return ''; } })();
  const CAL_KEY = 'pcs.calibration.v1';
  const readCal = () => { try { return JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch (e) { return null; } };
  const writeCal = (c) => { try { localStorage.setItem(CAL_KEY, JSON.stringify(c)); } catch (e) { /* storage unavailable */ } };

  // Rolling speed meter: games finished per second of wall clock.
  class Meter {
    constructor(seedGps) { this.t0 = Date.now(); this.games = 0; this.samples = []; this.seed = seedGps || 0; }
    add(games) { const now = Date.now(); this.games += games; this.samples.push([now, this.games]); const cut = now - 45000; while (this.samples.length > 2 && this.samples[0][0] < cut) this.samples.shift(); }
    gps() {
      const s = this.samples;
      if (s.length >= 3) { const dt = (s[s.length - 1][0] - s[0][0]) / 1000; const dg = s[s.length - 1][1] - s[0][1]; if (dt > 4 && dg > 0) return dg / dt; }
      const el = (Date.now() - this.t0) / 1000;
      if (this.games > 0 && el > 3) return this.games / el;
      return this.seed;
    }
  }
  // seconds -> {mid, lo, hi}; the range widens while we have little data
  function etaRange(remainingGames, gps, confident) {
    if (!gps || gps <= 0) return null;
    const mid = remainingGames / gps;
    const spread = confident ? 0.2 : 0.45;
    return { mid, lo: mid * (1 - spread), hi: mid * (1 + spread) };
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return sec + ' s';
    const m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return m + ' min' + (m < 10 && s >= 10 ? ' ' + s + ' s' : '');
    const h = Math.floor(m / 60); return h + ' h ' + (m % 60) + ' min';
  }
  function fmtRange(r) { if (!r) return 'measuring speed…'; if (r.mid < 20) return 'under half a minute'; return fmtDur(r.lo) + ' to ' + fmtDur(r.hi); }

  class Pool {
    constructor(opts) {
      opts = opts || {};
      const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
      this.size = Math.max(1, Math.min(opts.size || (hc >= 8 ? 4 : hc >= 4 ? 3 : 2), 4));
      this.workers = []; this.mode = 'none'; this.ready = null;
      this.paused = false; this.cancelled = false; this.meter = new Meter(this.calibratedGps());
      this.base = opts.base || '';
    }
    calibratedGps() { const c = readCal(); return c && c.size === this.size ? c.gps : 0; }
    async init() {
      if (this.ready) return this.ready;
      this.ready = (async () => {
        if (typeof Worker !== 'undefined') {
          try { await this._spawn(() => new Worker(this.base + 'js/worker.js' + VQ)); this.mode = 'workers'; return; } catch (e) { this._killAll(); }
          try { const url = await this._blobUrl(); await this._spawn(() => new Worker(url)); this.mode = 'blob-workers'; return; } catch (e) { this._killAll(); }
        }
        this.mode = 'main-thread'; this.size = 1;
      })();
      return this.ready;
    }
    async _blobUrl() {
      const files = ['js/engine.js', 'js/enginepatch.js', 'js/bot.js', 'js/sim.js'];
      const texts = await Promise.all(files.map(f => fetch(this.base + f + (/engine(patch)?\.js$/.test(f) ? '' : VQ)).then(r => { if (!r.ok) throw new Error(f); return r.text(); })));
      const src = texts.join('\n;\n') + '\nself.postMessage({kind:"ready"});self.onmessage=(ev)=>{const m=ev.data;if(m.kind==="patch"){try{self.EnginePatch.apply(m.patch)}catch(e){}return}if(m.kind!=="job")return;try{const t0=Date.now();const res=self.Sim.runMatch(m.job);res.ms=Date.now()-t0;self.postMessage({kind:"done",id:m.job.id,res})}catch(e){self.postMessage({kind:"error",id:m.job.id,error:String(e&&e.stack||e)})}};';
      return URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    }
    _spawn(make) {
      return new Promise((resolve, reject) => {
        let n = 0; const ws = []; let failed = false;
        const timer = setTimeout(() => { if (!failed) { failed = true; reject(new Error('worker start timeout')); } }, 25000);
        for (let i = 0; i < this.size; i++) {
          const w = make();
          w.onmessage = (ev) => { if (ev.data && ev.data.kind === 'ready') { n++; if (n === this.size && !failed) { clearTimeout(timer); resolve(); } } };
          w.onerror = (e) => { if (!failed) { failed = true; clearTimeout(timer); reject(new Error('worker error')); } };
          ws.push(w);
        }
        this.workers = ws;
      }).then(() => { for (const w of this.workers) for (const pt of (this.patches || [])) { try { w.postMessage({ kind: 'patch', patch: pt }); } catch (e) { /* ignore */ } } });
    }
    // apply a data patch to the page's engine and every worker, now and for workers started later
    patch(patch) { this.patches = (this.patches || []).concat([patch]); try { globalThis.EnginePatch && globalThis.EnginePatch.apply(patch); } catch (e) { /* ignore */ } for (const w of this.workers) { try { w.postMessage({ kind: 'patch', patch }); } catch (e) { /* ignore */ } } }
    _killAll() { for (const w of this.workers) { try { w.terminate(); } catch (e) { /* ignore */ } } this.workers = []; }
    pause() { this.paused = true; }
    resume() { if (!this.paused) return; this.paused = false; if (this._kick) this._kick(); }
    cancel() { this.cancelled = true; if (this._kick) this._kick(); }

    beginRun() { const c = readCal(); const g = this.meter.gps() > 0 ? this.meter.gps() : (c && c.gps) || 0; this.meter = new Meter(g); }
    lastGps() { return this.meter.gps(); }
    // jobs: [{id, A, B, n, seed, mustA?, mustB?}]. onResult(res) per finished job. Resolves with results by id.
    // Rejects with Error('cancelled') if cancel() is called.
    run(jobs, onResult) {
      // the opponent AI's learned settings (data/bot-params.json) ride along on every job; a job's own bot options win
      if (this.botOpts) { const bo = this.botOpts; jobs = jobs.map(j => Object.assign({}, j, { bot: Object.assign({}, bo, j.bot) })); }
      // runs are serialized: a second call waits for the first to finish
      const prev = this._chain || Promise.resolve();
      const mine = prev.catch(() => { }).then(() => this._run(jobs, onResult));
      this._chain = mine.catch(() => { });
      return mine;
    }
    _run(jobs, onResult) {
      this.cancelled = false;
      const token = this._runToken = (this._runToken || 0) + 1;
      return new Promise(async (resolve, reject) => {
        await this.init();
        const out = {}; let next = 0, done = 0; const total = jobs.length; let running = 0; let fatal = null;
        const finish = () => { if (this.cancelled) { reject(new Error('cancelled')); return true; } if (fatal) { reject(fatal); return true; } if (done === total) { resolve(out); return true; } return false; };
        if (!total) { resolve(out); return; }
        const pump = () => {
          if (token !== this._runToken) return; // a newer run owns the workers now
          if (finish()) return;
          if (this.paused) return;
          if (this.mode === 'main-thread') { if (!this._mainBusy) mainLoop(); return; }
          for (const w of this.workers) {
            if (w._busy || next >= total || this.paused || this.cancelled) continue;
            const job = jobs[next++]; w._busy = true; running++;
            w.onmessage = (ev) => {
              const m = ev.data; if (m.kind !== 'done' && m.kind !== 'error') return;
              w._busy = false; running--;
              if (token !== this._runToken) { if (this._kick) this._kick(); return; } // late answer of a cancelled run: free the worker, ignore the result
              if (m.kind === 'error') fatal = new Error(m.error); else { out[m.id] = m.res; done++; this.meter.add(m.res.n); if (onResult) onResult(m.res); }
              pump();
            };
            w.postMessage({ kind: 'job', job });
          }
        };
        const mainLoop = async () => {
          this._mainBusy = true;
          while (token === this._runToken && next < total && !this.paused && !this.cancelled && !fatal) {
            const job = jobs[next++];
            try { const res = globalThis.Sim.runMatch(job); out[job.id] = res; done++; this.meter.add(res.n); if (onResult) onResult(res); } catch (e) { fatal = e; }
            await new Promise(r => setTimeout(r, 0));
          }
          this._mainBusy = false; if (token !== this._runToken) { if (this._kick) this._kick(); return; } finish();
        };
        this._kick = pump;
        pump();
      });
    }
    // quick speed test on a sample matchup; stores games/second for this device
    async calibrate(A, B) {
      await this.init();
      const jobs = []; const per = this.mode === 'main-thread' ? 2 : 3;
      for (let i = 0; i < this.size * 2; i++) jobs.push({ id: 'cal' + i, A, B, n: per, seed: 9000 + i * 10 });
      const t0 = Date.now(); let games = 0;
      await this.run(jobs, (r) => { games += r.n; });
      const gps = games / ((Date.now() - t0) / 1000);
      writeCal({ size: this.size, gps, at: Date.now(), mode: this.mode });
      this.meter = new Meter(gps);
      return gps;
    }
    destroy() { this._killAll(); this.ready = null; }
  }

  globalThis.PoolKit = { Pool, Meter, etaRange, fmtDur, fmtRange };
})();
