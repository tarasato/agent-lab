//! demo::schedule / round_ms / start_demo (owner: demo).

use agent_lab::clock::{Clock, SharedClock, VirtualClock};
use agent_lab::demo::{round_ms, schedule, start_demo};
use agent_lab::js::stringify;
use serde_json::Value;
use std::sync::{Arc, Mutex};

const T0: f64 = 1_700_000_000_123.0;

#[test]
fn schedule_is_deterministic() {
    for sc in ["default", "swarm"] {
        let a = schedule(sc, 1, T0);
        assert!(!a.is_empty());
        assert_eq!(stringify(&a), stringify(&schedule(sc, 1, T0)), "{sc}");
        // offsets ascend, ts = t0 + offset, no empty batches
        for w in a.windows(2) {
            assert!(w[1].0 >= w[0].0);
        }
        for (off, evs) in &a {
            assert!(!evs.is_empty());
            for e in evs {
                assert_eq!(e["ts"].as_f64().unwrap(), T0 + off);
                assert_eq!(e["sid"], "demo-session-1");
            }
        }
    }
}

#[test]
fn round_ms_and_unknown_scenario() {
    assert_eq!(round_ms("default"), 64_000.0);
    assert_eq!(round_ms("swarm"), 118_000.0);
    assert_eq!(round_ms("nope"), 64_000.0);
    assert_eq!(stringify(&schedule("nope", 1, T0)), stringify(&schedule("default", 1, T0)));
}

#[test]
fn ticks_and_first_events() {
    let s = schedule("default", 1, T0);
    // 300 ms tick + every 2 s below lastSec (60): 1 + 29
    let ticks: Vec<f64> =
        s.iter().filter(|(_, evs)| evs.len() == 2 && evs[0]["type"] == "usage").map(|(o, _)| *o).collect();
    assert_eq!(ticks.len(), 30);
    assert_eq!(ticks[0], 300.0);
    assert_eq!(ticks[1], 2000.0);
    assert_eq!(*ticks.last().unwrap(), 58_000.0);
    // first emit is the session step at 0.0 s, which Node's setTimeout fires after 1 ms
    assert_eq!(s[0].0, 1.0);
    assert_eq!(
        stringify(&s[0].1),
        format!(r#"[{{"ts":{},"sid":"demo-session-1","aid":"main","type":"session","cwd":"demo-app"}}]"#, T0 + 1.0)
    );
    // the 300 ms tick, key order as Node builds it
    let el = 0.3;
    assert_eq!(s[1].0, 300.0);
    let tick = &s[1].1;
    assert_eq!(
        stringify(&tick[0]),
        format!(
            r#"{{"ts":{},"sid":"demo-session-1","aid":"main","type":"usage","tokens":{{"ctx":42270,"outDelta":120}},"model":"claude-opus-5-5","branch":"feat/demo-lab"}}"#,
            T0 + 300.0
        )
    );
    let sl = &tick[1]["sl"];
    let keys: Vec<&str> = sl.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        [
            "folder",
            "model",
            "effort",
            "ctxPct",
            "ctxUsed",
            "ctxSize",
            "five",
            "seven",
            "cost",
            "durationMs",
            "added",
            "removed"
        ]
    );
    assert_eq!(sl["five"]["pct"].as_f64().unwrap(), 31.0 + el / 6.0);
    assert_eq!(sl["five"]["resets"].as_f64().unwrap(), (T0 / 1000.0).floor() + 7200.0 + 1020.0);
    // tie at 30 s: the tick (created first) fires before the script step
    let at30: Vec<&Vec<Value>> = s.iter().filter(|(o, _)| *o == 30_000.0).map(|(_, e)| e).collect();
    assert_eq!(at30[0][0]["type"], "usage");
    assert_eq!(at30[1][0]["summary"], "git status");
    // tool_end carries the last summary and station
    let end = s.iter().find(|(o, _)| *o == 4_500.0).unwrap();
    assert_eq!(end.1[0]["summary"], "README.md");
    assert_eq!(end.1[0]["station"], "microscope");
    // script order is time order (27.0 a1 agent_stop after 25.8, before 28.0)
    let pos = |sec: f64| s.iter().position(|(o, _)| *o == sec * 1000.0).unwrap();
    assert!(pos(25.8) < pos(27.0) && pos(27.0) < pos(28.0));
}

#[test]
fn round_two_sid_and_loop_summary() {
    let r1 = schedule("default", 1, T0);
    let r2 = schedule("default", 2, T0 + 64_000.0);
    assert_eq!(r1.len(), r2.len());
    assert!(r1[0].1[0].get("summary").is_none());
    assert_eq!(r2[0].1[0]["summary"], "loop");
    assert_eq!(
        stringify(&r2[0].1),
        format!(
            r#"[{{"ts":{},"sid":"demo-session-2","aid":"main","type":"session","cwd":"demo-app","summary":"loop"}}]"#,
            T0 + 64_001.0
        )
    );
    for (_, evs) in &r2 {
        for e in evs {
            assert_eq!(e["sid"], "demo-session-2");
        }
    }
    let sw = schedule("swarm", 3, T0);
    assert_eq!(sw[0].1[0]["summary"], "loop");
    assert_eq!(sw[0].1[0]["sid"], "demo-session-3");
}

type Batches = Arc<Mutex<Vec<Vec<Value>>>>;

async fn run_until(vc: &Arc<VirtualClock>, until: f64) {
    while vc.now_ms() < until {
        vc.advance(250.0);
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    }
}

fn expected(scenario: &str, upto_ms: f64) -> Vec<Vec<Value>> {
    let len = round_ms(scenario);
    let mut out: Vec<Vec<Value>> = schedule(scenario, 1, T0).into_iter().map(|(_, e)| e).collect();
    out.extend(schedule(scenario, 2, T0 + len).into_iter().filter(|(o, _)| len + o <= upto_ms).map(|(_, e)| e));
    out
}

#[tokio::test(flavor = "current_thread")]
async fn start_demo_on_virtual_clock_matches_schedule() {
    let vc = VirtualClock::new(T0);
    let clock: SharedClock = vc.clone();
    let got: Batches = Arc::default();
    let sink = got.clone();
    let mut h = start_demo("default", clock, move |evs| sink.lock().unwrap().push(evs));
    let upto = 1.5 * round_ms("default");
    run_until(&vc, T0 + upto).await;
    let want = expected("default", upto);
    assert_eq!(stringify(&*got.lock().unwrap()), stringify(&want));

    // stop(): nothing more arrives
    h.stop();
    let n = got.lock().unwrap().len();
    run_until(&vc, T0 + upto + 10_000.0).await;
    assert_eq!(got.lock().unwrap().len(), n);
}

#[tokio::test(flavor = "current_thread")]
async fn start_demo_unknown_scenario_and_stop_on_drop() {
    let vc = VirtualClock::new(T0);
    let got: Batches = Arc::default();
    let sink = got.clone();
    let h = start_demo("bogus", vc.clone(), move |evs| sink.lock().unwrap().push(evs));
    run_until(&vc, T0 + 5_000.0).await;
    let want: Vec<Vec<Value>> =
        schedule("default", 1, T0).into_iter().filter(|(o, _)| *o <= 5_000.0).map(|(_, e)| e).collect();
    assert_eq!(stringify(&*got.lock().unwrap()), stringify(&want));
    drop(h);
    let n = got.lock().unwrap().len();
    run_until(&vc, T0 + 20_000.0).await;
    assert_eq!(got.lock().unwrap().len(), n);
}

#[tokio::test(flavor = "current_thread")]
async fn start_demo_survives_clock_jumps() {
    // one big jump past a whole round: overdue timers fire in order, round 2 keeps its own t0
    let vc = VirtualClock::new(T0);
    let got: Batches = Arc::default();
    let sink = got.clone();
    let _h = start_demo("default", vc.clone(), move |evs| sink.lock().unwrap().push(evs));
    tokio::task::yield_now().await;
    vc.advance(70_000.0);
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
    assert_eq!(stringify(&*got.lock().unwrap()), stringify(&expected("default", 70_000.0)));
}
