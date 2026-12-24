/* Ball-flight physics, camera model and flight fitting.
   The maths is carried over unchanged from the original Tracer Lab (legacy/index.html);
   only the inputs that used to come from the global state object are now passed in as `J`
   so the fit can also run inside a Web Worker. */

export const MPH = 0.44704, YD = 0.9144, BALL = 0.04267;
export const CLUBS = {
  driver: { smash: 1.45, rpm: 2800, la: 13, name: 'drive' },
  wood: { smash: 1.42, rpm: 3600, la: 13, name: 'wood shot' },
  hybrid: { smash: 1.38, rpm: 4300, la: 14, name: 'hybrid shot' },
  iron: { smash: 1.33, rpm: 5500, la: 17, name: 'iron shot' }
};
export const LENS = { '0.5': 0.71, '1': 1.42, '2': 2.84, '3': 4.2 };
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- ball flight physics (calibrated to tour-average launch data) ---------- */
const PH = { R: 0.02134, K: 0.5 * 1.204 * Math.PI * 0.02134 ** 2 / 0.04593, G: 9.81, a: 1.5505, c0: 0.1, c1: 1.2363, decay: 0.04 };
export function sim(x, tmax, dt = 0.004) {
  const v0 = x[0], th = x[1], ph = x[2], tilt = x[4], rpm = x[5];
  let vx = v0 * Math.cos(th) * Math.sin(ph), vy = v0 * Math.sin(th), vz = v0 * Math.cos(th) * Math.cos(ph), px = 0, py = 0, pz = 0, t = 0;
  const w0 = rpm * 2 * Math.PI / 60, ct = Math.cos(tilt), st = Math.sin(tilt), X = [0], Y = [0], Z = [0];
  while (t < tmax) {
    const s = Math.hypot(vx, vy, vz), hx = vx / s, hy = vy / s, hz = vz / s, Sp = PH.R * w0 * Math.exp(-PH.decay * t) / s, Cl = PH.a * Sp, Cd = PH.c0 + PH.c1 * Sp;
    let sx = -hz, sz = hx; const sn = Math.hypot(sx, sz) || 1; sx /= sn; sz /= sn;
    let nx = -sz * hy, ny = sz * hx - sx * hz, nz = sx * hy; const nn = Math.hypot(nx, ny, nz) || 1; nx /= nn; ny /= nn; nz /= nn;
    const mx = ct * nx + st * sx, my = ct * ny, mz = ct * nz + st * sz, q = PH.K * s * s;
    vx += (-q * Cd * hx + q * Cl * mx) * dt; vy += (-q * Cd * hy + q * Cl * my - PH.G) * dt; vz += (-q * Cd * hz + q * Cl * mz) * dt;
    px += vx * dt; py += vy * dt; pz += vz * dt; t += dt; X.push(px); Y.push(py); Z.push(pz);
    if (py < 0 && t > 0.2) break;
  }
  return { X, Y, Z, dt };
}
export function at(tr, tt) { const j = clamp(tt / tr.dt, 0, tr.X.length - 1.001), i = Math.floor(j), f = j - i; return [tr.X[i] + (tr.X[i + 1] - tr.X[i]) * f, tr.Y[i] + (tr.Y[i + 1] - tr.Y[i]) * f, tr.Z[i] + (tr.Z[i + 1] - tr.Z[i]) * f]; }
export function cam(W, H, f, vh) { const p = Math.atan((vh - H / 2) / f); return { f, cx: W / 2, cy: H / 2, fy: Math.sin(p), fz: Math.cos(p), dy: -Math.cos(p), dz: Math.sin(p) }; }
export function proj(C, x, y, z) { const zc = y * C.fy + z * C.fz; return [C.cx + C.f * x / zc, C.cy + C.f * (y * C.dy + z * C.dz) / zc]; }
export function teeWorld(C, tx, ty, d) { const u = (tx - C.cx) / C.f, v = (ty - C.cy) / C.f, w = [u, v * C.dy + C.fy, v * C.dz + C.fz], n = Math.hypot(...w), k = C.f * BALL / d / n; return w.map(a => a * k); }
export function stats(x) {
  const tr = sim(x, 14), n = tr.X.length - 1, y0 = tr.Y[n - 1], y1 = tr.Y[n], f = y0 / (y0 - y1 || 1);
  const lx = tr.X[n - 1] + (tr.X[n] - tr.X[n - 1]) * f, lz = tr.Z[n - 1] + (tr.Z[n] - tr.Z[n - 1]) * f, hang = (n - 1 + f) * tr.dt;
  const carry = Math.hypot(lx, lz), az = Math.atan2(lx, lz), curve = carry * Math.sin(az - x[2]);
  const dvx = tr.X[n] - tr.X[n - 1], dvy = tr.Y[n] - tr.Y[n - 1], dvz = tr.Z[n] - tr.Z[n - 1], land = Math.atan2(-dvy, Math.hypot(dvx, dvz)) * 180 / Math.PI;
  let apex = 0, tap = 0; for (let i = 0; i <= n; i++) if (tr.Y[i] > apex) { apex = tr.Y[i]; tap = i * tr.dt; }
  return { tr, carry: carry / YD, apex: apex / YD, tApex: tap, hang, curve: curve / YD, land, landAz: az * 180 / Math.PI };
}

/* ---------- least squares (Levenberg-Marquardt, bounded) ---------- */
export function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;[M[c], M[p]] = [M[p], M[c]]; const d = M[c][c] || 1e-12; for (let r = 0; r < n; r++) { if (r === c) continue; const k = M[r][c] / d; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; } } return M.map((r, i) => r[n] / (r[i] || 1e-12)); }
export function lm(fn, x0, lo, hi, sc, iters = 70) {
  let x = x0.map((v, i) => clamp(v, lo[i], hi[i])), r = fn(x), cost = r.reduce((a, v) => a + v * v, 0), lam = 1e-3; const n = x.length;
  for (let it = 0; it < iters; it++) {
    const J = []; for (let j = 0; j < n; j++) { const xp = x.slice(); let h = 1e-3 * sc[j]; xp[j] = x[j] + h; if (xp[j] > hi[j]) { h = -h; xp[j] = x[j] + h; } const rp = fn(xp); J.push(rp.map((v, k) => (v - r[k]) / (h / sc[j]))); }
    const A = [...Array(n)].map((_, i) => [...Array(n)].map((_, j) => J[i].reduce((a, v, k) => a + v * J[j][k], 0))), g = J.map(c => c.reduce((a, v, k) => a + v * r[k], 0));
    let ok = false;
    for (let tr = 0; tr < 10; tr++) {
      const Ad = A.map((row, i) => row.map((v, j) => i === j ? v * (1 + lam) + 1e-9 : v)), d = solve(Ad, g.map(v => -v));
      const xn = x.map((v, j) => clamp(v + d[j] * sc[j], lo[j], hi[j])), rn = fn(xn), cn = rn.reduce((a, v) => a + v * v, 0);
      if (cn < cost) { const rel = (cost - cn) / cost; x = xn; r = rn; cost = cn; lam = Math.max(lam / 3, 1e-7); ok = true; if (rel < 1e-7) it = iters; break; }
      lam *= 4;
    }
    if (!ok) break;
  }
  return { x, cost, r };
}
/* J = {W,H,fps,tee,pts,club,impact} — the same fields the original read from its state object.
   A point further from the path than SAY sigma gradually loses its say (Cauchy loss), so a few bad points
   can't bend the whole path. `best.r` holds the plain, unweighted distances. */
const SAY = 2;
export function fitShot(J, f, d, vh) {
  const C = cam(J.W, J.H, f, vh), P0 = teeWorld(C, J.tee.x, J.tee.y, d), pts = J.pts, club = CLUBS[J.club];
  const tmax = Math.max(...pts.map(p => p.i)) / J.fps;
  const sig = pts.map((p, k) => { const q = pts[k + 1] || pts[k - 1]; const v = q ? Math.hypot(q.x - p.x, q.y - p.y) / Math.abs(q.i - p.i) : 0; return 0.7 + 0.035 * v; });
  const dist = x => { const tr = sim(x, tmax - x[3] + 0.05), out = []; pts.forEach((p, k) => { const w = at(tr, p.i / J.fps - x[3]), uv = proj(C, w[0] + P0[0], w[1] + P0[1], w[2] + P0[2]); out.push((uv[0] - p.x) / sig[k], (uv[1] - p.y) / sig[k]); }); out.push((x[5] - club.rpm) / 1800); return out; };
  const fn = x => { const r = dist(x); for (let k = 0; k < pts.length; k++) { const n = Math.hypot(r[2 * k], r[2 * k + 1]); if (n > 1e-6) { const w = SAY * Math.sqrt(Math.log1p((n / SAY) ** 2)) / n; r[2 * k] *= w; r[2 * k + 1] *= w; } } return r; };
  const i0 = J.impact, lo = [22, 0, -0.6, (i0 - 1.1) / J.fps, -0.95, 1200], hi = [95, 0.75, 0.6, (i0 + 0.1) / J.fps, 0.95, J.club === 'iron' ? 9500 : 6500], sc = [10, 0.1, 0.1, 0.01, 0.1, 500];
  let best = null;
  for (const v of [48, 66]) for (const tl of [-0.3, 0, 0.3]) { const s = lm(fn, [v, club.la * Math.PI / 180, 0.03, (i0 - 0.5) / J.fps, tl, club.rpm], lo, hi, sc); if (!best || s.cost < best.cost) best = s; }
  best.r = dist(best.x);
  return { best, C, P0, f, d, vh, sig };
}
/* the original runFit(), returning its result instead of writing it to global state.
   Points far off the path are left out of the returned `pts`, at most a quarter of them: a track that
   is wrong all over must keep a high `rms`, which is how the app knows to call it a rough estimate. */
export function runFitPure(J0) {
  /* not the frame of the hit itself: the ball is still leaving the tee while it is exposed, so where it seems
     to be can be 40-90 px off. On ten random clips this or the Cauchy loss alone did worse than neither, and
     the two together did better. */
  const after = J0.pts.filter(p => p.i > J0.impact), J = { ...J0, pts: (after.length >= 6 ? after : J0.pts).map(p => ({ ...p })) };
  const f = LENS[J.lens] * Math.min(J.W, J.H), F = fitShot(J, f, J.tee.d, J.vh);
  const off = J.pts.map((p, k) => Math.hypot(F.best.r[2 * k], F.best.r[2 * k + 1])), most = Math.min(J.pts.length - 6, Math.max(3, Math.floor(J.pts.length / 4)));
  const out = new Set(off.map((n, k) => [n, k]).filter(([n]) => n >= 2.5).sort((p, q) => q[0] - p[0]).slice(0, Math.max(0, most)).map(([, k]) => k)), pts = J.pts.filter((_, k) => !out.has(k));
  const x = F.best.x;
  const alt = [[0.95, 0.5], [1.05, -0.5]].map(([kf, kd]) => { const G = fitShot(J, f * kf, clamp(J.tee.d + kd, 3, 80), J.vh); return stats(G.best.x).carry; });
  const altV = [[0.95, 0.5], [1.05, -0.5]].map(([kf, kd]) => x[0] * kf * J.tee.d / clamp(J.tee.d + kd, 3, 80) / MPH);
  const st = stats(x), UV = st.tr.X.map((_, j) => proj(F.C, st.tr.X[j] + F.P0[0], st.tr.Y[j] + F.P0[1], st.tr.Z[j] + F.P0[2]));
  const rms = Math.sqrt(off.reduce((a, n, k) => out.has(k) ? a : a + (n * F.sig[k]) ** 2, 0) / (2 * pts.length));
  return { x, C: F.C, P0: F.P0, st, UV, rms, lastT: pts[pts.length - 1].i / J.fps - x[3], alt, altV, pts };
}
/* the original makeRes(), parametrised by club and hand */
export function makeRes(fit, clubKey, hand) {
  const { x, st, alt, altV } = fit, club = CLUBS[clubKey];
  const bs = x[0] / MPH, sgn = hand === 'R' ? 1 : -1, rel = st.curve * sgn, carry = Math.round(st.carry);
  let shape = 'Straight'; const k = Math.abs(rel) / Math.max(1, st.carry); if (k >= 0.03) shape = rel > 0 ? (k >= 0.1 ? 'Slice' : 'Fade') : (k >= 0.1 ? 'Hook' : 'Draw');
  const roll = st.land > 50 ? 0.03 : st.land > 45 ? 0.05 : st.land > 40 ? 0.07 : st.land > 35 ? 0.09 : 0.12;
  return {
    st, bs: Math.round(bs), cs: Math.round(bs / club.smash), la: Math.round(x[1] * 180 / Math.PI), rpm: Math.round(x[5] / 50) * 50, carry, apex: Math.round(st.apex), shape, rel, start: x[2] * 180 / Math.PI * sgn,
    total: Math.round(st.carry * (1 + (clubKey === 'iron' ? roll / 2 : roll))), cRange: [Math.round(Math.min(...alt)), Math.round(Math.max(...alt))], vRange: [Math.round(Math.min(...altV)), Math.round(Math.max(...altV))]
  };
}
/* the original "distance left on the table" comparison (driver and wood only) */
export function potential(fit, res, clubKey) {
  if (clubKey !== 'driver' && clubKey !== 'wood') return null;
  const v = fit.x[0], opt = stats([v, (res.bs < 140 ? 14.5 : 13.5) * Math.PI / 180, 0, 0, 0, res.bs < 140 ? 2600 : 2400]).carry, gain = Math.round(opt - res.st.carry);
  return gain >= 6 ? { opt, gain } : null;
}
