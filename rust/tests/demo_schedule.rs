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
                if e["ts"].as_f64().unwrap() < T0 {
                    assert_eq!(sc, "swarm");
                    assert!(e["sid"] == "world-cinder" || e["type"] == "background", "{e}");
                    continue;
                }
                assert_eq!(e["ts"].as_f64().unwrap(), T0 + off);
                assert!(
                    e["sid"] == "demo-session-1"
                        || (sc == "swarm" && matches!(e["sid"].as_str(), Some("world-aurora" | "world-brimstone")))
                );
            }
        }
    }
}

#[test]
fn round_ms_and_unknown_scenario() {
    assert_eq!(round_ms("default"), 64_000.0);
    assert_eq!(round_ms("swarm"), 118_000.0);
    assert_eq!(round_ms("world"), 27_000.0);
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

/// The world scenario (startWorldDemo): no ticks, a sid per row, the sleeper plays once and is
/// stamped 15 minutes back, xmsg keys carry the round.
#[test]
fn world_schedule_sids_sleeper_and_round_keys() {
    let r1 = schedule("world", 1, T0);
    assert_eq!(stringify(&r1), stringify(&schedule("world", 1, T0)), "deterministic");
    assert!(r1.iter().all(|(_, evs)| evs.len() == 1), "one event per timer, no ticks");
    assert!(r1.iter().all(|(_, evs)| evs[0]["type"] != "usage" && evs[0]["type"] != "statusline"));
    for w in r1.windows(2) {
        assert!(w[1].0 >= w[0].0);
    }
    // first emit: Cinder's session at +1 ms, 15 minutes back, `old` stripped
    assert_eq!(r1[0].0, 1.0);
    assert_eq!(
        stringify(&r1[0].1),
        format!(
            r#"[{{"ts":{},"sid":"world-cinder","aid":"main","type":"session","cwd":"cinder-docs"}}]"#,
            T0 + 1.0 - 900_000.0
        )
    );
    assert!(!stringify(&r1).contains("\"old\""));
    // Cinder's Read ends with its summary and station
    let end = r1.iter().find(|(_, e)| e[0]["sid"] == "world-cinder" && e[0]["type"] == "tool_end").unwrap();
    assert_eq!(end.0, 300.0);
    assert_eq!((end.1[0]["summary"].as_str(), end.1[0]["station"].as_str()), (Some("GUIDE.md"), Some("microscope")));
    assert_eq!(end.1[0]["ts"].as_f64().unwrap(), T0 + 300.0 - 900_000.0 + 300.0);
    // busy countries are stamped now
    let send = r1.iter().find(|(o, _)| *o == 8_000.0).unwrap();
    assert_eq!(send.1[0]["ts"].as_f64().unwrap(), T0 + 8_000.0);
    assert_eq!(send.1[0]["station"], "talk");
    // xmsg keys by round
    let ks = |r: &[(f64, Vec<Value>)]| -> Vec<String> {
        r.iter().filter(|(_, e)| e[0]["type"] == "xmsg").map(|(_, e)| e[0]["k"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(ks(&r1), ["x1-r1", "x2-r1", "x3-r1", "x4-r1"]);
    // round 2: the sleeper does not wake again, what runs all the time does not start again; same busy rows
    let r2 = schedule("world", 2, T0 + 27_000.0);
    assert_eq!(ks(&r2), ["x1-r2", "x2-r2", "x3-r2", "x4-r2"]);
    assert!(r2.iter().all(|(_, e)| e[0]["sid"] != "world-cinder"));
    let old = r1.iter().filter(|(_, e)| e[0]["ts"].as_f64().unwrap() < T0).count();
    assert_eq!(r1.len() - old, r2.len());
    // the jobs of a round are new ones, that print something now; the watch is still the same
    let jobs = |r: &[(f64, Vec<Value>)], sid: &str| -> Vec<String> {
        let mut ids: Vec<_> = r
            .iter()
            .filter(|(_, e)| e[0]["sid"] == sid)
            .filter_map(|(_, e)| e[0]["bg"]["id"].as_str().map(String::from))
            .collect();
        ids.dedup();
        ids
    };
    assert_eq!(jobs(&r1, "world-brimstone"), ["deploy", "contract-r1", "deploy", "contract-r1", "deploy"]);
    assert_eq!(jobs(&r2, "world-brimstone"), ["contract-r2", "deploy", "contract-r2", "deploy"]);
    let told = r2.iter().find(|(_, e)| e[0]["bg"]["pct"] == 45).unwrap();
    assert_eq!((told.0, &told.1[0]["bg"]["said"]), (9_600.0, &told.1[0]["ts"]));
    // Bash under a still-open Agent call on Brimstone: the end carries the latest summary of that agent
    let bash_end =
        r1.iter().find(|(o, e)| *o == 5_500.0 && e[0]["sid"] == "world-brimstone" && e[0]["aid"] == "main").unwrap();
    assert_eq!(bash_end.1[0]["summary"], "Review the API");
}

#[tokio::test(flavor = "current_thread")]
async fn start_demo_world_on_virtual_clock_matches_schedule() {
    let vc = VirtualClock::new(T0);
    let got: Batches = Arc::default();
    let sink = got.clone();
    let _h = start_demo("world", vc.clone(), move |evs| sink.lock().unwrap().push(evs));
    let upto = 1.5 * round_ms("world");
    run_until(&vc, T0 + upto).await;
    assert_eq!(stringify(&*got.lock().unwrap()), stringify(&expected("world", upto)));
}
