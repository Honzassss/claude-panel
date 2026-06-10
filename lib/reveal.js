'use strict';
/*
 * reveal.js — pure decision for the hot-corner watcher. No timers, no side effects.
 * main.js owns `prevInCorner` + the hide timer and just applies the returned action.
 * Keeping this pure makes the (otherwise fiddly) reveal logic unit-testable.
 *
 * Modes:
 *   sticky = true   → corner is a TOGGLE: enter corner to open (and keep it open as a
 *                     reminder), enter corner again to close. Never auto-hides.
 *   sticky = false  → auto-hide: open while in corner / over panel, hide after a delay
 *                     once the cursor leaves.
 */

/**
 * @param {{inCorner:boolean, prevInCorner:boolean, visible:boolean, overPanel:boolean, focused:boolean, sticky:boolean}} s
 * @returns {'show'|'hideNow'|'scheduleHide'|'cancelHide'|'none'}
 */
function decide(s) {
  const engaged = !!(s.overPanel || s.focused); // actively using it -> never hide out from under
  if (s.sticky) {
    const rising = s.inCorner && !s.prevInCorner; // only act on ENTERING the corner
    if (rising) return s.visible ? 'hideNow' : 'show';
    return 'none';
  }
  // auto-hide
  if (s.inCorner || engaged) return s.visible ? 'cancelHide' : 'show';
  if (s.visible) return 'scheduleHide';
  return 'none';
}

module.exports = { decide };
