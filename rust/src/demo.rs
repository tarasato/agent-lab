//! Demo mode (owner: demo). Port of lib/demo.mjs: a synthetic session replayed in a loop.
//! SCRIPT and swarmScript() are copied verbatim; [`schedule`] is the pure, testable part.

use crate::clock::SharedClock;
use crate::js::js_round;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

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

fn step(sec: f64, aid: &str, kind: &str, extra: Value) -> Step {
    Step { sec, aid: aid.to_string(), kind: kind.to_string(), extra }
}

/// Default SCRIPT (`DEMO_SCRIPT`), verbatim and in source order (not time-sorted: Node's timers sort it).
pub fn default_script() -> Vec<Step> {
    [
        (0.0, "main", "session", json!({ "cwd": "demo-app" })),
        (1.5, "main", "prompt", json!({ "source": "telegram" })),
        (2.5, "main", "tool_start", json!({ "tool": "Read", "summary": "README.md" })),
        (4.5, "main", "tool_end", json!({ "tool": "Read", "ok": true })),
        (5.0, "main", "tool_start", json!({ "tool": "Grep", "summary": "/useAuth/" })),
        (7.0, "main", "tool_end", json!({ "tool": "Grep", "ok": true })),
        (
            7.5,
            "main",
            "tool_start",
            json!({ "tool": "Agent", "summary": "Map the API routes", "spawnLabel": "Map the API routes" }),
        ),
        (8.0, "a1", "agent_start", json!({ "agentType": "Explore" })),
        (8.2, "main", "tool_end", json!({ "tool": "Agent", "ok": true })),
        (
            8.6,
            "main",
            "tool_start",
            json!({ "tool": "Agent", "summary": "Write unit tests", "spawnLabel": "Write unit tests" }),
        ),
        (9.1, "a2", "agent_start", json!({ "agentType": "general-purpose" })),
        (9.3, "main", "tool_end", json!({ "tool": "Agent", "ok": true })),
        (
            9.7,
            "main",
            "tool_start",
            json!({ "tool": "Agent", "summary": "Research the docs", "spawnLabel": "Research the docs" }),
        ),
        (10.2, "a3", "agent_start", json!({ "agentType": "researcher" })),
        (10.4, "main", "tool_end", json!({ "tool": "Agent", "ok": true })),
        (11.0, "a1", "tool_start", json!({ "tool": "Glob", "summary": "src/**/*.ts" })),
        (11.5, "a2", "tool_start", json!({ "tool": "Read", "summary": "auth.ts" })),
        (12.0, "a3", "tool_start", json!({ "tool": "WebSearch", "summary": "oauth pkce flow" })),
        (12.5, "main", "tool_start", json!({ "tool": "TodoWrite", "summary": "todo" })),
        (13.5, "main", "tool_end", json!({ "tool": "TodoWrite", "ok": true })),
        (14.0, "a1", "tool_end", json!({ "tool": "Glob", "ok": true })),
        (14.2, "a1", "tool_start", json!({ "tool": "Read", "summary": "routes.ts" })),
        (15.0, "a2", "tool_end", json!({ "tool": "Read", "ok": true })),
        (15.2, "a2", "tool_start", json!({ "tool": "Write", "summary": "auth.test.ts" })),
        (16.0, "a3", "tool_end", json!({ "tool": "WebSearch", "ok": true })),
        (16.3, "a3", "tool_start", json!({ "tool": "WebFetch", "summary": "example.com" })),
        (17.0, "main", "tool_start", json!({ "tool": "Edit", "summary": "server.ts" })),
        (19.0, "main", "tool_end", json!({ "tool": "Edit", "ok": true })),
        (19.2, "a2", "tool_end", json!({ "tool": "Write", "ok": true })),
        (19.5, "a2", "tool_start", json!({ "tool": "Bash", "summary": "npm test" })),
        (20.0, "a1", "tool_end", json!({ "tool": "Read", "ok": true })),
        (20.2, "a1", "tool_start", json!({ "tool": "mcp__github__search_code", "summary": "github:search_code" })),
        (20.5, "main", "tool_start", json!({ "tool": "Bash", "summary": "ls" })),
        (21.5, "main", "tool_end", json!({ "tool": "Bash", "ok": true })),
        (22.0, "main", "wait", json!({ "tool": "Bash", "summary": "Permission: Bash" })),
        (23.5, "a2", "tool_end", json!({ "tool": "Bash", "ok": false })),
        (24.0, "a3", "tool_end", json!({ "tool": "WebFetch", "ok": true })),
        (24.3, "a3", "stop", json!({})),
        (24.5, "a1", "tool_end", json!({ "tool": "mcp__github__search_code", "ok": true })),
        (25.0, "a2", "tool_start", json!({ "tool": "Edit", "summary": "auth.ts" })),
        (
            25.4,
            "main",
            "tool_start",
            json!({ "tool": "SendMessage", "summary": "", "talkTo": "a2", "talkKind": "task" }),
        ),
        (25.8, "main", "tool_end", json!({ "tool": "SendMessage", "ok": true })),
        (30.0, "main", "tool_start", json!({ "tool": "Bash", "summary": "git status" })),
        (27.0, "a1", "agent_stop", json!({})),
        (30.8, "main", "tool_end", json!({ "tool": "Bash", "ok": true })),
        (28.0, "a2", "tool_end", json!({ "tool": "Edit", "ok": true })),
        (28.3, "a2", "tool_start", json!({ "tool": "Bash", "summary": "npm test" })),
        (29.0, "a3", "tool_start", json!({ "tool": "Write", "summary": "notes.md" })),
        (31.0, "a3", "tool_end", json!({ "tool": "Write", "ok": true })),
        (31.5, "a3", "agent_stop", json!({})),
        (32.0, "a2", "tool_end", json!({ "tool": "Bash", "ok": true })),
        (32.5, "a2", "agent_stop", json!({})),
        (31.2, "main", "tool_start", json!({ "tool": "mcp__docs__fetch_page", "summary": "docs:fetch_page" })),
        (32.4, "main", "tool_end", json!({ "tool": "mcp__docs__fetch_page", "ok": false })),
        (34.0, "main", "tool_start", json!({ "tool": "mcp__chat__reply", "summary": "chat:reply" })),
        (35.2, "main", "tool_end", json!({ "tool": "mcp__chat__reply", "ok": true })),
        (36.2, "main", "tool_start", json!({ "tool": "Bash", "summary": "git push" })),
        (37.6, "main", "tool_end", json!({ "tool": "Bash", "ok": true })),
        (38.0, "main", "compact", json!({ "summary": "auto" })),
        (41.0, "main", "stop", json!({})),
        (44.0, "main", "prompt", json!({ "source": "terminal" })),
        (51.5, "main", "tool_start", json!({ "tool": "Read", "summary": "CHANGELOG.md" })),
        (52.5, "main", "tool_end", json!({ "tool": "Read", "ok": true })),
        (53.0, "main", "stop", json!({})),
        (60.0, "main", "session_end", json!({})),
    ]
    .into_iter()
    .map(|(sec, aid, kind, extra)| step(sec, aid, kind, extra))
    .collect()
}

const FILES: [&str; 12] = [
    "auth.ts",
    "routes.ts",
    "db.ts",
    "cache.ts",
    "api.ts",
    "user.ts",
    "billing.ts",
    "mail.ts",
    "search.ts",
    "jobs.ts",
    "queue.ts",
    "log.ts",
];

/// `swarmScript()`: a workflow fans out to ~30 researchers in phases (Implement, Review, Fix, Verify),
/// so the lab grows to bigger tiers and shrinks back afterwards. Deterministic, time-sorted (stable).
pub fn swarm_script() -> Vec<Step> {
    let mut out: Vec<Step> = Vec::new();
    let mut add = |sec: f64, aid: &str, kind: &str, extra: Value| {
        out.push(step(js_round(sec * 100.0) / 100.0, aid, kind, extra));
    };
    macro_rules! tool {
        ($sec:expr, $aid:expr, $name:expr, $summary:expr, $dur:expr) => {
            tool!($sec, $aid, $name, $summary, $dur, true)
        };
        ($sec:expr, $aid:expr, $name:expr, $summary:expr, $dur:expr, $ok:expr) => {{
            let (sec, aid, name, dur): (f64, &str, &str, f64) = ($sec, $aid, $name, $dur);
            add(sec, aid, "tool_start", json!({ "tool": name, "summary": $summary }));
            add(sec + dur, aid, "tool_end", json!({ "tool": name, "ok": $ok }));
        }};
    }
    let meta = |phase: &str, label: String| json!({ "agentType": "workflow-subagent", "label": label, "phase": phase, "batch": "wf_demo1" });
    // the head reads and plans
    add(0.0, "main", "session", json!({ "cwd": "demo-app" }));
    add(1.5, "main", "prompt", json!({ "source": "telegram" }));
    tool!(2.5, "main", "Read", "PLAN.md", 2.0);
    tool!(5.0, "main", "TodoWrite", "todo", 1.5);
    // Implement: 12 agents, 0.25 s apart
    tool!(7.5, "main", "Workflow", "implement-review-fix", 4.0);
    for (i, f) in FILES.into_iter().enumerate() {
        let a = format!("i{}", i + 1);
        let a = a.as_str();
        let s0 = 8.0 + i as f64 * 0.25;
        add(s0, a, "agent_start", meta("Implement", format!("impl:A{}", i + 1)));
        tool!(s0 + 1.0, a, "Read", f, 1.5);
        tool!(s0 + 3.0, a, "Edit", f, 3.0);
        tool!(s0 + 7.0, a, "Bash", "npm test", 3.0, !(i == 3 || i == 8));
        if i == 3 || i == 8 {
            tool!(s0 + 11.0, a, "Edit", f, 2.0);
            tool!(s0 + 14.0, a, "Bash", "npm test", 3.0);
        }
        if i == 5 {
            add(s0 + 11.0, a, "wait", json!({ "tool": "Bash", "summary": "Permission: Bash" }));
            add(s0 + 15.0, a, "tool_end", json!({ "tool": "Bash", "ok": true }));
        }
        if i == 10 {
            add(s0 + 11.0, a, "stop", json!({}));
            tool!(s0 + 17.0, a, "Read", "notes.md", 2.0);
        }
        if i % 4 == 1 {
            tool!(s0 + 20.0, a, "Grep", "/TODO/", 2.0);
        }
        let early = i % 3 == 0 && i != 3;
        if early {
            add(s0 + 30.0, a, "stop", json!({})); // done early: coffee until the phase ends
        }
        add(if early { 53.0 + i as f64 * 0.3 } else { 47.0 + i as f64 * 0.5 }, a, "agent_stop", json!({}));
    }
    // Review: 12 agents
    tool!(29.5, "main", "Workflow", "review", 2.0);
    for j in 0..12usize {
        let a = format!("r{}", j + 1);
        let a = a.as_str();
        let s0 = 30.0 + j as f64 * 0.3;
        let f = FILES[(j + 5) % 12];
        add(s0, a, "agent_start", meta("Review", format!("review:A{}", j + 1)));
        tool!(s0 + 1.0, a, "Read", f, 2.0);
        tool!(s0 + 4.0, a, "Grep", "/export/", 1.5);
        tool!(s0 + 7.0, a, "Read", FILES[(j + 6) % 12], 3.0);
        tool!(s0 + 12.0, a, "Write", "review.md", 2.0);
        if j % 3 == 2 {
            add(s0 + 13.0, a, "stop", json!({})); // finished early: coffee
        }
        add(52.0 + j as f64 * 0.6, a, "agent_stop", json!({}));
    }
    // Fix: 6 agents
    tool!(43.5, "main", "Workflow", "fix", 2.0);
    for k in 0..6usize {
        let a = format!("f{}", k + 1);
        let a = a.as_str();
        let s0 = 44.0 + k as f64 * 0.4;
        let f = FILES[k * 2];
        add(s0, a, "agent_start", meta("Fix", format!("fix:A{}", k + 1)));
        tool!(s0 + 1.5, a, "Edit", f, 2.5);
        tool!(s0 + 5.0, a, "Bash", "npm test", 3.0, k != 2);
        tool!(s0 + 10.0, a, "Edit", f, 2.0);
        add(58.5 + k as f64 * 0.4, a, "agent_stop", json!({}));
    }
    // Verify + ship
    tool!(56.5, "main", "Workflow", "verify", 1.0);
    add(57.0, "v1", "agent_start", meta("Verify", "verify".to_string()));
    tool!(58.0, "v1", "Bash", "npm test", 4.0);
    add(64.0, "v1", "agent_stop", json!({}));
    tool!(63.0, "main", "Bash", "git push", 1.5);
    tool!(66.0, "main", "mcp__chat__reply", "chat:reply", 1.5);
    add(70.0, "main", "stop", json!({}));
    add(114.0, "main", "session_end", json!({})); // the lab shrinks back to the classic room before the loop restarts
                                                  // Array.prototype.sort is stable; a[0] - b[0]
    out.sort_by(|a, b| a.sec.partial_cmp(&b.sec).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn script_for(scenario: &str) -> Vec<Step> {
    if scenario == "swarm" {
        swarm_script()
    } else {
        default_script()
    }
}

/// `STATION[tool]` of lib/demo.mjs.
fn station_table(tool: &str) -> Option<&'static str> {
    Some(match tool {
        "Workflow" => "summon",
        "Read" | "Grep" | "Glob" => "microscope",
        "Edit" | "Write" => "computer",
        "WebSearch" | "WebFetch" => "antenna",
        "Agent" => "summon",
        "TodoWrite" => "console",
        "SendMessage" => "talk",
        _ => return None,
    })
}

/// `stationOf(tool, summary)`. An empty tool (JS: falsy, returns undefined) gives "".
pub fn station_of(tool: &str, summary: &str) -> String {
    if tool.is_empty() {
        return String::new();
    }
    if tool.starts_with("mcp__") {
        return "tube".into();
    }
    if tool == "Bash" {
        let s = if summary.contains("push") || summary.contains("deploy") {
            "rocket"
        } else if summary.contains("test") || summary.contains("build") {
            "centrifuge"
        } else {
            "flask"
        };
        return s.into();
    }
    station_table(tool).unwrap_or("console").into()
}

/// A JS number as a raw JSON value: integral values become JSON integers (as `JSON.parse` would give).
fn n(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 {
        Value::from(x as i64)
    } else {
        Value::from(x)
    }
}

fn last_sec(script: &[Step]) -> f64 {
    script.last().map(|s| s.sec).unwrap_or(0.0)
}

/// The usage + statusline tick at `off` ms into a round that started at `t0`.
fn tick(sid: &str, t0: f64, off: f64) -> Vec<Value> {
    let ts = t0 + off;
    let el = off / 1000.0;
    let ctx = js_round(42000.0 + el * 900.0);
    let base = (t0 / 1000.0).floor();
    vec![
        json!({ "ts": n(ts), "sid": sid, "aid": "main", "type": "usage", "tokens": { "ctx": n(ctx), "outDelta": 120 }, "model": "claude-opus-5-5", "branch": "feat/demo-lab" }),
        json!({ "ts": n(ts), "sid": sid, "aid": "main", "type": "statusline", "sl": {
            "folder": "demo-app", "model": "Opus 5.5", "effort": "high", "ctxPct": n((ctx / 200000.0) * 100.0), "ctxUsed": n(ctx), "ctxSize": 200000,
            "five": { "pct": n(31.0 + el / 6.0), "resets": n(base + 2.0 * 3600.0 + 17.0 * 60.0) },
            "seven": { "pct": 12, "resets": n(base + 3.0 * 86400.0 + 5.0 * 3600.0) },
            "cost": n(0.42 + el * 0.011), "durationMs": n(18.0 * 60000.0 + el * 1000.0),
            "added": n(12.0 + (el * 2.0).floor()), "removed": n(3.0 + (el / 2.0).floor()),
        } }),
    ]
}

enum Timer<'a> {
    Tick,
    Step(&'a Step),
}

/// Every emit of one round, in timer order: `(offset_ms from round start, raw events)`.
/// Includes the usage + statusline ticks (300 ms, then every 2 s up to lastSec); events carry
/// `ts = t0 + offset`, sid `demo-session-<round>`, summary 'loop' on the main `session` from round 2.
/// The next round starts at `(lastSec + LOOP_GAP_SEC) * 1000` (see [`round_ms`]).
/// Timers with the same offset fire in creation order (ticks first, then script order), as in Node;
/// a delay below 1 ms waits 1 ms (Node's setTimeout coercion), so the 0.0 s rows fire at +1 ms.
pub fn schedule(scenario: &str, round: u32, t0: f64) -> Vec<(f64, Vec<Value>)> {
    let script = script_for(scenario);
    let last = last_sec(&script);
    let sid = format!("{SID}-{round}");
    let mut timers: Vec<(f64, Timer)> = vec![(300.0, Timer::Tick)];
    let mut k = 2.0;
    while k < last {
        timers.push((k * 1000.0, Timer::Tick));
        k += 2.0;
    }
    timers.extend(script.iter().map(|s| (s.sec * 1000.0, Timer::Step(s))));
    // Node coerces a setTimeout delay below 1 ms (the 0.0 s script rows) to 1 ms.
    for t in &mut timers {
        if t.0 < 1.0 {
            t.0 = 1.0;
        }
    }
    timers.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut last_summary: HashMap<String, String> = HashMap::new();
    let mut out = Vec::with_capacity(timers.len());
    for (off, t) in timers {
        let evs = match t {
            Timer::Tick => tick(&sid, t0, off),
            Timer::Step(s) => {
                let mut ev = Map::new();
                ev.insert("ts".into(), n(t0 + off));
                ev.insert("sid".into(), Value::from(sid.as_str()));
                ev.insert("aid".into(), Value::from(s.aid.as_str()));
                ev.insert("type".into(), Value::from(s.kind.as_str()));
                if let Some(extra) = s.extra.as_object() {
                    for (key, v) in extra {
                        ev.insert(key.clone(), v.clone());
                    }
                }
                let summary = s.extra.get("summary").and_then(Value::as_str);
                if s.kind == "tool_start" {
                    match summary {
                        Some(x) => last_summary.insert(s.aid.clone(), x.to_string()),
                        None => last_summary.remove(&s.aid),
                    };
                }
                let tool = s.extra.get("tool").and_then(Value::as_str).unwrap_or("");
                if !tool.is_empty() {
                    let sum = match summary {
                        Some(x) if !x.is_empty() => x,
                        _ => last_summary.get(&s.aid).map(String::as_str).unwrap_or(""),
                    };
                    ev.insert("station".into(), Value::from(station_of(tool, sum)));
                }
                if s.kind == "tool_end" {
                    let x = last_summary.get(&s.aid).cloned().unwrap_or_default();
                    ev.insert("summary".into(), Value::from(x));
                }
                if s.aid == "main" && round > 1 && s.kind == "session" {
                    ev.insert("summary".into(), Value::from("loop"));
                }
                vec![Value::Object(ev)]
            }
        };
        out.push((off, evs));
    }
    out
}

/// Length of one round incl. the loop gap, in ms.
pub fn round_ms(scenario: &str) -> f64 {
    (last_sec(&script_for(scenario)) + LOOP_GAP_SEC) * 1000.0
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
/// Deadlines are absolute (round `r` starts at `t0 + (r-1) * round_ms`), so a clock that jumps ahead
/// fires the overdue timers in order without drifting later rounds.
pub fn start_demo(scenario: &str, clock: SharedClock, mut emit: impl FnMut(Vec<Value>) + Send + 'static) -> StopHandle {
    let scenario = scenario.to_string();
    let mut t0 = clock.now_ms(); // read now, like Node's synchronous first runOnce()
    let h = tokio::spawn(async move {
        let mut round = 1;
        let len = round_ms(&scenario);
        loop {
            // Arm every timer of the round up front, as runOnce() does (ticks, script rows, then the
            // next round): a timer of another module due at the same instant but armed later during
            // the round (the sys sampler's interval) fires after these, as in Node.
            let rows = schedule(&scenario, round, t0);
            let timers: Vec<_> = rows.iter().map(|(off, _)| clock.sleep_until(t0 + off)).collect();
            let next_round = clock.sleep_until(t0 + len);
            for (timer, (_, evs)) in timers.into_iter().zip(rows) {
                timer.await;
                emit(evs);
            }
            t0 += len;
            next_round.await;
            round += 1;
        }
    });
    StopHandle(Some(h))
}
