/* Runs the flight fit off the main thread so the interface stays fluid. */
import { runFitPure } from './physics.js';
self.onmessage = e => {
  try { self.postMessage({ ok: true, fit: runFitPure(e.data) }); }
  catch (err) { self.postMessage({ ok: false, error: String(err && err.message || err) }); }
};
