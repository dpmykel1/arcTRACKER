/* Tracer Lab: upload a swing, find the ball, trace it with physics, read the stats, get swing feedback. */
import { S, diag, plausible, hooks, video, getFrame, detect, detectRect, predict, trackFrom, findTeeCandidates, autoTee, findLaunchSeeds, autoTrack, measureBall, openVideo, setTee as engineSetTee, nudgeBall, setHorizon, findImpact as engineFindImpact, trackFromTap, runFit, sleep, waitEv } from './engine.js';
import { BALL, potential, clamp } from './physics.js';
import { drawFrame, drawSetup, drawTracer, tracerGeometry, liveVals, drawLowerThird, drawStatCard, drawDemo, DEMO, easeOut } from './render.js';
import { advise, zoneInsight } from './insights.js';
import { poseReady, analyzeSwing, notes, drawKeyFrames } from './swing.js';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (id, cls = '') => `<svg class="i ${cls}"><use href="#${id}"/></svg>`;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const wide = () => matchMedia('(min-width: 1000px)').matches;

/* ---------- settings: hand and lens. The flight model uses driver launch priors; no club choice is asked for. ---------- */
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } } };
const settings = { hand: ls.get('tl_hand') || 'R', club: 'driver', lens: ls.get('tl_lens') || '1', tracer: 'red' };
function saveSettings() { ls.set('tl_hand', settings.hand); ls.set('tl_lens', settings.lens); }
const U = { v: yd => yd, n: yd => Math.round(yd), short: 'yd', long: 'yards' };
function syncEngine() { S.hand = settings.hand; S.lens = settings.lens; S.club = settings.club; }

/* ---------- feedback ---------- */
function haptic(kind = 'light') { if (!navigator.vibrate) return; try { navigator.vibrate(kind === 'success' ? [10, 50, 14] : kind === 'error' ? [24, 60, 24] : kind === 'medium' ? 14 : 8); } catch (e) { } }
let toastT = 0;
function toast(msg, icon = 'i-check') { const t = $('#toast'); t.querySelector('span').textContent = msg; t.querySelector('use').setAttribute('href', '#' + icon); t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2400); }
function countUp(el, to, { dur = 900, delay = 0 } = {}) {
  if (!el) return; if (reduced() || !isFinite(to)) { el.textContent = Math.round(to); return; }
  const t0 = performance.now() + delay; el.textContent = '0';
  const tick = now => { const p = clamp((now - t0) / dur, 0, 1); el.textContent = Math.round(to * easeOut(p)); if (p < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

/* segmented control */
function segHTML(name, opts, cur, label) { return `<div class="seg" data-seg="${name}" role="group" aria-label="${esc(label || name)}"><span class="thumb"></span>${opts.map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${String(v) === String(cur)}">${esc(l)}</button>`).join('')}</div>`; }
function placeThumb(seg, animate = true) { const b = seg.querySelector('[aria-pressed=true]'), t = seg.querySelector('.thumb'); if (!b || !t) return; if (!animate) t.style.transition = 'none'; t.style.width = b.offsetWidth + 'px'; t.style.transform = `translateX(${b.offsetLeft - 2}px)`; if (!animate) { t.getBoundingClientRect(); t.style.transition = ''; } }
function wireSegs(root, onChange) {
  $$('.seg', root).forEach(seg => {
    requestAnimationFrame(() => placeThumb(seg, false));
    seg.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.getAttribute('aria-pressed') === 'true') return; $$('button', seg).forEach(x => x.setAttribute('aria-pressed', String(x === b))); placeThumb(seg); haptic(); onChange(seg.dataset.seg, b.dataset.v); });
  });
}
addEventListener('resize', () => $$('.seg').forEach(s => placeThumb(s, false)));

/* ---------- sheets ---------- */
let sheetClose = null;
function openSheet(html, mount) {
  const sh = $('#sheet'), sc = $('#scrim'); sh.classList.toggle('dark', rec.classList.contains('on')); sh.innerHTML = `<div class="grab"></div><button class="iconbtn fill close" aria-label="Close">${ic('i-x', 'sm')}</button>${html}`;
  sh.hidden = false; sc.hidden = false; requestAnimationFrame(() => { sh.classList.add('on'); sc.classList.add('on'); });
  const close = () => { sh.classList.remove('on'); sc.classList.remove('on'); setTimeout(() => { sh.hidden = true; sc.hidden = true; }, 320); sheetClose = null; };
  sheetClose = close; sh.querySelector('.close').onclick = close; sc.onclick = close;
  mount && mount(sh, close); setTimeout(() => (sh.querySelector('[autofocus]') || sh.querySelector('button:not(.close)'))?.focus(), 60);
  return close;
}
function lensSheet(onPick) {
  const L = [['0.5', '0.5× ultra wide', 'Widest view. Close to the golfer.'], ['1', '1× main camera', 'The default lens on most phones.'], ['2', '2× telephoto', 'Narrower view from further back.'], ['3', '3× telephoto', 'Pro models, filming from a distance.']];
  openSheet(`<h2>Phone lens</h2><p class="muted" style="margin:-8px 0 14px;font:var(--t-sub)">The lens you filmed with sets the scale for distance and speed.</p><div class="group">${L.map(([v, t, d]) => `<button class="row" data-l="${v}"><span class="grow"><b style="font:var(--t-headline);display:block">${t}</b><span class="foot">${d}</span></span>${settings.lens === v ? `<span style="color:var(--accent-text)">${ic('i-check')}</span>` : ''}</button>`).join('')}</div>`,
    (sh, close) => $$('[data-l]', sh).forEach(b => b.onclick = () => { haptic(); close(); onPick(b.dataset.l); }));
}
function tipsSheet() {
  openSheet(`<h2>How to film</h2><ul class="tips">
   <li><span class="ic">${ic('i-tripod')}</span><span><b>Behind you, on a tripod</b><span>Point the phone down your target line, a few steps behind the ball, with your whole body in frame.</span></span></li>
   <li><span class="ic">${ic('i-level')}</span><span><b>Level, ball in the lower third</b><span>Leave plenty of sky above so the whole flight stays in frame.</span></span></li>
   <li><span class="ic">${ic('i-speed')}</span><span><b>Normal speed</b><span>30 or 60 fps. Slow motion throws off the timing.</span></span></li>
   <li><span class="ic">${ic('i-sky')}</span><span><b>Start before the swing</b><span>Begin filming at address so the swing analysis sees your setup.</span></span></li>
  </ul><button class="btn primary block" style="margin-top:22px" data-go>Got it</button>`, (sh, close) => sh.querySelector('[data-go]').onclick = close);
}

/* =====================================================================
   Start screen
   ===================================================================== */
let demoImg = null; const demoSceneCache = () => { if (!demoImg) { const c = document.createElement('canvas'); c.width = DEMO.W; c.height = DEMO.H; drawDemo(c.getContext('2d'), 0, settings.tracer, U); demoImg = c; } return demoImg; };
let artRaf = 0;
function startArt() {
  const canvas = $('#startArt'), g = canvas.getContext('2d'), fit = DEMO.fit, R = DEMO.R, t0 = performance.now() + 500, span = fit.st.hang + 3;
  cancelAnimationFrame(artRaf);
  const frame = now => {
    const r = canvas.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1), cw = Math.max(1, Math.round(r.width * d)), ch = Math.max(1, Math.round(r.height * d));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const k = Math.max(cw / DEMO.W, ch / DEMO.H), ox = (cw - DEMO.W * k) * (wide() ? 0.85 : 0.5), oy = (ch - DEMO.H * k) * 0.3;
    const tau = reduced() ? 99 : Math.min((now - t0) / 1000, span);
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#050806'; g.fillRect(0, 0, cw, ch);
    g.drawImage(demoSceneCache(), ox, oy, DEMO.W * k, DEMO.H * k); g.translate(ox, oy);
    drawTracer(g, fit, { k, tau: Math.max(0, tau), color: settings.tracer, labels: null, clean: true });
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (!wide()) drawStatCard(g, R, tau, 'Sample shot');
    if (tau < span && !$('#start').hidden) artRaf = requestAnimationFrame(frame);
  };
  artRaf = requestAnimationFrame(frame);
}
function renderStart() {
  $('#segHand').innerHTML = segHTML('hand', [['R', 'Right-handed'], ['L', 'Left-handed']], settings.hand, 'Dominant hand');
  wireSegs($('#start'), (name, v) => { settings[name] = v; saveSettings(); syncEngine(); });
}
function showStart() { $('#start').hidden = false; startArt(); }
$('#bUpload').onclick = () => { haptic('medium'); $('#fileLib').click(); };
$('#bTips').onclick = tipsSheet;
addEventListener('resize', () => { if (!$('#start').hidden) startArt(); });

/* =====================================================================
   Mark the shot → trace → results
   ===================================================================== */
const rec = $('#rec'), stage = $('#stage'), cv = $('#cv'), ctx = cv.getContext('2d'), rbot = $('#rbot'), rsheet = $('#rsheet');
const RS = { state: 'closed', fixing: false, slow: false, sheetOpen: false, focus: null, popZone: null, gen: 0 };
const PEEK = () => wide() ? 0 : (rsheet.hidden ? 0 : (parseFloat(getComputedStyle(rsheet).getPropertyValue('--peek')) || 238));

function setInstr(text, step) { const el = $('#instr'); el.innerHTML = text ? `${step ? `<span class="step">${step}</span>` : ''}<span>${esc(text)}</span>` : ''; }
function setBusy(title, sub, frac) {
  const b = $('#busy'); if (!title) { b.hidden = true; stage.classList.remove('dim'); return; }
  b.hidden = false; stage.classList.add('dim'); $('#busyT').textContent = title; $('#busyS').textContent = sub || '';
  const ring = b.querySelector('.ring'), fg = b.querySelector('.fg'); ring.classList.toggle('spin', frac == null);
  fg.style.strokeDashoffset = frac == null ? 169.6 * 0.72 : 169.6 * (1 - clamp(frac, 0, 1));
}
function topBar() {
  $('#rLens').innerHTML = `<span class="y">${S.lens}×</span>`;
  $('#rLens').hidden = RS.state === 'result'; $('#rHelp').hidden = RS.state === 'result';
}
function fitCanvas() {
  const r = stage.getBoundingClientRect(), padX = wide() ? 24 : 12, peek = RS.state === 'result' ? PEEK() : 0;
  const aw = r.width - padX * 2, ah = r.height - 12 - peek, a = cv.width / cv.height;
  let w = aw, h = aw / a; if (h > ah) { h = ah; w = ah * a; }
  cv.style.width = Math.max(10, w) + 'px'; cv.style.height = Math.max(10, h) + 'px';
  cv.style.marginBottom = peek ? peek + 'px' : '0';
  placeOverlays();
}
function canvasBox() { const c = cv.getBoundingClientRect(), s = stage.getBoundingClientRect(); return { x: c.left - s.left, y: c.top - s.top, w: c.width, h: c.height, k: c.width / cv.width }; }
const cssU = () => cv.width / Math.max(1, cv.getBoundingClientRect().width);
function placeOverlays() {
  const b = canvasBox();
  $('#instr').style.top = Math.max(10, b.y + 12) + 'px';
  const hud = $('#hud'); hud.classList.toggle('compact', b.w < 460); hud.style.left = b.x + 12 + 'px'; hud.style.top = 'auto'; hud.style.bottom = Math.max(0, stage.clientHeight - b.y - b.h) + 12 + 'px';
  if (RS.state === 'result') placeSpots();
}
addEventListener('resize', () => { if (RS.state !== 'closed') { fitCanvas(); if (RS.state === 'result' && !P.on) drawStill(); } });

/* ---------- bottom panels per step ---------- */
function scrubHTML(extra = '') { return `<div><div class="scrub"><button class="iconbtn glass" data-step="-1" aria-label="Previous frame">${ic('i-chev-l')}</button><div class="track"><input type="range" id="slider" min="0" max="${Math.max(1, S.N - 1)}" value="${S.frame}" aria-label="Frame"><div class="marks" id="marks"></div></div><button class="iconbtn glass" data-step="1" aria-label="Next frame">${ic('i-chev-r')}</button></div><div class="timecode"><span id="tc">0.00 s</span><span>${(S.N / S.fps).toFixed(2)} s</span></div></div>${extra}`; }
function panel(html) { rbot.innerHTML = `<div class="panel">${html}</div>`; wireScrub(); }
function wireScrub() {
  const sl = $('#slider', rbot); if (!sl) return;
  sl.addEventListener('input', () => scrubTo(+sl.value));
  $$('[data-step]', rbot).forEach(b => b.onclick = () => { haptic(); scrubTo(S.frame + +b.dataset.step); });
  updScrub();
}
function updScrub() {
  const sl = $('#slider', rbot); if (!sl) return; sl.value = S.frame; sl.style.setProperty('--p', (S.frame / Math.max(1, S.N - 1) * 100) + '%');
  const tc = $('#tc', rbot); if (tc) tc.textContent = (S.frame / S.fps).toFixed(2) + ' s';
  const mk = $('#marks', rbot); if (mk) mk.innerHTML = [S.tee && S.tee.frame, S.impact].filter(v => v != null).map(v => `<i style="left:${v / Math.max(1, S.N - 1) * 100}%"></i>`).join('');
}

function setState(st, opt = {}) {
  RS.state = st; rec.dataset.state = st;
  setBusy(null); $('#hud').hidden = true; $('#spots').innerHTML = ''; closePop();
  if (st !== 'result') { rsheet.hidden = true; rsheet.classList.remove('open'); }
  rbot.hidden = false;
  if (st === 'loading') { setInstr(''); panel(`<p class="caption">Reading frames on your device</p>`); setBusy('Opening video', 'Measuring frame rate', null); }
  if (st === 'error') {
    setInstr(''); panel(`<div class="errbox"><b>${esc(opt.title || "Can't open this video")}</b><span>${esc(opt.msg || 'This browser cannot decode it. Try Safari, or set your iPhone camera to Most Compatible (H.264).')}</span></div><div class="actions"><button class="btn glass" id="eBack">Back</button><button class="btn white" id="eLib">Choose another</button></div>`);
    $('#eBack').onclick = closeRec; $('#eLib').onclick = () => $('#fileLib').click();
  }
  if (st === 'tee') {
    setInstr('Tap the ball on the tee', 1);
    panel(scrubHTML(`<p class="caption" style="margin:0">Couldn’t find it automatically. Use a frame before the swing.</p>`));
  }
  if (st === 'flight' || st === 'noimpact' || st === 'lost' || st === 'fix') {
    const instr = { flight: 'Tap the ball in the air', noimpact: 'Find the first frame with the ball gone', lost: 'Lost the ball. Tap it again', fix: 'Tap the ball to re-track from there' }[st];
    const cap = { flight: 'Couldn’t follow it automatically. Step forward until you can see it, then tap it.', noimpact: "Couldn't spot the moment the ball left. Step to the first empty-tee frame.", lost: `Found it in ${opt.found || 0} frame${opt.found === 1 ? '' : 's'}. Step forward to where you can see it, then tap it.`, fix: 'Step to a frame where the ball is visible and tap it.' }[st];
    setInstr(instr, st === 'fix' ? null : 2);
    panel(scrubHTML(`<p class="caption" style="margin:0">${esc(cap)}</p><div class="actions"><button class="btn glass" id="bBack">Back</button>${st === 'noimpact' ? `<button class="btn white" id="bSetImp">Impact is here</button>` : ''}</div>`));
    $('#bBack').onclick = goBack; $('#bSetImp') && ($('#bSetImp').onclick = setImpactHere);
  }
  if (st === 'find') { setInstr(''); panel(`<p class="caption">Reading your shot</p>`); setBusy('Finding the ball', 'Looking for it on the tee', null); }
  if (st === 'impact') { setInstr(''); panel(`<p class="caption">Watching the ball on the tee to see when it leaves</p>`); setBusy('Finding impact', '', 0); }
  if (st === 'track') { setInstr(''); panel(`<p class="caption">Reading your shot</p>`); setBusy('Tracking the ball', '0 frames', 0); stage.classList.remove('dim'); }
  if (st === 'swing') { setInstr(''); panel(`<p class="caption">Reading your shot</p>`); setBusy('Reading your swing', 'Loading the body-tracking model', null); }
  if (st === 'result') { setInstr(''); rbot.innerHTML = ''; }
  topBar(); requestAnimationFrame(fitCanvas);
}

function openRec() {
  stopPlay(); syncEngine(); RS.fixing = false; RS.slow = false;
  $('#start').hidden = true; cancelAnimationFrame(artRaf);
  rec.classList.add('on'); rec.setAttribute('aria-hidden', 'false'); document.body.style.overflow = 'hidden';
  if (document.activeElement && document.activeElement !== document.body) setTimeout(() => $('#rClose').focus({ focusVisible: false }), 400);
}
function closeRec() {
  RS.gen++; stopPlay(); closePop(); rec.classList.remove('on'); rec.setAttribute('aria-hidden', 'true'); document.body.style.overflow = ''; RS.state = 'closed';
  video.pause(); showStart();
}
$('#rClose').onclick = () => { haptic(); closeRec(); };
$('#rHelp').onclick = tipsSheet;
$('#rLens').onclick = () => lensSheet(l => { settings.lens = l; S.lens = l; saveSettings(); topBar(); });
$('#fileLib').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) handleFile(f); });
/* drag and drop a video anywhere */
addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); document.body.classList.add('drag'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
addEventListener('drop', e => { const f = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('video') || /\.(mov|mp4|m4v|webm)$/i.test(f.name)); document.body.classList.remove('drag'); if (!f) return; e.preventDefault(); if (['closed', 'error', 'tee'].includes(RS.state)) handleFile(f); });

async function handleFile(file, opts = {}) {
  RS.gen++; openRec(); stopPlay(); RS.fixing = false; S.swing = null;
  setState('loading');
  const ok = await openVideo(file);
  if (!ok) { haptic('error'); setState('error'); return false; }
  const k = Math.min(1, 1280 / Math.max(S.W, S.H)); cv.width = Math.round(S.W * k); cv.height = Math.round(S.H * k);
  poseReady(); /* start loading the body model while the ball is found */
  await show(0); if (opts.manual) setState('tee'); else autoRun();
  return true;
}
/* hands-free: find the ball on the tee, the impact and the ball in the air.
   Anything it can't find falls back to a tap at that step. */
async function autoRun() {
  const gen = RS.gen; S.busy = true; setState('find');
  let a; try { a = await autoTee(); } finally { S.busy = false; }
  if (gen !== RS.gen) return;
  if (!a.ok) { haptic(); setState('tee'); await show(0); return; }
  S.impact = a.impact; await autoFromImpact(gen);
}
async function autoFromImpact(gen) {
  setState('track'); setBusy('Finding the ball in the air', '', 0);
  const r = await autoTrack(); if (gen !== RS.gen) return;
  if (r.ok) { await afterTrack(gen, false); return; }
  S.pts = []; haptic(); setState('flight'); await show(S.impact + Math.max(2, Math.round(S.fps * 0.1)));
}
function stepName() { return RS.state === 'tee' ? 'tee' : ['flight', 'noimpact', 'lost', 'fix', 'track'].includes(RS.state) ? 'flight' : null; }
async function show(i) { const e = await getFrame(i); S.frame = e.i; drawFrame(ctx, e.c); const sn = stepName(); if (sn) drawSetup(ctx, e, S, sn, cssU()); updScrub(); return e; }
let scrubBusy = false, scrubWant = null;
async function scrubTo(i) { scrubWant = i; if (scrubBusy) return; scrubBusy = true; while (scrubWant !== null) { const t = scrubWant; scrubWant = null; await show(t); } scrubBusy = false; }
cv.addEventListener('keydown', e => { if (!stepName() || RS.state === 'track') return; if (e.key === 'ArrowLeft') { e.preventDefault(); scrubTo(S.frame - 1); } if (e.key === 'ArrowRight') { e.preventDefault(); scrubTo(S.frame + 1); } });

let dragH = false;
function toVid(e) { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * S.W, (e.clientY - r.top) / r.height * S.H]; }
cv.addEventListener('pointerdown', async e => {
  if (S.busy) return; const [x, y] = toVid(e);
  if (RS.state === 'tee') {
    const r = cv.getBoundingClientRect(); if (S.vh != null && Math.abs(y - S.vh) * r.height / S.H < 22) { dragH = true; cv.setPointerCapture(e.pointerId); return; }
    const m = await engineSetTee(S.frame, x, y); haptic(m.auto ? 'medium' : 'light');
    await show(S.frame); doFindImpact(); return;
  }
  if (['flight', 'noimpact', 'lost', 'fix'].includes(RS.state) && S.impact != null) airTap(x, y);
});
cv.addEventListener('pointermove', e => { if (!dragH) return; const [, y] = toVid(e); setHorizon(y); show(S.frame); });
cv.addEventListener('pointerup', () => { dragH = false; });
function nudge(dv) { if (!S.tee) return; nudgeBall(dv); haptic(); const b = $('#bsz'); if (b) b.textContent = 'Ball ' + S.tee.d.toFixed(1) + ' px'; show(S.frame); }

hooks.progress = (f, kind) => {
  if (kind === 'impact') setBusy(RS.state === 'find' ? 'Finding the ball' : 'Finding impact', 'Watching for the moment it leaves the tee', f);
  if (kind === 'launch') setBusy('Finding the ball in the air', '', f);
  if (kind === 'track') { setBusy('Tracking the ball', S.pts.length + ' frames', f); stage.classList.remove('dim'); }
  if (kind === 'refine') setBusy('Finding the launch', 'Tracing the ball back to impact', f);
  if (kind === 'fit') setBusy('Building the flight', 'Fitting ball physics to ' + S.pts.length + ' points', null);
};
hooks.trackFrame = cur => { drawFrame(ctx, cur.c); drawSetup(ctx, cur, S, 'track', cssU()); updScrub(); };

async function doFindImpact() {
  if (!S.tee || S.busy) return; S.busy = true; setState('impact');
  const j = await engineFindImpact(); S.busy = false;
  if (j == null) { haptic('error'); setState('noimpact'); await show(S.frame); return; }
  S.impact = j; S.pts = []; haptic('success'); await autoFromImpact(RS.gen);
}
function setImpactHere() { if (S.busy || !S.tee) return; S.impact = S.frame; S.pts = []; haptic('medium'); setState('flight'); scrubTo(S.frame + Math.max(2, Math.round(S.fps * 0.1))); }
function goBack() {
  if (S.busy) return;
  if (S.fit && RS.fixing) { RS.fixing = false; showResult(); return; }
  S.impact = null; S.pts = []; setState('tee'); show(S.tee ? S.tee.frame : 0);
}
async function airTap(x, y) {
  if (S.busy) return; haptic('medium'); const gen = RS.gen, fixing = RS.fixing; setState('track');
  const r = await trackFromTap(x, y); if (gen !== RS.gen) return;
  if (!r.ok) { if (r.busy) return; haptic('error'); setState('lost', { found: r.found }); await show(S.pts[S.pts.length - 1].i + 1); return; }
  await afterTrack(gen, fixing);
}
async function afterTrack(gen, fixing) {
  /* the swing is read once per video; fixing the ball tracking keeps it */
  if (!S.swing || !fixing) {
    setState('swing'); S.busy = true;
    try { S.swing = await analyzeSwing(f => setBusy('Reading your swing', 'Finding your body in each frame', f)); }
    catch (e) { S.swing = { err: String(e && e.message || e) }; }
    S.busy = false; if (gen !== RS.gen) return;
  }
  haptic('success'); RS.fixing = false; showResult();
}

/* ---------- results ---------- */
function metric(label, v, unit, sub) { return `<div><span>${label}</span><b>${esc(v)}${unit ? `<small>${unit}</small>` : ''}</b>${sub ? `<em>${esc(sub)}</em>` : ''}</div>`; }
const statCls = (v, ok, warn) => v <= ok ? 'ok' : v <= warn ? 'warn' : 'bad';
function gauge([v, lo, hi, a, b]) { const P = x => clamp((x - lo) / (hi - lo), 0, 1) * 100; return `<div class="gauge" aria-hidden="true"><span class="z" style="left:${P(a)}%;width:${P(b) - P(a)}%"></span><span class="m" style="left:${P(v)}%"></span></div>`; }
function swingHTML(sw) {
  if (!sw || sw.err) {
    const why = sw && sw.err === 'model' ? "The body-tracking model couldn't load here, so this covers the ball flight only." : "Couldn't see your body clearly enough. Film with your whole body in frame, in good light, starting before the swing.";
    return `<p class="muted swnote">${esc(why)}</p>`;
  }
  const ds = sw.spineI - sw.spineA, head = sw.dip >= Math.abs(Math.min(0, sw.headDrop)) ? ['Dropped', sw.dip] : ['Rose', -sw.headDrop];
  const M = [['Tempo', sw.tempo ? sw.tempo.toFixed(1) + ' : 1' : '–', sw.tempo ? `${sw.back.toFixed(2)} s back, ${sw.down.toFixed(2)} s down` : (sw.partial ? 'video starts mid-swing' : 'not measured'), sw.tempo ? (sw.tempo >= 2.5 && sw.tempo <= 3.6 ? 'ok' : sw.tempo >= 2.2 ? 'warn' : 'bad') : ''],
    ['Hips to ball', (sw.hip >= 0 ? '+' : '') + sw.hip.toFixed(1) + ' in', 'address to impact', statCls(sw.hip, 1.5, 2.5)],
    ['Head', head[1].toFixed(1) + ' in', head[0].toLowerCase() + ' by impact', statCls(Math.max(sw.dip, -sw.headDrop), 1.5, 2.2)],
    ['Posture', (ds > 0 ? '+' : '') + Math.round(ds) + '°', ds <= -4 ? 'stood up' : 'spine angle change', statCls(-ds, 4, 6)]];
  return `<div class="swgrid">${M.map(([k, v, s, c]) => `<div class="swm"><span><i class="${c}"></i>${k}</span><b>${esc(v)}</b><em>${esc(s)}</em></div>`).join('')}</div>
   <div class="strip" id="strip"></div>
   <div class="legend"><span><i></i>Where your hips started</span><span><i class="y"></i>Where your head started</span></div>`;
}
function showResult() {
  setState('result'); rsheet.hidden = true;
  rbot.innerHTML = `<div class="ractions result-bar">
    <button class="ract" id="aReplay">${ic('i-replay')}Replay</button>
    <button class="ract" id="aSave">${ic('i-save')}Save video</button>
    <button class="ract" id="aSwing">${ic('i-target')}Swing tips</button>
    <button class="ract" id="aNext">${ic('i-upload')}New video</button>
   </div>`;
  requestAnimationFrame(fitCanvas);
  $('#aReplay').onclick = () => { haptic(); playback(false); };
  $('#aSave').onclick = () => { if (P.on && P.record) return; haptic('medium'); playback(true); };
  $('#aSwing').onclick = () => { haptic(); stopPlay(); drawStill(); swingSheet(); };
  $('#aNext').onclick = () => { haptic('medium'); stopPlay(); $('#fileLib').click(); };
  playback(false);
}
function swingSheet() {
  const R = S.res, sw = S.swing, N = notes(sw, R, S.hand, S.club), noSwing = !sw || sw.err;
  const fixes = N.W.length ? N.W : noSwing ? advise(R, S.hand, S.club, U).map(t => ({ h: t.h, p: t.p, drill: t.d })) : [];
  openSheet(`<h2>Swing tips</h2>
   <div class="rsec" style="margin-top:0">${swingHTML(sw)}</div>
   <div class="rsec"><h3>${noSwing ? 'How to improve' : 'What to fix'}</h3>${fixes.length ? fixes.map(f => `<div class="tipc">${f.val ? `<div class="fh"><b>${esc(f.h)}</b><span class="val">${esc(f.val)}</span></div>${gauge(f.g)}` : `<b>${esc(f.h)}</b>`}<p>${esc(f.p)}</p>${f.fix ? `<p class="fix"><span>Fix</span>${esc(f.fix)}</p>` : ''}${f.drill ? `<p class="drill">${esc(f.drill)}</p>` : ''}</div>`).join('') : '<p class="muted">Nothing stood out on this swing.</p>'}</div>
   ${N.G.length ? `<div class="rsec"><h3>What's working</h3><div class="goods">${N.G.map(g => `<div class="good">${ic('i-check', 'sm')}<span><b>${esc(g.h)}</b><span>${esc(g.p)}</span></span></div>`).join('')}</div></div>` : ''}
   <button class="btn glass block" id="aFix" style="margin-top:18px">Tracer looks wrong? Re-tap the ball</button>`,
  (sh, close) => {
    sh.querySelector('#aFix').onclick = () => { close(); stopPlay(); RS.fixing = true; setState('fix'); show(S.pts.length ? S.pts[0].i : S.impact + 2); };
    if (sw && !sw.err) { const gen = RS.gen; drawKeyFrames(sw, sh.querySelector('#strip'), () => gen === RS.gen && RS.state === 'result').then(() => { if (RS.state === 'result' && !P.on) drawStill(); }); }
  });
}
/* key frames seek the same video as the replay, so they are drawn once the replay has finished */
let keyFramesPending = null;
function wireSheetDrag() {
  const h = $('#rHandle'); let y0 = null, t0 = 0, base = 0, moved = false;
  const peekY = () => rsheet.offsetHeight - PEEK();
  h.onpointerdown = e => { if (wide()) return; y0 = e.clientY; t0 = performance.now(); moved = false; base = RS.sheetOpen ? 0 : peekY(); rsheet.classList.add('dragging'); h.setPointerCapture(e.pointerId); };
  h.onpointermove = e => { if (y0 == null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 4) moved = true; rsheet.style.transform = `translateY(${clamp(base + dy, 0, peekY())}px)`; };
  h.onpointerup = e => { if (y0 == null) return; const dy = e.clientY - y0, v = dy / Math.max(1, performance.now() - t0); rsheet.classList.remove('dragging'); rsheet.style.transform = ''; y0 = null; const open = moved ? (v < -0.3 || (v < 0.3 && base + dy < peekY() / 2)) : !RS.sheetOpen; setSheet(open); };
  h.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet(!RS.sheetOpen); } };
  h.tabIndex = 0; h.setAttribute('role', 'button'); h.setAttribute('aria-label', 'Show all shot details');
}
function setSheet(open) { RS.sheetOpen = open; rsheet.classList.toggle('open', open); haptic(); if (open) closePop(); }

/* hotspots: tap the tracer for contextual feedback */
const ZONES = ['launch', 'apex', 'curve', 'landing'];
function placeSpots(show = RS.spotsOn) {
  return;
  const host = $('#spots'); if (RS.state !== 'result' || !S.fit) { host.innerHTML = ''; return; }
  const b = canvasBox(), k = cv.width / S.W, G = tracerGeometry(S.fit, k);
  if (!host.children.length) host.innerHTML = ZONES.map(z => `<button class="spot" data-z="${z}" aria-label="${{ launch: 'Launch details', apex: 'Peak height details', curve: 'Shot shape details', landing: 'Landing details' }[z]}" aria-expanded="false"></button>`).join('');
  $$('.spot', host).forEach((el, i) => {
    const p = G[el.dataset.z], x = b.x + p[0] * b.k, y = b.y + p[1] * b.k, inside = x > b.x - 4 && x < b.x + b.w + 4 && y > b.y - 4 && y < b.y + b.h + 4;
    el.style.left = x + 'px'; el.style.top = y + 'px'; el.hidden = !inside;
    el.classList.toggle('on', !!show); el.style.transitionDelay = show ? i * 70 + 'ms' : '0ms';
    el.onclick = () => { haptic(); RS.popZone === el.dataset.z ? closePop() : openPop(el.dataset.z); };
  });
}
function openPop(zone) {
  closePop(); RS.popZone = zone; RS.focus = zone; const I = zoneInsight(zone, S.res, S.hand, S.club, U), host = $('#popHost');
  host.innerHTML = `<div class="pop" role="dialog" aria-label="${esc(I.title)}"><button class="iconbtn x" aria-label="Close">${ic('i-x', 'sm')}</button><div class="t">${esc(I.title)}</div><h4>${esc(I.verdict)}</h4><div class="figs">${I.figures.map(([l, v, u]) => `<div><span>${esc(l)}</span><b>${esc(v)}${u ? `<small>${esc(u)}</small>` : ''}</b></div>`).join('')}</div><p>${esc(I.body)}</p>${I.drill ? `<p class="drill">${esc(I.drill)}</p>` : ''}</div>`;
  const pop = host.firstChild, b = canvasBox(), G = tracerGeometry(S.fit, cv.width / S.W), p = G[zone] || G.landing, sr = stage.getBoundingClientRect();
  const px = b.x + p[0] * b.k, py = b.y + p[1] * b.k, w = pop.offsetWidth, h = pop.offsetHeight;
  let left = px < sr.width / 2 ? px + 26 : px - w - 26; left = clamp(left, 10, sr.width - w - 10);
  let top = clamp(py - h / 2, 10, sr.height - h - 10 - (wide() ? 0 : PEEK()));
  pop.style.left = left + 'px'; pop.style.top = top + 'px';
  pop.querySelector('.x').onclick = closePop;
  $$('.spot').forEach(s => s.setAttribute('aria-expanded', String(s.dataset.z === zone)));
  if (RS.sheetOpen) setSheet(false);
  if (!P.on) drawStill();
}
function closePop() { $('#popHost').innerHTML = ''; RS.popZone = null; RS.focus = null; $$('.spot').forEach(s => s.setAttribute('aria-expanded', 'false')); if (RS.state === 'result' && !P.on && S.fit) drawStill(); }

/* ---------- playback + recording ---------- */
let P = { on: false };
function stopPlay() {
  if (!P.on) return; P.on = false; cancelAnimationFrame(P.raf); video.pause(); video.playbackRate = 1;
  if (P.rec && P.rec.state !== 'inactive') { P.rec.onstop = null; try { P.rec.stop(); } catch (e) { } toast('Recording cancelled', 'i-x'); }
  P.rec = null; recBadge(false);
}
function labelsFor() { return { apex: U.n(S.res.apex) + ' ' + U.short, carry: U.n(S.res.carry) + ' ' + U.short }; }
function drawResult(src, tau, record) {
  drawFrame(ctx, src); const k = cv.width / S.W;
  drawTracer(ctx, S.fit, { k, tau, color: settings.tracer, labels: null, clean: true });
  /* say so when the ball was hard to follow: few points, or a loose fit */
  if (S.fit.sure == null) S.fit.sure = plausible(S.fit);
  drawStatCard(ctx, S.res, tau, S.fit.sure ? `Estimated from one phone video, not a launch monitor. Flight after ${S.fit.lastT.toFixed(1)} s is modeled.`
    : 'Rough estimate: the ball was hard to follow in this video. Tap Swing tips, then re-tap the ball to try again.');
}
function drawStill() { if (!S.fit || !S.res) return; drawResult(video, S.res.st.hang + 5, false); }
const HUDc = {};
function hud(tau) {
  const v = liveVals(S.res, tau), el = $('#hud');
  if (!el.firstChild) el.innerHTML = `<div class="state" id="hS"><i></i><span>Ready</span></div><div class="k">Carry</div><div class="v"><span id="hC">–</span><small>${U.short}</small></div><div class="row2"><span><b id="hB">–</b> mph</span><span><b id="hA">–</b> ${U.short} apex</span><span><b id="hT">–</b> s</span></div>`;
  const set = (id, val) => { if (HUDc[id] !== val) { HUDc[id] = val; $('#' + id).textContent = val; } };
  set('hC', v.carry == null ? '–' : String(U.n(v.carry))); set('hB', v.bs == null ? '–' : String(v.bs)); set('hA', v.apex == null ? '–' : String(U.n(v.apex))); set('hT', v.hang == null ? '–' : v.hang.toFixed(1));
  const st = tau <= 0 ? 'Ready' : v.landed ? 'Landed' : 'In flight'; if (HUDc.st !== st) { HUDc.st = st; $('#hS span').textContent = st; $('#hS').classList.toggle('done', v.landed || tau <= 0); }
}
let recTimer = 0;
function recBadge(on, t0) {
  const mid = $('.rec-top .mid', rec); clearInterval(recTimer); $('#recB')?.remove();
  if (!on) { $$('.pillbtn', mid).forEach(b => b.style.display = ''); return; }
  $$('.pillbtn', mid).forEach(b => b.style.display = 'none');
  mid.insertAdjacentHTML('beforeend', `<span class="rec-badge" id="recB"><i></i><span>0:00</span></span>`);
  recTimer = setInterval(() => { const s = Math.floor((performance.now() - t0) / 1000), el = $('#recB span'); if (el) el.textContent = `0:${String(s).padStart(2, '0')}`; }, 250);
}
async function playback(record) {
  stopPlay(); closePop(); RS.spotsOn = false; placeSpots(false);
  const t0 = S.fit.x[3], hang = S.res.st.hang;
  if (video.currentTime > 1e-4) { const p = waitEv(video, 'seeked', 3000); video.currentTime = 0; await p; }
  P = { on: true, record, hold: null, end: null, rec: null };
  let chunks = [];
  if (record) {
    const types = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'], type = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!type || !cv.captureStream) { P.on = false; toast("This browser can't record video", 'i-info'); return; }
    P.rec = new MediaRecorder(cv.captureStream(30), { mimeType: type, videoBitsPerSecond: 8e6 }); P.rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); }; P.rec.start(250); P.type = type;
    recBadge(true, performance.now());
  }
  const finish = () => {
    P.on = false; video.pause(); video.playbackRate = 1;
    if (P.rec) { const r = P.rec; P.rec = null; r.onstop = () => { recBadge(false); saveVideo(new Blob(chunks, { type: P.type }), P.type); }; r.stop(); }
    RS.spotsOn = true; placeSpots(true);
  };
  const tick = now => {
    if (!P.on) return;
    let tau;
    if (!video.ended && video.currentTime < S.dur - 1.5 / S.fps) { tau = video.currentTime - 0.5 / S.fps - t0; const want = RS.slow && tau > -0.25 && tau < 0.9 ? 0.25 : 1; if (video.playbackRate !== want) video.playbackRate = want; }
    else { if (!P.hold) P.hold = { now, tau: video.currentTime - t0 }; tau = P.hold.tau + (now - P.hold.now) / 1000; }
    drawResult(video, tau, record);
    if (tau >= hang && !RS.spotsOn) { RS.spotsOn = true; placeSpots(true); }
    if (tau >= hang) { if (!P.end) P.end = now; if (now - P.end > (record ? 2600 : 1400)) return finish(); }
    P.raf = requestAnimationFrame(tick);
  };
  video.playbackRate = 1; try { await video.play(); } catch (e) { }
  P.raf = requestAnimationFrame(tick);
}
let dl;
async function saveVideo(blob, type) {
  const ext = type.includes('mp4') ? 'mp4' : 'webm', name = `tracer-lab-${S.res.carry}yd.${ext}`;
  if (dl === undefined) { try { dl = window.claude?.use ? await window.claude.use('downloads') : null; } catch (e) { dl = null; } }
  if (dl) { try { await dl.save({ filename: name, data: blob }); toast('Video saved'); haptic('success'); } catch (e) { toast(e && e.code === 'declined' ? 'Save cancelled' : e && e.code === 'host_unavailable' ? 'Open this page in a browser to save' : 'Could not save the video', 'i-info'); } return; }
  try { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Video saved'); haptic('success'); }
  catch (e) { toast('Saving is not available here', 'i-info'); }
}

/* ---------- keyboard ---------- */
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (sheetClose) { sheetClose(); return; }
  if (RS.popZone) { closePop(); return; }
  if (rec.classList.contains('on') && !S.busy) closeRec();
});

/* ---------- boot ---------- */
syncEngine(); renderStart(); showStart();
document.fonts?.ready?.then(() => { demoImg = null; if (!$('#start').hidden) startArt(); });

/* test hook, same surface as the original build */
window.TL = {
  S, diag, plausible, detect, detectRect, predict, trackFrom, findTeeCandidates, autoTee, findLaunchSeeds, autoTrack, measureBall, getFrame, runFit, findImpact: engineFindImpact,
  loadVideo: (f, o) => handleFile(f, o), show, airTap,
  setTee: async (i, x, y) => { await show(i); const m = await engineSetTee(i, x, y); S.vh = S.tee.y - S.tee.d / BALL; setState('tee'); await show(i); return m; }
};
