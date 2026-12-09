/* Coaching copy. `advise` is the original Tracer Lab tip engine (same rules and wording),
   with distances passed through the viewer's unit. `zoneInsight` powers tap-to-explore
   on the tracer: launch, peak, curve and landing. */
import { CLUBS } from './physics.js';

/* PGA Tour averages (TrackMan, rounded) used only as context in explanations */
export const TOUR = {
  driver: { apex: 32, land: 38, la: 10.9, rpm: 2690 },
  wood: { apex: 30, land: 43, la: 9.2, rpm: 3660 },
  hybrid: { apex: 29, land: 47, la: 10.2, rpm: 4440 },
  iron: { apex: 30, land: 50, la: 14.1, rpm: 6230 }
};

export function advise(R, hand, clubKey, U) {
  const fadeSide = hand === 'R' ? 'right' : 'left', drawSide = hand === 'R' ? 'left' : 'right', T = [], yd = U.n(Math.abs(R.st.curve)), drv = clubKey === 'driver' || clubKey === 'wood', u = U.long;
  if (R.shape === 'Slice') T.push({ h: 'Fix the slice: square the face', p: `The ball curved about ${yd} ${u} to the ${fadeSide}. That curve comes from a clubface that's open to your swing path at impact.`, d: 'Try a slightly stronger grip (turn both hands away from the target until you see 2 to 3 knuckles on your lead hand) and let your forearms rotate so the toe passes the heel through impact. Drill: set a headcover just outside and behind the ball, and swing without touching it.' });
  if (R.shape === 'Hook') T.push({ h: 'Tame the hook', p: `The ball curved about ${yd} ${u} to the ${drawSide}. The face is closed to your path at impact.`, d: 'Weaken your grip a touch and keep your chest turning through the ball so your hands don\'t flip. Feel the clubface look at the sky a little longer after impact.' });
  if (R.shape === 'Fade') T.push({ h: 'Your fade is playable', p: `A ${yd}-${U.short} fade is a dependable shot. Aim at the ${drawSide} side of the fairway and let it work back.`, d: 'Want it straighter? Strengthen your grip slightly and make sure your hips turn instead of sliding toward the ball.' });
  if (R.shape === 'Draw') T.push({ h: 'Nice draw', p: `A ${yd}-${U.short} draw carries and rolls well. Aim at the ${fadeSide} side of the fairway and let it turn.`, d: 'If it starts turning into a hook, keep your body rotating through impact.' });
  if (drv && R.rpm > 3300) T.push({ h: 'Cut the spin', p: `About ${R.rpm.toLocaleString('en-US')} rpm is more than a ${clubKey === 'driver' ? 'driver' : 'wood'} wants (about 2,000 to 2,800 is ideal). Extra spin turns speed into height instead of distance.`, d: 'Hit up on it: tee it so half the ball sits above the clubface, play it off your lead heel, and tilt your spine slightly away from the target at address.' });
  else if (drv && R.la < 10) T.push({ h: 'Launch it higher', p: `A ${R.la}° launch is low for a driver. You're likely hitting down on it.`, d: 'Tee it higher, move the ball up to your lead heel, and feel like you sweep it off the tee on the way up.' });
  else if (drv && R.la > 18) T.push({ h: 'Bring the launch down a bit', p: `At ${R.la}° the ball climbs a lot and comes down steep, so it won't roll much.`, d: 'Tee it a touch lower and check that the ball isn\'t too far forward in your stance.' });
  if (Math.abs(R.start) >= 4) T.push({ h: 'Check your aim', p: `The ball started about ${Math.abs(Math.round(R.start))}° ${R.start > 0 ? fadeSide : drawSide} of where the camera pointed.`, d: 'If the camera was on your target line, lay a club along your toes on the range and make sure it points parallel to the target.' });
  if (drv && R.bs < 130) T.push({ h: 'Build speed', p: `${R.bs} mph ball speed has room to grow.`, d: 'Overspeed training (a speed stick set, 3 times a week) typically adds 5 to 8 mph over a couple of months. Hitting the center of the face is the quickest free gain.' });
  if (!T.length || R.shape === 'Straight') T.push({ h: 'Keep this one', p: 'Start line, curve and launch all look solid for this shot.', d: 'Film a few more swings. Repeating it is what lowers scores.' });
  return T.slice(0, 3);
}

const side = (deg, hand) => { const right = deg > 0; return hand === 'R' ? (right ? 'right' : 'left') : (right ? 'left' : 'right'); };

/* Contextual feedback for one part of the flight. Returns {title, figures:[[label,value,unit]], verdict, body, drill} */
export function zoneInsight(zone, R, hand, clubKey, U) {
  const t = TOUR[clubKey], drv = clubKey === 'driver' || clubKey === 'wood', clubName = { driver: 'driver', wood: 'fairway wood', hybrid: 'hybrid', iron: 'iron' }[clubKey];
  if (zone === 'launch') {
    const start = Math.round(R.start), sl = Math.abs(start) < 2 ? 'on line' : `${Math.abs(start)}° ${side(start, hand)}`;
    let verdict = 'Solid launch', body = `The ball left at ${R.la}° and ${R.bs} mph, starting ${sl === 'on line' ? 'on your target line' : sl + ' of the target line'}.`, drill = '';
    if (drv && R.la < 10) { verdict = 'Launching low'; body += ` That's low for a ${clubName}; more launch with less spin carries further.`; drill = 'Tee it higher, play it off your lead heel, and feel like you sweep it on the way up.'; }
    else if (drv && R.la > 18) { verdict = 'Launching high'; body += ' A high launch climbs and lands steep, costing roll.'; drill = 'Tee it a touch lower and check the ball isn\'t too far forward.'; }
    else if (Math.abs(start) >= 4) { verdict = 'Starting offline'; body += ' Start direction mostly comes from where the clubface points at impact.'; drill = 'Lay a club along your toes and make sure it points parallel to the target.'; }
    else body += ` Tour players launch a ${clubName} at about ${t.la}°.`;
    return { title: 'Launch', figures: [['Ball speed', R.bs, 'mph'], ['Launch', R.la + '°', ''], ['Start', sl === 'on line' ? 'On line' : sl, ''], ['Club speed', R.cs, 'mph']], verdict, body, drill };
  }
  if (zone === 'apex') {
    const hi = R.apex > t.apex * 1.25, lo = R.apex < t.apex * 0.7;
    let verdict = hi ? 'Flying high' : lo ? 'Flying low' : 'Good peak height', body = `The ball peaked at ${U.n(R.apex)} ${U.long} after ${R.st.tApex.toFixed(1)} s, spinning about ${R.rpm.toLocaleString('en-US')} rpm. Tour average for a ${clubName} is about ${U.n(t.apex)} ${U.long}.`, drill = '';
    if (hi && drv && R.rpm > 3300) { body += ' Extra spin is turning speed into height instead of distance.'; drill = 'Tee it so half the ball sits above the face and hit up on it.'; }
    else if (hi) { body += ' A higher peak lands softer but gives up roll and gets pushed around by wind.'; drill = 'Feel a slightly lower, longer finish.'; }
    else if (lo) { body += ' A low flight runs out more but can fall short of carry hazards.'; drill = drv ? 'Move the ball forward and tee it up.' : 'Make sure you strike down and let the loft do the work.'; }
    return { title: 'Peak', figures: [['Apex', U.n(R.apex), U.short], ['Spin', R.rpm.toLocaleString('en-US'), 'rpm'], ['Time to peak', R.st.tApex.toFixed(1), 's']], verdict, body, drill };
  }
  if (zone === 'curve') {
    const yd = U.n(Math.abs(R.st.curve)), tips = advise(R, hand, clubKey, U), tip = tips.find(x => /slice|hook|fade|draw|Keep/i.test(x.h)) || tips[0];
    const verdict = R.shape === 'Straight' ? 'Straight flight' : `${R.shape}, ${yd} ${U.long}`;
    const body = R.shape === 'Straight' ? 'Barely any curve: face and path were nearly matched at impact.' : `The ball curved ${yd} ${U.long} to the ${R.st.curve > 0 ? 'right' : 'left'}. Curve comes from the clubface pointing a different way to your swing path. ${tip.p}`;
    return { title: 'Shape', figures: [['Shape', R.shape, ''], ['Curve', yd, U.short], ['Start', Math.abs(Math.round(R.start)) + '°', '']], verdict, body: R.shape === 'Straight' ? body : body.replace(/\s+$/, ''), drill: tip.d };
  }
  /* landing */
  const steep = R.st.land > t.land + 7, shallow = R.st.land < t.land - 7;
  let verdict = steep ? 'Landing steep' : shallow ? 'Landing shallow' : 'Lands well', body = `Carry ${U.n(R.carry)} ${U.long}, landing at ${Math.round(R.st.land)}° after ${R.st.hang.toFixed(1)} s in the air. Tour players land a ${clubName} at about ${t.land}°.`, drill = '';
  if (steep) body += drv ? ' A steep landing stops quickly, so you lose roll off the tee.' : ' A steep landing holds greens well.';
  else if (shallow) body += drv ? ' A shallow landing adds roll on firm fairways.' : ' A shallow landing makes it harder to stop on greens.';
  body += ` Expect about ${U.n(R.total)} ${U.long} with roll on a normal fairway.`;
  if (steep && drv) drill = 'Lower spin is the fix: hit up on it with the ball forward.';
  return { title: 'Landing', figures: [['Carry', U.n(R.carry), U.short], ['Total', U.n(R.total), U.short], ['Land angle', Math.round(R.st.land) + '°', ''], ['Hang time', R.st.hang.toFixed(1), 's']], verdict, body, drill };
}

export const clubLabel = k => ({ driver: 'Driver', wood: 'Fairway wood', hybrid: 'Hybrid', iron: 'Iron' }[k] || k);
export const clubShort = k => ({ driver: 'Driver', wood: 'Wood', hybrid: 'Hybrid', iron: 'Iron' }[k] || k);
export { CLUBS };
