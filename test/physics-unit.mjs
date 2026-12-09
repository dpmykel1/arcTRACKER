/* Fast check of the flight physics and fit, no browser needed: for every fixture, fitting the
   true ball positions must give back the true shot. Also checks the fit tolerates pixel noise
   and dropped frames the way real tracking produces them.
   usage: node test/physics-unit.mjs */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runFitPure, makeRes, BALL } from '../js/physics.js';

const FIX = new URL('./fixtures/', import.meta.url).pathname;
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
let fail = 0;
const files = readdirSync(FIX).filter(f => f.endsWith('.json')).sort();
if (!files.length) { console.log('no fixtures: run npm run fixtures first'); process.exit(1); }
for (const f of files) {
  const gt = JSON.parse(readFileSync(join(FIX, f), 'utf8'));
  if (gt.camH && gt.camH !== 1) continue;
  const air = gt.frames.filter(p => p.air && p.i < gt.impact + gt.fps * 3 && p.x > 0 && p.y > 0 && p.x < gt.W && p.y < gt.H);
  const J = pts => ({ W: gt.W, H: gt.H, fps: gt.fps, tee: { ...gt.tee, frame: 0 }, pts, club: 'driver', lens: '1', impact: gt.impact, vh: gt.tee.y - gt.tee.d / BALL });
  const cases = {
    exact: air.map(p => ({ i: p.i, x: p.x, y: p.y })),
    /* 0.7 px noise, every third frame missing, tracking stops after 1.5 s */
    noisy: air.filter(p => p.i % 3 && p.i < gt.impact + gt.fps * 1.5).map(p => ({ i: p.i, x: p.x + (rnd() - 0.5) * 1.4, y: p.y + (rnd() - 0.5) * 1.4 }))
  };
  for (const [name, pts] of Object.entries(cases)) {
    const t0 = Date.now(), r = makeRes(runFitPure(J(pts)), 'driver', 'R'), T = gt.stats;
    const ec = Math.abs(r.carry - T.carry) / T.carry, ev = Math.abs(r.bs - T.bs) / T.bs, tol = name === 'exact' ? 0.01 : 0.05;
    const ok = ec <= tol && ev <= tol && Math.abs(r.la - T.la) <= (name === 'exact' ? 0.6 : 1.5);
    if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${f.replace('.json', '').padEnd(10)} ${name.padEnd(5)} carry ${r.carry} (${T.carry.toFixed(0)})  speed ${r.bs} (${T.bs.toFixed(0)})  launch ${r.la}° (${T.la.toFixed(1)})  ${pts.length} pts  ${Date.now() - t0} ms`);
  }
}
process.exitCode = fail ? 1 : 0;
