// L2 parity (owner: core): virtual clock for the Node reference server. Preload it with
//   node --import ./parity/fake-clock.mjs parity/node-server.mjs ...
// Date.now, setTimeout, setInterval, clearTimeout and clearInterval run on virtual time that only
// moves when a line `advance <ms>` arrives on stdin. Same protocol and rules as the Rust
// `--test-clock` (rust/src/clock.rs), so both servers see the same instants:
// - start: $AGENT_LAB_TEST_EPOCH (ms) when set, else the real clock at load
// - a timer is created when setTimeout / setInterval is called; deadline = now + delay, with
//   Node's coercion (delay < 1, > 2^31-1 or NaN → 1)
// - `advance <ms>`: fire every timer due within (now, now + ms] one at a time, by deadline then
//   creation order; while one fires Date.now() reads its deadline; an interval re-arms at
//   deadline + repeat and fires again inside the same window; then now = now + ms
// - after each fired timer the event loop gets a real turn (setImmediate) so the I/O it started
//   (SSE writes) goes out before the next timer
// - after each command the clock prints `clock <now>` on stdout (`now` prints it without moving)
// setImmediate / process.nextTick / Node-internal timers (sockets, http) stay real.

const real = { setTimeout: globalThis.setTimeout, setImmediate: globalThis.setImmediate };
const TIMEOUT_MAX = 2 ** 31 - 1;
let now = Number(process.env.AGENT_LAB_TEST_EPOCH);
if (!Number.isFinite(now)) now = Date.now();
let seq = 0;
const timers = new Set();

class FakeTimer {
  constructor(fn, delay, args, repeat) {
    let d = Number(delay);
    if (!(d >= 1 && d <= TIMEOUT_MAX)) d = 1;
    this._fn = fn;
    this._args = args;
    this._delay = d;
    this._repeat = repeat ? d : null;
    this._arm();
  }
  _arm() {
    this._deadline = now + this._delay;
    this._seq = seq++;
    this._live = true;
    timers.add(this);
  }
  ref() { return this; }
  unref() { return this; }
  hasRef() { return true; }
  refresh() { if (this._live) { timers.delete(this); this._arm(); } return this; }
  close() { clear(this); return this; }
  [Symbol.toPrimitive]() { return this._seq; }
}

function clear(t) {
  if (t && t instanceof FakeTimer) { t._live = false; timers.delete(t); }
}

Date.now = () => now;
globalThis.setTimeout = (fn, delay, ...args) => new FakeTimer(fn, delay, args, false);
globalThis.setInterval = (fn, delay, ...args) => new FakeTimer(fn, delay, args, true);
globalThis.clearTimeout = clear;
globalThis.clearInterval = clear;

function nextDue(until) {
  let best = null;
  for (const t of timers) if (t._deadline <= until && (!best || t._deadline < best._deadline || (t._deadline === best._deadline && t._seq < best._seq))) best = t;
  return best;
}

const turn = () => new Promise((r) => real.setImmediate(r));

async function advance(ms) {
  const target = now + Math.max(0, Number(ms) || 0);
  for (let t = nextDue(target); t; t = nextDue(target)) {
    timers.delete(t);
    now = Math.max(now, t._deadline);
    if (t._repeat === null) t._live = false;
    try { t._fn(...t._args); } catch (e) { process.stderr.write(`fake-clock: timer threw: ${e && e.stack || e}\n`); }
    // Node re-arms an interval after its callback (unless the callback cleared it): next = now + repeat
    if (t._repeat !== null && t._live) t._arm();
    await turn();
    await turn();
  }
  now = target;
}

let chain = Promise.resolve();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    const m = /^advance\s+(\S+)$/.exec(line);
    if (!m && line !== 'now') continue;
    chain = chain.then(async () => {
      if (m) await advance(Number(m[1]));
      process.stdout.write(`clock ${now}\n`);
    });
  }
});
process.stdin.on('error', () => {});

export const fakeClock = { now: () => now, advance, pending: () => timers.size };
void real;
