//! Time source (owner: core). Every timer and every `Date.now()` in the port goes through a [`Clock`],
//! so the L2 parity harness can drive Rust and Node with the same virtual time
//! (`advance <ms>` lines on stdin, see parity/fake-clock.mjs).

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub type BoxFuture = Pin<Box<dyn Future<Output = ()> + Send + 'static>>;

/// `Date.now()` + `setTimeout` / `setInterval`.
pub trait Clock: Send + Sync + 'static {
    /// Milliseconds since the Unix epoch (`Date.now()`: whole ms on the real clock).
    fn now_ms(&self) -> f64;
    /// Resolves once `ms` milliseconds of this clock have passed.
    fn sleep(&self, ms: f64) -> BoxFuture;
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

/// Virtual clock for `--test-clock`: time only moves when [`VirtualClock::advance`] is called
/// (the binary reads `advance <ms>` lines from stdin and calls it).
/// TODO(core): fire due timers in (deadline, creation order) like Node's timer lists, one at a time,
/// letting the actor settle between them; the stub wakes every sleeper whose deadline passed.
#[derive(Debug)]
pub struct VirtualClock {
    now_bits: AtomicU64,
    tick: tokio::sync::watch::Sender<f64>,
}

impl VirtualClock {
    pub fn new(start_ms: f64) -> Arc<Self> {
        let (tick, _) = tokio::sync::watch::channel(start_ms);
        Arc::new(Self { now_bits: AtomicU64::new(start_ms.to_bits()), tick })
    }
    /// Move time forward by `ms`.
    pub fn advance(&self, ms: f64) {
        let now = self.now_ms() + ms.max(0.0);
        self.now_bits.store(now.to_bits(), Ordering::SeqCst);
        self.tick.send_replace(now);
    }
}

impl Clock for VirtualClock {
    fn now_ms(&self) -> f64 {
        f64::from_bits(self.now_bits.load(Ordering::SeqCst))
    }
    fn sleep(&self, ms: f64) -> BoxFuture {
        let due = self.now_ms() + ms.max(0.0);
        let mut rx = self.tick.subscribe();
        Box::pin(async move {
            let _ = rx.wait_for(|now| *now >= due).await;
        })
    }
}

/// Read `advance <ms>` lines from stdin and drive `clock` (used by `--test-clock`). Returns at EOF.
pub async fn drive_from_stdin(clock: Arc<VirtualClock>) {
    use tokio::io::AsyncBufReadExt;
    let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(l)) = lines.next_line().await {
        if let Some(ms) = l.trim().strip_prefix("advance ").and_then(|x| x.trim().parse::<f64>().ok()) {
            clock.advance(ms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn virtual_sleep_waits_for_advance() {
        let c = VirtualClock::new(1000.0);
        let s = c.sleep(500.0);
        let h = tokio::spawn(s);
        c.advance(499.0);
        tokio::task::yield_now().await;
        assert!(!h.is_finished());
        c.advance(1.0);
        h.await.unwrap();
        assert_eq!(c.now_ms(), 1500.0);
    }
}
