// Simulation worker. Receives {kind:'job', job} and answers {kind:'done', id, res} or {kind:'error', id, error}.
// Load bot.js and sim.js with the same ?v= tag this worker was started with, so a site update is picked up at once.
const q = (self.location && /^\?v=[\w.-]+$/.test(self.location.search)) ? self.location.search : '';
importScripts('engine.js', 'enginepatch.js', 'bot.js' + q, 'sim.js' + q);
self.postMessage({ kind: 'ready' });
self.onmessage = (ev) => {
  const m = ev.data;
  if (m.kind === 'patch') { try { self.EnginePatch.apply(m.patch); } catch (e) { /* ignore */ } return; }
  if (m.kind !== 'job') return;
  try {
    const t0 = Date.now();
    const res = self.Sim.runMatch(m.job);
    res.ms = Date.now() - t0;
    self.postMessage({ kind: 'done', id: m.job.id, res });
  } catch (e) {
    self.postMessage({ kind: 'error', id: m.job.id, error: String(e && e.stack || e) });
  }
};
