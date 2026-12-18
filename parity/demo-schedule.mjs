// Parity helper (owner: core): reproduces lib/demo.mjs timing without touching lib/.
// Runs the real startDemo() on a private virtual timer queue (setTimeout / Date.now are swapped
// only while it runs) and records every emit of one round in timer order.
//
// schedule(scenario, round, t0) → [[offsetMs, events], ...]   (offset from the round start)
// roundMs(scenario)             → length of one round incl. the loop gap (ms)
//
// Timer order = Node's: by deadline, then creation order; a delay below 1 ms is 1 ms (Node's
// coercion: the script rows at 0.0 s fire at +1 ms). While a timer fires, Date.now() reads its
// deadline exactly (same rules as parity/fake-clock.mjs). Round N starts at t0; earlier rounds run first (from t0 - (N-1)*roundMs)
// because lib/demo.mjs keeps `lastSummary` across rounds.
import { startDemo, swarmScript, DEMO_SCRIPT } from '../lib/demo.mjs';

const LOOP_GAP_SEC = 4;

export function roundMs(scenario) {
  const script = scenario === 'swarm' ? swarmScript() : DEMO_SCRIPT;
  return (script[script.length - 1][0] + LOOP_GAP_SEC) * 1000;
}

export function schedule(scenario, round, t0) {
  const len = roundMs(scenario);
  const start = t0 - (round - 1) * len;
  const roundStart = t0;
  const roundEnd = t0 + len;
  const timers = [];
  let seq = 0;
  let now = start;
  let current = null;
  const saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now };
  const out = [];
  globalThis.setTimeout = (f, delay) => {
    const d = delay >= 1 && delay <= 2 ** 31 - 1 ? delay : 1; // Node: setTimeout(f, 0) waits 1 ms
    const t = { f, delay: d, created: now, deadline: now + d, seq: seq++, live: true };
    timers.push(t);
    return t;
  };
  globalThis.clearTimeout = (t) => { if (t) t.live = false; };
  Date.now = () => now;
  let stop = null;
  try {
    stop = startDemo((evs) => {
      if (now < roundStart || now >= roundEnd) return;
      // offset = the timer's own delay when it was armed at the round start (all of them are)
      const off = current.created === roundStart ? current.delay : current.deadline - roundStart;
      out.push([off, JSON.parse(JSON.stringify(evs))]);
    }, { scenario });
    for (;;) {
      let best = null;
      for (const t of timers) if (t.live && (!best || t.deadline < best.deadline || (t.deadline === best.deadline && t.seq < best.seq))) best = t;
      if (!best || best.deadline >= roundEnd) break;
      best.live = false;
      now = best.deadline;
      current = best;
      best.f();
    }
  } finally {
    if (stop) stop();
    globalThis.setTimeout = saved.setTimeout;
    globalThis.clearTimeout = saved.clearTimeout;
    Date.now = saved.now;
  }
  return out;
}
