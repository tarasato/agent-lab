//! Port of test/demo.test.mjs (owner: demo): script and station invariants.

use agent_lab::demo::{default_script, station_of, swarm_script, Step};
use serde_json::json;

#[test]
fn classic_demo_script_is_unchanged() {
    let s = default_script();
    assert_eq!(s.len(), 65);
    assert_eq!(
        s[0],
        Step { sec: 0.0, aid: "main".into(), kind: "session".into(), extra: json!({ "cwd": "demo-app" }) }
    );
    assert_eq!(s[64], Step { sec: 60.0, aid: "main".into(), kind: "session_end".into(), extra: json!({}) });
}

#[test]
fn swarm_script_deterministic_sorted_phased_peaks() {
    let s = swarm_script();
    assert_eq!(swarm_script(), s, "deterministic");
    for i in 1..s.len() {
        assert!(s[i].sec >= s[i - 1].sec, "sorted at {i}");
    }
    let starts: Vec<&Step> = s.iter().filter(|e| e.kind == "agent_start").collect();
    assert!(starts.len() >= 25);
    assert!(starts
        .iter()
        .all(|e| ["phase", "batch", "label"].iter().all(|k| e.extra[k].as_str().is_some_and(|v| !v.is_empty()))));
    let mut phases: Vec<&str> = Vec::new();
    for e in &starts {
        let p = e.extra["phase"].as_str().unwrap();
        if !phases.contains(&p) {
            phases.push(p);
        }
    }
    assert_eq!(phases, ["Implement", "Review", "Fix", "Verify"]);
    let (mut cur, mut peak) = (0i32, 0i32);
    for e in &s {
        if e.kind == "agent_start" {
            cur += 1;
        }
        if e.kind == "agent_stop" {
            cur -= 1;
        }
        peak = peak.max(cur);
    }
    assert!((25..=40).contains(&peak), "peak {peak}");
    assert_eq!(cur, 0, "everyone leaves before the loop restarts");
}

#[test]
fn swarm_script_rounds_to_centiseconds() {
    for e in swarm_script() {
        assert_eq!((e.sec * 100.0).round() / 100.0, e.sec, "{e:?}");
    }
    // spot checks against the Node table
    let s = swarm_script();
    assert_eq!(s.last().unwrap().sec, 114.0);
    assert!(s.iter().any(|e| e.sec == 8.25 && e.aid == "i2" && e.kind == "agent_start"));
}

#[test]
fn station_of_matches_demo_table() {
    assert_eq!(station_of("Read", ""), "microscope");
    assert_eq!(station_of("Workflow", "x"), "summon");
    assert_eq!(station_of("SendMessage", ""), "talk");
    assert_eq!(station_of("TodoWrite", "todo"), "console");
    assert_eq!(station_of("Unknown", ""), "console");
    assert_eq!(station_of("mcp__chat__reply", "chat:reply"), "tube");
    assert_eq!(station_of("Bash", "git push"), "rocket");
    assert_eq!(station_of("Bash", "deploy it"), "rocket");
    assert_eq!(station_of("Bash", "npm test"), "centrifuge");
    assert_eq!(station_of("Bash", "cargo build"), "centrifuge");
    assert_eq!(station_of("Bash", "ls"), "flask");
    assert_eq!(station_of("Bash", ""), "flask");
    assert_eq!(station_of("", "x"), "");
}

/// The demo's own station table must agree with the live mapping for the tools the scripts use
/// (Bash goes by the summary in the demo and by the command in mapping, so it is skipped; Workflow
/// is 'summon' in lib/demo.mjs but 'console' in lib/mapping.mjs, a difference the Node spec has too).
#[test]
fn station_of_agrees_with_mapping() {
    for e in default_script().iter().chain(swarm_script().iter()) {
        let Some(tool) = e.extra["tool"].as_str() else { continue };
        if tool == "Bash" || tool == "Workflow" {
            continue;
        }
        assert_eq!(station_of(tool, ""), agent_lab::mapping::station_for(tool, &json!({})), "{tool}");
    }
}

#[test]
fn swarm_agent_start_survives_sanitize() {
    let s = swarm_script();
    let first = s.iter().find(|e| e.kind == "agent_start").unwrap();
    let mut raw = json!({ "type": "agent_start", "sid": "demo" });
    for (k, v) in first.extra.as_object().unwrap() {
        raw[k] = v.clone();
    }
    raw["aid"] = json!(first.aid);
    let ev = agent_lab::mapping::sanitize(&raw, 0.0).expect("sanitized");
    let v = serde_json::to_value(&ev).unwrap();
    assert_eq!((v["phase"].as_str(), v["batch"].as_str()), (Some("Implement"), Some("wf_demo1")));
}
