/* Canvas rendering: video frames, setup overlays, the broadcast tracer, markers,
   the export lower-third, and the illustrated sample range. */
import { clamp, cam, proj, stats, YD } from './physics.js';

export const TRACERS = {
  red: { line: '#ff3b30', glow: 'rgba(255,59,48,', core: '#fff1ef' },
  gold: { line: '#ffcc00', glow: 'rgba(255,190,0,', core: '#fffbe6' },
  white: { line: '#ffffff', glow: 'rgba(170,210,255,', core: '#ffffff' },
  blue: { line: '#0a84ff', glow: 'rgba(10,132,255,', core: '#e8f3ff' }
};
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, "Segoe UI", Roboto, sans-serif';
const ease = x => { x = clamp(x, 0, 1); return 1 - (1 - x) ** 3; };
export const easeOut = ease;

export function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
export function drawFrame(ctx, src) { ctx.drawImage(src, 0, 0, ctx.canvas.width, ctx.canvas.height); }

/* ---------- setup overlays ---------- */
const ACC = '#30d158';
export function drawSetup(ctx, e, S, step, u, theme) {
  const cv = ctx.canvas, k = cv.width / S.W;
  if (step === 'tee' && S.tee) {
    const T = S.tee, r = Math.max(T.d / 2 * k, 3);
    ctx.save();
    ctx.strokeStyle = ACC; ctx.lineWidth = 2 * u; ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 6 * u;
    ctx.beginPath(); ctx.arc(T.x * k, T.y * k, r, 0, 7); ctx.stroke();
    ctx.shadowBlur = 0;
    /* corner brackets around the ball, like a camera focus square */
    const b = Math.max(r * 2.6, 22 * u), l = b * 0.32; ctx.lineWidth = 2 * u; ctx.strokeStyle = 'rgba(255,255,255,.9)';
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => { const cx = T.x * k + sx * b / 2, cy = T.y * k + sy * b / 2; ctx.beginPath(); ctx.moveTo(cx, cy - sy * l); ctx.lineTo(cx, cy); ctx.lineTo(cx - sx * l, cy); ctx.stroke(); });
    /* loupe */
    const L = 132 * u, src = Math.max(30, T.d * 5), lx = cv.width - L - 14 * u, ly = 14 * u;
    ctx.save(); rr(ctx, lx, ly, L, L, 18 * u); ctx.clip(); ctx.imageSmoothingEnabled = false; ctx.drawImage(e.c, T.x - src / 2, T.y - src / 2, src, src, lx, ly, L, L); ctx.restore();
    rr(ctx, lx, ly, L, L, 18 * u); ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.5 * u; ctx.stroke();
    ctx.strokeStyle = ACC; ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.arc(lx + L / 2, ly + L / 2, T.d / src * L / 2, 0, 7); ctx.stroke();
    /* horizon */
    const hy = S.vh * k; ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.5 * u; ctx.setLineDash([8 * u, 7 * u]);
    ctx.beginPath(); ctx.moveTo(0, hy); ctx.lineTo(cv.width, hy); ctx.stroke(); ctx.setLineDash([]);
    const hx = cv.width - 30 * u; ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 8 * u;
    rr(ctx, hx - 22 * u, hy - 13 * u, 44 * u, 26 * u, 13 * u); ctx.fill(); ctx.shadowBlur = 0;
    ctx.strokeStyle = '#1c1c1e'; ctx.lineWidth = 1.6 * u; for (const dy of [-4, 0, 4]) { ctx.beginPath(); ctx.moveTo(hx - 7 * u, hy + dy * u); ctx.lineTo(hx + 7 * u, hy + dy * u); ctx.stroke(); }
    ctx.font = `600 ${12 * u}px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 4 * u; ctx.fillText('Horizon', 14 * u, hy - 9 * u);
    ctx.restore();
  }
  if ((step === 'flight' || step === 'track') && S.tee) {
    ctx.save();
    ctx.strokeStyle = ACC; ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.arc(S.tee.x * k, S.tee.y * k, Math.max(S.tee.d / 2 * k, 3), 0, 7); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.shadowColor = ACC; ctx.shadowBlur = 8 * u;
    for (const p of S.pts) { if (p.i > S.frame) continue; ctx.beginPath(); ctx.arc(p.x * k, p.y * k, (p.i === S.frame ? 4.5 : 2.6) * u, 0, 7); ctx.fill(); }
    const cur = S.pts.find(p => p.i === S.frame); if (cur) { ctx.shadowBlur = 0; ctx.strokeStyle = ACC; ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.arc(cur.x * k, cur.y * k, Math.max(S.tee.d * k, 10 * u), 0, 7); ctx.stroke(); }
    ctx.restore();
  }
}

/* ---------- tracer ---------- */
/* fit: {UV, st, C, P0, lastT}; returns hotspot positions in canvas px */
export function tracerGeometry(fit, k) {
  const UV = fit.UV, tr = fit.st.tr, C = fit.C, P0 = fit.P0, n = UV.length;
  const z = i => (tr.Y[i] + P0[1]) * C.fy + (tr.Z[i] + P0[2]) * C.fz, z0 = z(0);
  const iA = clamp(Math.round(fit.st.tApex / tr.dt), 0, n - 1);
  const iC = clamp(Math.round(iA + (n - 1 - iA) * 0.5), 0, n - 1);
  return { z, z0, iA, iC, launch: [UV[0][0] * k, UV[0][1] * k], apex: [UV[iA][0] * k, UV[iA][1] * k], curve: [UV[iC][0] * k, UV[iC][1] * k], landing: [UV[n - 1][0] * k, UV[n - 1][1] * k] };
}
function pill(ctx, x, y, text, sub, s, align = 'center') {
  ctx.save();
  ctx.font = `700 ${22 * s}px ${FONT}`; const tw = ctx.measureText(text).width;
  ctx.font = `500 ${15 * s}px ${FONT}`; const sw = sub ? ctx.measureText(sub).width + 8 * s : 0;
  const w = tw + sw + 28 * s, h = 38 * s; let x0 = align === 'center' ? x - w / 2 : x; x0 = clamp(x0, 8 * s, ctx.canvas.width - w - 8 * s); const y0 = clamp(y - h, 8 * s, ctx.canvas.height - h - 8 * s);
  ctx.fillStyle = 'rgba(18,18,20,.72)'; ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 12 * s; rr(ctx, x0, y0, w, h, h / 2); ctx.fill(); ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255,255,255,.14)'; ctx.lineWidth = 1 * s; ctx.stroke();
  ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff'; ctx.font = `700 ${22 * s}px ${FONT}`; ctx.fillText(text, x0 + 14 * s, y0 + h / 2 + 1 * s);
  if (sub) { ctx.fillStyle = 'rgba(235,235,245,.72)'; ctx.font = `500 ${15 * s}px ${FONT}`; ctx.fillText(sub, x0 + 14 * s + tw + 8 * s, y0 + h / 2 + 1.5 * s); }
  ctx.restore();
  return [x0, y0, w, h];
}
/* opts: {k, tau, color, labels:{apex,carry,unit}, focus} */
export function drawTracer(ctx, fit, opts) {
  const { k, tau } = opts, st = fit.st, UV = fit.UV, n = UV.length, cv = ctx.canvas, s = Math.min(cv.width, cv.height) / 1080, col = TRACERS[opts.color] || TRACERS.red;
  if (tau <= 0 || n < 2) return;
  const tt = Math.min(tau, st.hang), j = clamp(Math.floor(tt / st.tr.dt), 1, n - 1), G = opts.geo || tracerGeometry(fit, k), landed = tau >= st.hang;
  const step = Math.max(1, Math.floor(n / 420));
  const idx = []; for (let i = 0; i < j; i += step) idx.push(i); idx.push(j);
  const W = i => s * (2.4 + 7.2 * Math.pow(clamp(G.z0 / G.z(i), 0.05, 1), 0.55));
  ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  /* soft glow under the whole path */
  ctx.beginPath(); idx.forEach((i, m) => m ? ctx.lineTo(UV[i][0] * k, UV[i][1] * k) : ctx.moveTo(UV[i][0] * k, UV[i][1] * k));
  ctx.shadowColor = col.glow + '0.9)'; ctx.shadowBlur = 24 * s; ctx.strokeStyle = col.glow + '0.35)'; ctx.lineWidth = 12 * s; ctx.stroke(); ctx.shadowBlur = 0;
  /* tapered colour body, then a bright core */
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass ? col.core : col.line;
    for (let m = 1; m < idx.length; m++) { const a = idx[m - 1], b = idx[m]; ctx.lineWidth = W(b) * (pass ? 0.34 : 1); ctx.beginPath(); ctx.moveTo(UV[a][0] * k, UV[a][1] * k); ctx.lineTo(UV[b][0] * k, UV[b][1] * k); ctx.stroke(); }
  }
  /* launch marker */
  const [lx, ly] = G.launch; if (!opts.clean) { ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.beginPath(); ctx.arc(lx, ly, 4.5 * s, 0, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 1.5 * s; ctx.beginPath(); ctx.arc(lx, ly, 11 * s, 0, 7); ctx.stroke(); }
  /* comet head while in flight */
  if (!landed) {
    const [hx, hy] = [UV[j][0] * k, UV[j][1] * k], g = ctx.createRadialGradient(hx, hy, 0, hx, hy, 26 * s);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.18, col.glow + '0.95)'); g.addColorStop(1, col.glow + '0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(hx, hy, 26 * s, 0, 7); ctx.fill();
  }
  /* apex marker */
  if (opts.labels && tt >= st.tApex) {
    const a = ease((tt - st.tApex) / 0.35), [ax, ay] = G.apex;
    ctx.globalAlpha = a; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ax, ay, 4 * s, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.2 * s; ctx.beginPath(); ctx.moveTo(ax, ay - 8 * s); ctx.lineTo(ax, ay - 26 * s); ctx.stroke();
    pill(ctx, ax, ay - 30 * s, opts.labels.apex, 'peak', s); ctx.globalAlpha = 1;
  }
  /* landing marker: a ring on the ground, pulsing once */
  if (landed && opts.labels) {
    const a = clamp((tau - st.hang) / 0.6, 0, 1), C = fit.C, P0 = fit.P0, m = n - 1, gx = st.tr.X[m] + P0[0], gz = st.tr.Z[m] + P0[2], gy = P0[1];
    for (const [rad, al] of [[2.2, 0.95], [2.2 + 3.5 * ease(a), 0.55 * (1 - a)]]) {
      if (al <= 0.01) continue;
      ctx.beginPath(); for (let q = 0; q <= 40; q++) { const th = q / 40 * Math.PI * 2, p = proj(C, gx + Math.cos(th) * rad, gy, gz + Math.sin(th) * rad); q ? ctx.lineTo(p[0] * k, p[1] * k) : ctx.moveTo(p[0] * k, p[1] * k); }
      ctx.closePath(); ctx.strokeStyle = `rgba(255,255,255,${al})`; ctx.lineWidth = 2 * s; ctx.stroke();
    }
    const [dx, dy] = G.landing; ctx.fillStyle = col.line; ctx.beginPath(); ctx.arc(dx, dy, 5 * s, 0, 7); ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * s; ctx.stroke();
    ctx.globalAlpha = ease(a * 1.6); pill(ctx, dx, dy - 16 * s, opts.labels.carry, 'carry', s); ctx.globalAlpha = 1;
  }
  if (opts.focus) { const p = G[opts.focus]; if (p) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5 * s; ctx.beginPath(); ctx.arc(p[0], p[1], 20 * s, 0, 7); ctx.stroke(); } }
  ctx.restore();
}

/* live values while the replay plays (the original stat card logic) */
export function liveVals(R, tau) {
  if (!R || tau <= 0) return { bs: null, carry: null, apex: null, hang: null, la: null, landed: false };
  const landed = tau >= R.st.hang, tt = Math.min(tau, R.st.hang), tr = R.st.tr, j = Math.min(tr.X.length - 1, Math.floor(tt / tr.dt));
  let ap = 0; for (let i = 0; i <= j; i++) ap = Math.max(ap, tr.Y[i]);
  const carry = landed ? R.carry : Math.round(Math.hypot(tr.X[j], tr.Z[j]) / YD * R.carry / Math.max(1, R.st.carry));
  return { bs: Math.round(R.bs * ease(tau / 0.35)), la: Math.round(R.la * ease(tau / 0.35)), carry, apex: landed || tt >= R.st.tApex ? R.apex : Math.round(ap / YD), hang: landed ? R.st.hang : tt, landed };
}
/* lower-third burned into exported videos */
export function drawLowerThird(ctx, R, tau, U, club) {
  const cv = ctx.canvas, s = Math.min(cv.width, cv.height) / 1080, v = liveVals(R, tau), m = 28 * s, h = 112 * s, w = Math.min(cv.width - 2 * m, 860 * s), x0 = m, y0 = cv.height - h - m;
  ctx.save(); ctx.fillStyle = 'rgba(16,16,18,.78)'; rr(ctx, x0, y0, w, h, 24 * s); ctx.fill();
  const cells = [['Carry', v.carry == null ? '–' : U.n(v.carry), U.short], ['Ball speed', v.bs == null ? '–' : v.bs, 'mph'], ['Launch', v.la == null ? '–' : v.la + '°', ''], ['Apex', v.apex == null ? '–' : U.n(v.apex), U.short]];
  const cw = (w - 40 * s) / 4; ctx.textBaseline = 'alphabetic';
  cells.forEach(([lab, val, unit], i) => {
    const x = x0 + 24 * s + i * cw;
    ctx.fillStyle = 'rgba(235,235,245,.62)'; ctx.font = `600 ${17 * s}px ${FONT}`; ctx.fillText(lab, x, y0 + 38 * s);
    ctx.fillStyle = i === 0 ? '#30d158' : '#fff'; ctx.font = `700 ${44 * s}px ${FONT}`; ctx.fillText(String(val), x, y0 + 86 * s);
    if (unit && val !== '–') { const tw = ctx.measureText(String(val)).width; ctx.fillStyle = 'rgba(235,235,245,.62)'; ctx.font = `600 ${17 * s}px ${FONT}`; ctx.fillText(unit, x + tw + 5 * s, y0 + 86 * s); }
  });
  ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.font = `700 ${18 * s}px ${FONT}`; const brand = 'Tracer Lab'; const bw = ctx.measureText(brand).width;
  ctx.fillText(brand, cv.width - m - bw, cv.height - m - 6 * s);
  if (club) { ctx.fillStyle = 'rgba(235,235,245,.62)'; ctx.font = `500 ${15 * s}px ${FONT}`; const cw2 = ctx.measureText(club).width; ctx.fillText(club, cv.width - m - cw2, cv.height - m - 30 * s); }
  ctx.restore();
}

/* ---------- illustrated sample range (from the original sample scene) ---------- */
export const DEMO = { W: 1080, H: 1350, f: 1250, vh: 800 };
DEMO.C = cam(DEMO.W, DEMO.H, DEMO.f, DEMO.vh); DEMO.P0 = [0.05, -1.15, 5.2];
DEMO.x = [67, 14.5 * Math.PI / 180, 0.05, 0, 0.16, 2750]; DEMO.st = stats(DEMO.x);
DEMO.UV = DEMO.st.tr.X.map((_, i) => proj(DEMO.C, DEMO.st.tr.X[i] + DEMO.P0[0], DEMO.st.tr.Y[i] + DEMO.P0[1], DEMO.st.tr.Z[i] + DEMO.P0[2]));
DEMO.fit = { UV: DEMO.UV, st: DEMO.st, C: DEMO.C, P0: DEMO.P0, lastT: 0 };
DEMO.R = { st: DEMO.st, bs: 150, cs: 103, la: 15, rpm: 2750, carry: Math.round(DEMO.st.carry), apex: Math.round(DEMO.st.apex), shape: 'Fade', total: Math.round(DEMO.st.carry * 1.09) };
let sceneImg = null;
export function demoScene() {
  if (sceneImg) return sceneImg;
  const c = document.createElement('canvas'); c.width = DEMO.W; c.height = DEMO.H; const g = c.getContext('2d'), C = DEMO.C, hy = proj(C, 0, 0, 1e6)[1];
  let gr = g.createLinearGradient(0, 0, 0, hy); gr.addColorStop(0, '#0e1a33'); gr.addColorStop(.55, '#3d5a85'); gr.addColorStop(.9, '#d9a77c'); gr.addColorStop(1, '#f1c495'); g.fillStyle = gr; g.fillRect(0, 0, c.width, hy + 2);
  const sun = g.createRadialGradient(780, hy - 20, 10, 780, hy - 20, 300); sun.addColorStop(0, '#fff1d0'); sun.addColorStop(.22, '#ffd59a66'); sun.addColorStop(1, '#ffd59a00'); g.fillStyle = sun; g.fillRect(0, 0, c.width, hy);
  let s = 7; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;
  [['#4a5868', 26, 0.6], ['#2b3c33', 38, 0.85], ['#17261d', 30, 1]].forEach(([col, amp, kk], l) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, hy + 4); for (let x = 0; x <= c.width; x += 18) g.lineTo(x, hy - amp * kk * (0.35 + rnd() * 0.65) - l * 6); g.lineTo(c.width, hy + 4); g.fill(); });
  g.fillStyle = '#123a22'; g.fillRect(0, hy, c.width, c.height - hy);
  for (let z = 6, kk = 0; z < 420; z += z * 0.22, kk++) { const z2 = z * 1.22, a = proj(C, -80, -1.2, z), b = proj(C, 80, -1.2, z), d = proj(C, 80, -1.2, z2), e = proj(C, -80, -1.2, z2); g.fillStyle = kk % 2 ? '#174a2b' : '#1b5432'; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.lineTo(...d); g.lineTo(...e); g.fill(); }
  const fog = g.createLinearGradient(0, hy, 0, hy + 140); fog.addColorStop(0, '#d9b48c66'); fog.addColorStop(1, '#d9b48c00'); g.fillStyle = fog; g.fillRect(0, hy, c.width, 140);
  [[100, -14], [150, 9], [200, -6], [250, 13]].forEach(([yd, xo]) => { const z = yd * YD, b = proj(C, xo, -1.2, z), t = proj(C, xo, 1.0, z), h = b[1] - t[1]; g.strokeStyle = '#f4f4ef'; g.lineWidth = Math.max(1.5, h / 18); g.beginPath(); g.moveTo(...b); g.lineTo(...t); g.stroke(); g.fillStyle = '#ffd60a'; g.beginPath(); g.moveTo(t[0], t[1]); g.lineTo(t[0] + h * 0.45, t[1] + h * 0.14); g.lineTo(t[0], t[1] + h * 0.28); g.fill(); g.fillStyle = 'rgba(244,244,239,.85)'; g.font = `600 ${Math.max(11, h * 0.3)}px ${FONT}`; g.textAlign = 'center'; g.fillText(yd, b[0], b[1] + Math.max(12, h * 0.34)); });
  const m1 = proj(C, -0.9, -1.2, 4.2), m2 = proj(C, 0.9, -1.2, 4.2), m3 = proj(C, 0.9, -1.2, 6.6), m4 = proj(C, -0.9, -1.2, 6.6); g.fillStyle = '#0f2e1c'; g.beginPath(); g.moveTo(...m1); g.lineTo(...m2); g.lineTo(...m3); g.lineTo(...m4); g.fill();
  sceneImg = c; return c;
}
export function drawDemo(ctx, tau, color, U) {
  const cv = ctx.canvas; ctx.drawImage(demoScene(), 0, 0, cv.width, cv.height); const k = cv.width / DEMO.W, tee = proj(DEMO.C, ...DEMO.P0);
  ctx.fillStyle = '#e9e3cf'; ctx.fillRect((tee[0] - 2) * k, (tee[1] + 4) * k, 4 * k, 18 * k);
  if (tau <= 0) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(tee[0] * k, tee[1] * k, 9 * k, 0, 7); ctx.fill(); }
  drawTracer(ctx, DEMO.fit, { k, tau, color, labels: { apex: U.n(DEMO.R.apex) + ' ' + U.short, carry: U.n(DEMO.R.carry) + ' ' + U.short } });
}

/* small still image of a shot with its full tracer, for history cards */
export function posterOf(srcCanvas, fit, color, maxW = 480) {
  const k0 = Math.min(1, maxW / srcCanvas.width), c = document.createElement('canvas'); c.width = Math.round(srcCanvas.width * k0); c.height = Math.round(srcCanvas.height * k0);
  const g = c.getContext('2d'); g.drawImage(srcCanvas, 0, 0, c.width, c.height);
  const kk = c.width / (fit.W || srcCanvas.width);
  drawTracer(g, fit, { k: kk, tau: fit.st.hang + 2, color });
  return c;
}

/* ---------- "Drive estimate" stat card: drawn on the video, live while the ball flies ---------- */
const ramp = (tau, full, from) => Math.round(from * full + (1 - from) * full * ease(tau / 0.35));
export function cardVals(R, tau) {
  const v = liveVals(R, tau), pre = tau <= 0, f = (tau / Math.max(0.1, R.st.hang));
  return {
    state: pre ? 'ready' : v.landed ? 'landed' : 'flight',
    bs: pre ? null : ramp(tau, R.bs, 0.65), carry: v.carry, la: pre ? null : ramp(tau, R.la, 0.65), apex: v.apex,
    rpm: pre ? null : Math.round(ramp(tau, R.rpm, 0.5) / 10) * 10, hang: v.hang, shape: !pre && (v.landed || f > 0.45) ? R.shape : null,
    cs: pre ? null : ramp(tau, R.cs, 0.65)
  };
}
export function drawStatCard(ctx, R, tau, note) {
  const cv = ctx.canvas, u = Math.min(cv.width, cv.height * 0.78) / 540, m = 20 * u, w = Math.min(cv.width - 2 * m, 500 * u), h = 178 * u, x0 = (cv.width - w) / 2, y0 = m;
  const v = cardVals(R, tau), q = w / (500 * u), dash = '–';
  ctx.save(); ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = 18 * u; ctx.fillStyle = 'rgba(21,29,43,.92)'; rr(ctx, x0, y0, w, h, 14 * u); ctx.fill(); ctx.shadowBlur = 0;
  /* title + state pill */
  ctx.fillStyle = '#ff5a4f'; ctx.font = `600 ${14 * u}px ${FONT}`; ctx.fillText('DRIVE ESTIMATE', x0 + 18 * u, y0 + 27 * u);
  const P = { ready: ['READY', '#8e8e93', 'rgba(142,142,147,.16)'], flight: ['IN FLIGHT', '#ff453a', 'rgba(255,69,58,.18)'], landed: ['LANDED', '#30d158', 'rgba(48,209,88,.16)'] }[v.state];
  ctx.font = `700 ${11 * u}px ${FONT}`; const pw = ctx.measureText(P[0]).width + 30 * u, ph = 18 * u, px = x0 + w - 18 * u - pw, py = y0 + 12 * u;
  ctx.fillStyle = P[2]; rr(ctx, px, py, pw, ph, ph / 2); ctx.fill(); ctx.strokeStyle = P[1]; ctx.lineWidth = 1.2 * u; ctx.stroke();
  ctx.fillStyle = P[1]; ctx.beginPath(); ctx.arc(px + 11 * u, py + ph / 2, 3.2 * u, 0, 7); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.fillText(P[0], px + 19 * u, py + ph / 2 + 4 * u);
  const fmt = n => n == null ? dash : n.toLocaleString('en-US');
  const cells = [
    ['BALL SPEED', fmt(v.bs), 'mph'], ['CARRY', fmt(v.carry), 'yds', v.state === 'landed'], ['LAUNCH', v.la == null ? dash : v.la + '°', ''], ['APEX', fmt(v.apex), 'yds'],
    ['SPIN', fmt(v.rpm), 'rpm'], ['HANG TIME', v.hang == null ? dash : v.hang.toFixed(1), 'sec'], ['SHAPE', v.shape || dash, ''], ['CLUB SPEED', fmt(v.cs), 'mph']];
  const cw = (w - 36 * u) / 4;
  cells.forEach(([lab, val, unit, hot], i) => {
    const x = x0 + 18 * u + (i % 4) * cw, y = y0 + (i < 4 ? 52 : 114) * u;
    ctx.fillStyle = 'rgba(235,235,245,.72)'; ctx.font = `500 ${11 * u * Math.min(1, q + .1)}px ${FONT}`; ctx.fillText(lab, x, y);
    ctx.fillStyle = hot ? '#ff6b61' : '#fff'; ctx.font = `700 ${26 * u * Math.min(1, q + .1)}px ${FONT}`; ctx.fillText(val, x, y + 30 * u);
    if (unit && val !== dash) { const tw = ctx.measureText(val).width; ctx.fillStyle = 'rgba(235,235,245,.72)'; ctx.font = `500 ${12 * u}px ${FONT}`; ctx.fillText(unit, x + tw + 5 * u, y + 30 * u); }
  });
  if (note) { ctx.fillStyle = 'rgba(235,235,245,.6)'; ctx.font = `400 ${10 * u}px ${FONT}`; ctx.fillText(note, x0 + 18 * u, y0 + h - 14 * u, w - 36 * u); }
  ctx.restore();
}
