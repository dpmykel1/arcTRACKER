/* Bottom sheet movement. On phones the sheet follows the finger and a Motion spring takes over at
   the speed it was let go. From 700 px up it is a centred dialog and css/app.css does the moving.
   At rest there are no inline styles: `.on` alone means open, so turning the phone is safe. */
import { animateValue } from './vendor/motion.js';

const SPRING = { type: 'spring', stiffness: 420, damping: 41, mass: 1, restDelta: 0.5, restSpeed: 20 }; /* no bounce */
const FLICK = 500;       /* px per second: faster than this and the direction decides, however tall the sheet */
const DISMISS = 0.45;    /* slower: closes when let go past this share of its height */
const WINDOW = 100;      /* ms of finger movement that count as its speed */
const PULL = 28;         /* most px the sheet gives when pulled up past open */

const dialog = matchMedia('(min-width: 700px)'), still = matchMedia('(prefers-reduced-motion: reduce)');

/* onDismiss: the user threw the sheet away; the owner answers by calling close() */
export function makeSheet(sh, scrim, onDismiss) {
  let y = 0, anim = null, drag = null, closing = false, speed = 0, timer = 0;
  const height = () => sh.offsetHeight || 1;

  function put(v) {
    y = v; sh.style.transform = `translateY(${v}px)`;
    scrim.style.opacity = Math.min(1, Math.max(0, 1 - v / height()));
  }
  function halt() { anim?.stop(); anim = null; clearTimeout(timer); }
  function rest() { halt(); drag = null; y = 0; for (const el of [sh, scrim]) { el.classList.remove('live'); el.style.transform = el.style.opacity = ''; } }
  function hide() { closing = false; sh.hidden = scrim.hidden = true; for (const el of [sh, scrim]) el.classList.remove('on', 'closing'); rest(); }
  function spring(to, velocity, done) {
    halt(); if (still.matches) { done(); return; }
    anim = animateValue({ ...SPRING, keyframes: [y, to], velocity, onUpdate: v => { if (to && v >= to) done(); else put(v); }, onComplete: done });
  }
  const live = () => { for (const el of [sh, scrim]) el.classList.add('live'); };

  function open() {
    const from = sh.hidden ? null : y; /* reopened while still leaving: carry on from there */
    halt(); drag = null; closing = false; sh.hidden = scrim.hidden = false; sh.scrollTop = 0;
    for (const el of [sh, scrim]) el.classList.remove('closing');
    if (dialog.matches) { rest(); requestAnimationFrame(() => { if (!closing) { sh.classList.add('on'); scrim.classList.add('on'); } }); return; }
    live(); put(from ?? height()); sh.classList.add('on'); scrim.classList.add('on');
    spring(0, 0, rest);
  }
  function close() {
    if (closing || sh.hidden) return;
    const v = speed; speed = 0; drag = null; closing = true;
    for (const el of [sh, scrim]) el.classList.add('closing');
    if (dialog.matches) { halt(); sh.classList.remove('on'); scrim.classList.remove('on'); timer = setTimeout(hide, 320); return; }
    live(); spring(height(), v, hide);
  }

  sh.addEventListener('pointerdown', e => {
    if (dialog.matches || closing || drag || e.button || !e.target.closest('.grab, h2')) return;
    halt(); live(); put(y); sh.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, from: e.clientY - y, seen: [[e.timeStamp, e.clientY]] };
  });
  sh.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    drag.seen.push([e.timeStamp, e.clientY]);
    const d = e.clientY - drag.from; put(d < 0 ? -PULL * (1 - Math.exp(d / 90)) : d);
  });
  const release = e => {
    if (drag?.id !== e.pointerId) return;
    const s = drag.seen.filter(([t]) => e.timeStamp - t <= WINDOW), a = s[0], b = s[s.length - 1]; drag = null;
    const v = s.length > 1 ? (b[1] - a[1]) / Math.max(30, b[0] - a[0]) * 1000 : 0; /* px per second; 30 ms at least, so a twitch on letting go is not a flick */
    if (e.type === 'pointerup' && (v > FLICK || (v > -FLICK && y > height() * DISMISS))) { speed = v; onDismiss(); } else spring(0, v, rest);
  };
  sh.addEventListener('pointerup', release); sh.addEventListener('pointercancel', release);
  dialog.addEventListener('change', () => closing ? hide() : rest());

  return { open, close };
}
