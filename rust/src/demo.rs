//! Demo mode (owner: demo). Port of lib/demo.mjs: a synthetic session replayed in a loop.
//! SCRIPT and swarmScript() are copied verbatim; [`schedule`] is the pure, testable part.

use crate::clock::SharedClock;
use serde_json::Value;

pub const SID: &str = "demo-session";
pub const LOOP_GAP_SEC: f64 = 4.0;

/// One script row: `[secondsFromStart, aid, type, extra]`.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub sec: f64,
    pub aid: String,
    pub kind: String,
    pub extra: Value,
}

/// Default SCRIPT. TODO(demo): copy the table.
pub fn default_script() -> Vec<Step> {
    Vec::new()
}

/// `swarmScript()`. TODO(demo): port.
pub fn swarm_script() -> Vec<Step> {
    Vec::new()
}

/// `stationOf(tool, summary)`.
pub fn station_of(tool: &str, summary: &str) -> String {
    let _ = (tool, summary);
    String::new()
}

/// Every emit of one round, in timer order: `(offset_ms from round start, raw events)`.
/// Includes the usage + statusline ticks (300 ms, then every 2 s up to lastSec); events carry
/// `ts = t0 + offset`, sid `demo-session-<round>`, summary 'loop' on the main `session` from round 2.
/// The next round starts at `(lastSec + LOOP_GAP_SEC) * 1000` (see [`round_ms`]).
pub fn schedule(scenario: &str, round: u32, t0: f64) -> Vec<(f64, Vec<Value>)> {
    let _ = (scenario, round, t0);
    Vec::new()
}

/// Length of one round incl. the loop gap, in ms.
pub fn round_ms(scenario: &str) -> f64 {
    let _ = scenario;
    LOOP_GAP_SEC * 1000.0
}

/// Stops a running demo when called or dropped.
pub struct StopHandle(Option<tokio::task::JoinHandle<()>>);

impl StopHandle {
    pub fn stop(&mut self) {
        if let Some(h) = self.0.take() {
            h.abort();
        }
    }
}

impl Drop for StopHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// `startDemo(emit, {scenario})`: runs [`schedule`] round after round on `clock`. Needs a tokio runtime.
pub fn start_demo(scenario: &str, clock: SharedClock, mut emit: impl FnMut(Vec<Value>) + Send + 'static) -> StopHandle {
    let scenario = scenario.to_string();
    let h = tokio::spawn(async move {
        let mut round = 1;
        loop {
            let t0 = clock.now_ms();
            let mut at = 0.0;
            for (off, evs) in schedule(&scenario, round, t0) {
                clock.sleep(off - at).await;
                at = off;
                emit(evs);
            }
            clock.sleep(round_ms(&scenario) - at).await;
            round += 1;
        }
    });
    StopHandle(Some(h))
}
