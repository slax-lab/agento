// Leading + trailing throttle: the first call of a burst runs immediately, later
// calls inside the window coalesce into one trailing run. The state can live on
// a caller-owned object so `clearTimeout(state.timer)` cancels the trailing run.
export type ThrottleState = { timer?: ReturnType<typeof setTimeout>; last: number };
export function leadingThrottle(fn: () => void, ms = 40, now: () => number = Date.now, state: ThrottleState = { last: 0 }) {
  return () => {
    if (state.timer) return;
    const elapsed = now() - state.last;
    if (elapsed >= ms) { state.last = now(); fn(); return; }
    state.timer = setTimeout(() => { state.timer = undefined; state.last = now(); fn(); }, ms - elapsed);
  };
}
