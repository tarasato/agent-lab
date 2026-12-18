//! Time source (owner: core). Every timer and every `Date.now()` in the port goes through a [`Clock`],
//! so the L2 parity harness can drive Rust and Node with the same virtual time
//! (`advance <ms>` lines on stdin, see parity/fake-clock.mjs).

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub type BoxFuture = Pin<Box<dyn Future<Output = ()> + Send + 'static>>;

/// `Date.now()` + `setTimeout` / `setInterval`.
pub trait Clock: Send + Sync + 'static {
    /// Milliseconds since the Unix epoch (`Date.now()`: whole ms on the real clock).
    fn now_ms(&self) -> f64;
    /// Resolves once `ms` milliseconds of this clock have passed.
    fn sleep(&self, ms: f64) -> BoxFuture;
    /// Resolves once the clock reads `deadline_ms` (absolute). Use it for schedules computed from a
    /// fixed start (demo rounds), so repeated relative sleeps cannot drift by float rounding.
    fn sleep_until(&self, deadline_ms: f64) -> BoxFuture {
        self.sleep(deadline_ms - self.now_ms())
    }
}

pub type SharedClock = Arc<dyn Clock>;

/// `setInterval(f, ms)` on a clock: the returned future runs forever (drop / abort the task to stop).
pub async fn every<F: FnMut() + Send>(clock: SharedClock, ms: f64, mut f: F) {
    loop {
        clock.sleep(ms).await;
        f();
    }
}

/// Wall clock (whole milliseconds, as `Date.now()`).
#[derive(Clone, Copy, Debug, Default)]
pub struct RealClock;

impl Clock for RealClock {
    fn now_ms(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
    }
    fn sleep(&self, ms: f64) -> BoxFuture {
        let d = Duration::from_micros((ms.max(0.0) * 1000.0) as u64);
        Box::pin(tokio::time::sleep(d))
    }
}

/// Environment variable that pins the start of every [`VirtualClock`] (epoch ms). The parity harness
/// sets it for the Node and the Rust server alike, so both start at the same virtual instant.
pub const EPOCH_ENV: &str = "AGENT_LAB_TEST_EPOCH";

/// Async hook awaited after each fired timer in [`VirtualClock::run_for`] (e.g. a ping through
/// the lab actor's queue, so everything the timer caused is applied before the next one fires).
pub type SettleFn = Arc<dyn Fn() -> BoxFuture + Send + Sync>;

/// Real time [`VirtualClock::run_for`] gives a woken task that does not re-arm a timer.
const SETTLE_REAL: Duration = Duration::from_millis(2);

/// Total order key for f64 deadlines (finite, non-NaN by construction).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Deadline(f64);
impl Eq for Deadline {}
impl PartialOrd for Deadline {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Deadline {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&o.0)
    }
}

struct Pending {
    tx: tokio::sync::oneshot::Sender<()>,
    /// set by the sleeping future once it has observed the wake-up
    seen: Arc<AtomicBool>,
}

#[derive(Default)]
struct Timers {
    seq: u64,
    /// (deadline, creation order) → sleeper: Node's order (by deadline, then creation)
    list: BTreeMap<(Deadline, u64), Pending>,
}

/// Virtual clock for `--test-clock`: time only moves when [`VirtualClock::advance`] /
/// [`VirtualClock::run_for`] is called (the binary reads `advance <ms>` lines from stdin).
///
/// A sleep registers its timer when `sleep()` is *called* (that is its creation order) with
/// deadline `now + ms` (no Node-style "< 1 ms → 1 ms" coercion: a deadline that is already due
/// resolves at once). Advancing fires due timers one at a time, in (deadline, creation) order,
/// with `now` set to each timer's deadline while it fires; intervals re-armed inside the window
/// fire again in the same call. `now` ends at the window end.
pub struct VirtualClock {
    now_bits: AtomicU64,
    timers: Mutex<Timers>,
    settle: Mutex<Option<SettleFn>>,
}

impl std::fmt::Debug for VirtualClock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VirtualClock").field("now", &self.now_ms()).field("pending", &self.pending()).finish()
    }
}

impl VirtualClock {
    /// A clock reading `start_ms` (or `$AGENT_LAB_TEST_EPOCH` when that is set to a number).
    pub fn new(start_ms: f64) -> Arc<Self> {
        let start = std::env::var(EPOCH_ENV).ok().and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(start_ms);
        Self::at(start)
    }
    /// A clock reading exactly `start_ms` (ignores the environment).
    pub fn at(start_ms: f64) -> Arc<Self> {
        Arc::new(Self {
            now_bits: AtomicU64::new(start_ms.to_bits()),
            timers: Mutex::new(Timers::default()),
            settle: Mutex::new(None),
        })
    }
    fn set_now(&self, t: f64) {
        self.now_bits.store(t.to_bits(), Ordering::SeqCst);
    }
    /// Number of sleepers not fired yet.
    pub fn pending(&self) -> usize {
        self.timers.lock().unwrap().list.len()
    }
    /// Deadline of the next timer, if any.
    pub fn next_deadline(&self) -> Option<f64> {
        self.timers.lock().unwrap().list.keys().next().map(|(d, _)| d.0)
    }
    /// Install the hook [`run_for`](Self::run_for) awaits after each fired timer.
    pub fn set_settle(&self, f: SettleFn) {
        *self.settle.lock().unwrap() = Some(f);
    }
    /// Pop the next timer due at or before `until` (dropped sleepers are skipped).
    fn pop_due(&self, until: f64) -> Option<(f64, Pending)> {
        let mut t = self.timers.lock().unwrap();
        loop {
            let (&key, _) = t.list.iter().next()?;
            if key.0 .0 > until {
                return None;
            }
            let p = t.list.remove(&key).unwrap();
            if p.tx.is_closed() {
                continue; // the sleeping future was dropped (cleared timer)
            }
            return Some((key.0 .0, p));
        }
    }
    /// Move time forward by `ms`, waking every due sleeper in (deadline, creation) order without
    /// waiting for the woken tasks (sync; use [`run_for`](Self::run_for) inside a runtime).
    pub fn advance(&self, ms: f64) {
        let target = self.now_ms() + ms.max(0.0);
        while let Some((d, p)) = self.pop_due(target) {
            self.set_now(d.max(self.now_ms()));
            let _ = p.tx.send(());
        }
        self.set_now(target);
    }
    /// Move time forward by `ms`, firing due timers one at a time and letting each woken task run
    /// (until it awaits again) plus the settle hook before the next timer fires.
    pub async fn run_for(&self, ms: f64) {
        let target = self.now_ms() + ms.max(0.0);
        while let Some((d, p)) = self.pop_due(target) {
            self.set_now(d.max(self.now_ms()));
            let seen = p.seen.clone();
            let seq0 = self.timers.lock().unwrap().seq;
            if p.tx.send(()).is_ok() {
                // wait until the sleeper has observed the wake (bounded: it may be dropped meanwhile)
                for i in 0..10_000u32 {
                    if seen.load(Ordering::SeqCst) {
                        break;
                    }
                    if i < 100 {
                        tokio::task::yield_now().await;
                    } else {
                        tokio::time::sleep(Duration::from_micros(50)).await;
                    }
                }
                // the woken task now runs until its next await; an interval re-arms right away.
                // Wait for a new timer, or at most SETTLE_REAL of real time for a one-shot.
                let t0 = std::time::Instant::now();
                loop {
                    tokio::task::yield_now().await;
                    if self.timers.lock().unwrap().seq != seq0 || t0.elapsed() >= SETTLE_REAL {
                        break;
                    }
                    if t0.elapsed() > Duration::from_micros(200) {
                        tokio::time::sleep(Duration::from_micros(100)).await;
                    }
                }
                let hook = self.settle.lock().unwrap().clone();
                if let Some(h) = hook {
                    h().await;
                }
            }
        }
        self.set_now(target);
    }
    fn register(&self, deadline: f64) -> BoxFuture {
        if deadline <= self.now_ms() {
            return Box::pin(std::future::ready(()));
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let seen = Arc::new(AtomicBool::new(false));
        {
            let mut t = self.timers.lock().unwrap();
            t.seq += 1;
            let seq = t.seq;
            t.list.insert((Deadline(deadline), seq), Pending { tx, seen: seen.clone() });
        }
        Box::pin(async move {
            if rx.await.is_ok() {
                seen.store(true, Ordering::SeqCst);
            } else {
                // clock gone: never fire
                std::future::pending::<()>().await;
            }
        })
    }
}

impl Clock for VirtualClock {
    fn now_ms(&self) -> f64 {
        f64::from_bits(self.now_bits.load(Ordering::SeqCst))
    }
    fn sleep(&self, ms: f64) -> BoxFuture {
        let ms = if ms.is_nan() { 0.0 } else { ms.max(0.0) };
        self.register(self.now_ms() + ms)
    }
    fn sleep_until(&self, deadline_ms: f64) -> BoxFuture {
        self.register(if deadline_ms.is_nan() { self.now_ms() } else { deadline_ms })
    }
}

/// Read clock commands from stdin and drive `clock` (used by `--test-clock`). Returns at EOF.
///
/// - `advance <ms>`: [`VirtualClock::run_for`], then prints `clock <now>` on stdout (the harness
///   waits for that line before it looks at the server again).
/// - `now`: prints `clock <now>`.
///
/// Anything else is ignored.
pub async fn drive_from_stdin(clock: Arc<VirtualClock>) {
    use std::io::Write;
    use tokio::io::AsyncBufReadExt;
    let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(l)) = lines.next_line().await {
        let l = l.trim();
        if let Some(ms) = l.strip_prefix("advance ").and_then(|x| x.trim().parse::<f64>().ok()) {
            clock.run_for(ms).await;
        } else if l != "now" {
            continue;
        }
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "clock {}", crate::js::js_number(clock.now_ms()));
        let _ = out.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;

    #[tokio::test]
    async fn virtual_sleep_waits_for_advance() {
        let c = VirtualClock::at(1000.0);
        let s = c.sleep(500.0);
        let h = tokio::spawn(s);
        c.advance(499.0);
        tokio::task::yield_now().await;
        assert!(!h.is_finished());
        c.advance(1.0);
        h.await.unwrap();
        assert_eq!(c.now_ms(), 1500.0);
    }

    /// Spawn a task that sleeps `ms`, then logs `name` with the clock reading.
    fn timer(c: &Arc<VirtualClock>, log: &Arc<StdMutex<Vec<String>>>, name: &str, ms: f64) {
        let (c2, log, name) = (c.clone(), log.clone(), name.to_string());
        let fut = c.sleep(ms); // created now: this is its creation order
        tokio::spawn(async move {
            fut.await;
            log.lock().unwrap().push(format!("{name}@{}", c2.now_ms()));
        });
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn same_deadline_fires_in_creation_order() {
        let c = VirtualClock::at(0.0);
        let log = Arc::new(StdMutex::new(Vec::new()));
        timer(&c, &log, "b", 100.0);
        timer(&c, &log, "a", 50.0);
        timer(&c, &log, "c", 100.0);
        timer(&c, &log, "d", 100.0);
        timer(&c, &log, "late", 101.0);
        c.run_for(100.0).await;
        assert_eq!(*log.lock().unwrap(), vec!["a@50", "b@100", "c@100", "d@100"]);
        assert_eq!(c.now_ms(), 100.0);
        assert_eq!(c.pending(), 1);
        c.run_for(1.0).await;
        assert_eq!(log.lock().unwrap().last().unwrap(), "late@101");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn interval_rearmed_inside_one_advance() {
        let c = VirtualClock::at(0.0);
        let log = Arc::new(StdMutex::new(Vec::new()));
        let (l2, c2) = (log.clone(), c.clone());
        let sc: SharedClock = c.clone();
        let h = tokio::spawn(every(sc, 1000.0, move || l2.lock().unwrap().push(format!("tick@{}", c2.now_ms()))));
        tokio::task::yield_now().await; // let `every` arm its first timer
        while c.pending() == 0 {
            tokio::task::yield_now().await;
        }
        timer(&c, &log, "t2500", 2500.0);
        c.run_for(3500.0).await;
        assert_eq!(*log.lock().unwrap(), vec!["tick@1000", "tick@2000", "t2500@2500", "tick@3000"]);
        assert_eq!(c.now_ms(), 3500.0);
        h.abort();
    }

    #[tokio::test]
    async fn dropped_sleep_is_skipped_and_due_sleep_is_ready() {
        let c = VirtualClock::at(10.0);
        drop(c.sleep(5.0));
        assert_eq!(c.pending(), 1);
        c.advance(10.0);
        assert_eq!(c.pending(), 0);
        c.sleep(0.0).await; // already due: ready at once
        c.sleep_until(3.0).await;
        assert_eq!(c.next_deadline(), None);
        let f = c.sleep_until(25.5);
        assert_eq!(c.next_deadline(), Some(25.5));
        c.advance(5.5);
        f.await;
    }
}
