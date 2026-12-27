//! Demo mode (owner: demo). Port of lib/demo.mjs: a synthetic session replayed in a loop.
//! SCRIPT and swarmScript() are copied verbatim; [`schedule`] is the pure, testable part.

use crate::clock::SharedClock;
use crate::js::js_round;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

pub const SID: &str = "demo-session";
pub const LOOP_GAP_SEC: f64 = 4.0;

/// One script row: `[secondsFromStart, aid, type, extra]`, or `[sec, sid, aid, type, extra]` in
/// the world scenario. `sid` is "" for the single-session scripts (the round's `demo-session-<n>`).
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub sec: f64,
    pub sid: String,
    pub aid: String,
    pub kind: String,
    pub extra: Value,
}

fn step(sec: f64, aid: &str, kind: &str, extra: Value) -> Step {
    Step { sec, sid: String::new(), aid: aid.to_string(), kind: kind.to_string(), extra }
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

/// `swarmScript()`: a workflow fans out to 50 researchers in phases (Implement, Review, Fix, Verify),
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
    for phase in ["Implement", "Review", "Fix", "Verify"] {
        add(7.5, "main", "workflow", json!({"batch":"wf_demo1","label":"Release","phase":phase,"runState":"running"}));
    }
    add(
        12.0,
        "pre",
        "agent_start",
        json!({"agentType":"workflow-subagent","label":"cache","phase":"Implement","batch":"wf_warmup"}),
    );
    add(18.0, "pre", "agent_stop", json!({}));
    add(
        34.0,
        "audit",
        "agent_start",
        json!({"agentType":"workflow-subagent","label":"dependencies","phase":"Review","batch":"wf_audit"}),
    );
    add(82.0, "audit", "agent_stop", json!({}));
    for i in 2..=20 {
        let aid = format!("v{i}");
        add(57.0 + i as f64 * 0.15, &aid, "agent_start", meta("Verify", format!("test:{i}")));
        add(65.0 + i as f64 * 0.5, &aid, "agent_stop", json!({}));
    }
    add(75.0, "main", "workflow", json!({"batch":"wf_demo1","runState":"done"}));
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
        add(52.0 + j as f64 * 0.6, a, "agent_stop", if j == 1 { json!({"ok":false}) } else { json!({}) });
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

/// `WORLD_SIDS`: the three sessions (countries) of the world scenario.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorldSids {
    pub a: &'static str,
    pub b: &'static str,
    pub c: &'static str,
}

pub const WORLD_SIDS: WorldSids = WorldSids { a: "world-aurora", b: "world-brimstone", c: "world-cinder" };

/// How long ago the sleeping country was active (`SLEEP_AGO` of startWorldDemo), ms.
pub const WORLD_SLEEP_AGO_MS: f64 = 15.0 * 60.0 * 1000.0;

/// `worldScript()`: three sessions = three countries. 'Aurora' and 'Brimstone' are busy and send
/// messages across the sea (SendMessage to the other session, a hand-back from a peer); 'Cinder'
/// went quiet 15 minutes ago (asleep) and still receives a message. Deterministic, time-sorted
/// (stable); `old: true` rows are stamped 15 minutes in the past. A background job whose id ends
/// with -r is another one in every round, `said: true` = it just printed something.
pub fn world_script() -> Vec<Step> {
    let WorldSids { a: sa, b: sb, c: sc } = WORLD_SIDS;
    let mut out: Vec<Step> = Vec::new();
    fn add(out: &mut Vec<Step>, sec: f64, sid: &str, aid: &str, kind: &str, extra: Value) {
        out.push(Step {
            sec: js_round(sec * 100.0) / 100.0,
            sid: sid.to_string(),
            aid: aid.to_string(),
            kind: kind.to_string(),
            extra,
        });
    }
    #[allow(clippy::too_many_arguments)]
    fn tool(out: &mut Vec<Step>, sec: f64, sid: &str, aid: &str, name: &str, summary: &str, dur: f64, ok: bool) {
        add(out, sec, sid, aid, "tool_start", json!({ "tool": name, "summary": summary }));
        add(out, sec + dur, sid, aid, "tool_end", json!({ "tool": name, "ok": ok }));
    }
    /// `what`: id, label, tool, summary. `news`: [[sec, runState, what it prints], …]
    fn job(out: &mut Vec<Step>, sid: &str, aid: &str, what: [&str; 4], news: &[(f64, &str, Value)]) {
        let [id, label, tool, summary] = what;
        for (sec, state, more) in news {
            let mut bg = json!({ "id": id });
            for (k, v) in more.as_object().into_iter().flatten() {
                bg[k] = v.clone();
            }
            let extra = json!({ "tool": tool, "summary": summary, "label": label, "runState": state, "bg": bg });
            add(out, *sec, sid, aid, "background", extra);
        }
    }
    let repo =
        |key: &str, name: &str, branch: &str| json!({ "key": key, "name": name, "branch": branch, "kind": "repo" });
    let said = json!({ "said": true });
    let wrote = |last: &str| json!({ "said": true, "last": last });
    // the sleeping country: active long ago, then quiet
    add(&mut out, 0.0, sc, "main", "session", json!({ "cwd": "cinder-docs", "old": true }));
    add(&mut out, 0.0, sc, "main", "country", json!({ "name": "Cinder", "key": "demo-cinder", "old": true }));
    add(
        &mut out,
        0.0,
        sc,
        "main",
        "repo",
        json!({ "repo": repo("democ0", "cinder-docs", "main"), "home": true, "old": true }),
    );
    tool(&mut out, 0.1, sc, "main", "Read", "GUIDE.md", 0.2, true);
    add(&mut out, 0.4, sc, "main", "stop", json!({ "old": true }));
    job(&mut out, sc, "main", ["docs", "Docs preview server", "Bash", "npm start"], &[(0.3, "running", said.clone())]);
    // two servers and a watch run all the time; what the first one wrote last cannot be shown
    let server = ["server", "App dev server", "Bash", "npm start"];
    job(&mut out, sa, "main", server, &[(0.5, "running", wrote("ready on http://localhost:3000"))]);
    let watch = ["deploy", "Watch the deploy", "Monitor", ""];
    job(&mut out, sb, "main", watch, &[(0.5, "running", json!({}))]);
    for r in &mut out {
        r.extra["old"] = json!(true);
    }
    // two busy countries
    for (sid, name, key, folder) in
        [(sa, "Aurora", "demo-aurora", "aurora-app"), (sb, "Brimstone", "demo-brimstone", "brimstone-api")]
    {
        add(&mut out, 0.0, sid, "main", "session", json!({ "cwd": folder }));
        add(&mut out, 0.1, sid, "main", "country", json!({ "name": name, "key": key }));
        let rkey: String = key.replacen("demo-", "demo", 1).chars().take(12).collect();
        add(&mut out, 0.2, sid, "main", "repo", json!({ "repo": repo(&rkey, folder, "feat/world"), "home": true }));
        add(&mut out, 1.0, sid, "main", "prompt", json!({ "source": if sid == sa { "telegram" } else { "terminal" } }));
    }
    tool(&mut out, 2.0, sa, "main", "Read", "PLAN.md", 1.5, true);
    add(
        &mut out,
        3.5,
        sa,
        "main",
        "tool_start",
        json!({ "tool": "Agent", "summary": "Build the map", "spawnLabel": "Build the map" }),
    );
    add(&mut out, 4.0, sa, "wa1", "agent_start", json!({ "agentType": "Explore", "label": "Build the map" }));
    add(&mut out, 4.2, sa, "main", "tool_end", json!({ "tool": "Agent", "ok": true }));
    add(&mut out, 4.1, sa, "wa1", "repo", json!({ "repo": repo("demoshared01", "shared-ui", "main") })); // works in another repo: its own district
    tool(&mut out, 5.0, sa, "wa1", "Grep", "/harbour/", 2.0, true);
    tool(&mut out, 2.5, sb, "main", "Bash", "npm test", 3.0, true);
    add(
        &mut out,
        4.0,
        sb,
        "main",
        "tool_start",
        json!({ "tool": "Agent", "summary": "Review the API", "spawnLabel": "Review the API" }),
    );
    add(&mut out, 4.5, sb, "wb1", "agent_start", json!({ "agentType": "general-purpose", "label": "Review the API" }));
    add(&mut out, 4.7, sb, "main", "tool_end", json!({ "tool": "Agent", "ok": true }));
    add(&mut out, 4.6, sb, "wb1", "repo", json!({ "repo": repo("demoapidocs1", "api-docs", "feat/review") }));
    tool(&mut out, 5.5, sb, "wb1", "Read", "routes.ts", 2.0, true);
    // Three agents on Aurora, fifty on Brimstone, alongside the sleeping city.
    for (aid, label, name) in [("wa2", "Search", "WebSearch"), ("wa3", "Review", "Edit")] {
        add(&mut out, 4.0, sa, aid, "agent_start", json!({ "label": label }));
        tool(&mut out, 5.0, sa, aid, name, "login.ts", 6.0, true);
        add(&mut out, 18.0, sa, aid, "agent_stop", json!({}));
    }
    add(&mut out, 11.5, sa, "wa2", "wait", json!({ "tool": "Bash" }));
    let news =
        [(5.0, "running", wrote("GET /login 200 in 12 ms")), (13.0, "running", wrote("compiled /login in 231 ms"))];
    job(&mut out, sa, "main", server, &news);
    // one job counts its tests, two say a percentage
    let mut news = vec![(2.5, "running", json!({}))];
    for (i, n) in [3, 6, 9, 12, 15, 18, 21, 23].into_iter().enumerate() {
        news.push((4.0 + i as f64 * 1.5, "running", json!({ "n": n, "of": 24, "said": true })));
    }
    news.push((16.0, "done", said.clone()));
    job(&mut out, sa, "main", ["tests-r", "End to end tests", "Bash", "npm test"], &news);
    let share = |pct: i64| json!({ "pct": pct, "said": true });
    let mut news = vec![(6.0, "running", json!({}))];
    news.extend([12, 35, 58, 62].into_iter().enumerate().map(|(i, p)| (7.0 + i as f64 * 2.0, "running", share(p))));
    news.push((15.0, "failed", said.clone()));
    job(&mut out, sa, "wa3", ["build-r", "Production build", "Bash", "npm run build"], &news);
    let mut news = vec![(7.0, "running", json!({}))];
    news.extend([20, 45, 80].into_iter().enumerate().map(|(i, p)| (8.3 + i as f64 * 1.3, "running", share(p))));
    news.push((12.4, "done", said));
    job(&mut out, sb, "wb1", ["contract-r", "Contract tests", "Bash", "npm test"], &news);
    let news =
        [(9.0, "running", wrote("pod api-7 is ready")), (17.0, "running", wrote("all 3 pods run the new version"))];
    job(&mut out, sb, "main", watch, &news);
    let jobs = ["Read", "Edit", "Bash", "WebFetch", "mcp__demo__check", "TodoWrite"];
    for i in 2..=50 {
        let aid = format!("wb{i}");
        add(
            &mut out,
            4.5,
            sb,
            &aid,
            "agent_start",
            json!({ "label": format!("API {i}"), "phase": "Review", "batch": "wf_api" }),
        );
        let summary = if i % 12 == 2 { "npm test" } else { "routes.ts" };
        tool(&mut out, 5.0, sb, &aid, jobs[i % jobs.len()], summary, 10.0, i != 14);
        add(&mut out, 20.0, sb, &aid, "agent_stop", json!({}));
    }
    // Aurora's head writes to Brimstone across the sea
    add(
        &mut out,
        8.0,
        sa,
        "main",
        "tool_start",
        json!({ "tool": "SendMessage", "summary": "Brimstone", "talkTo": sb, "talkKind": "task" }),
    );
    add(&mut out, 8.1, sa, "main", "xmsg", json!({ "k": "x1", "toSid": sb, "toAid": "main", "kind": "xsession" }));
    add(&mut out, 8.6, sa, "main", "tool_end", json!({ "tool": "SendMessage", "ok": true }));
    tool(&mut out, 9.5, sb, "main", "Edit", "api.ts", 2.5, true);
    // Brimstone's reviewer hands back to Aurora
    tool(&mut out, 10.0, sb, "wb1", "Write", "review.md", 2.0, true);
    add(&mut out, 12.5, sb, "wb1", "xmsg", json!({ "k": "x2", "toSid": sa, "toAid": "main", "kind": "handback" }));
    add(&mut out, 13.0, sb, "wb1", "agent_stop", json!({}));
    // inside Aurora: the explorer reports to its head (same country: a walk, not a crossing)
    add(&mut out, 14.0, sa, "wa1", "xmsg", json!({ "k": "x3", "toSid": sa, "toAid": "main", "kind": "handback" }));
    add(&mut out, 14.5, sa, "wa1", "agent_stop", json!({}));
    // Brimstone writes to the sleeping Cinder (it stays asleep)
    add(&mut out, 16.0, sb, "main", "xmsg", json!({ "k": "x4", "toSid": sc, "toAid": "main", "kind": "xsession" }));
    tool(&mut out, 17.0, sa, "main", "Bash", "git push", 1.5, true);
    tool(&mut out, 19.0, sb, "main", "Bash", "npm test", 2.0, true);
    add(&mut out, 22.0, sa, "main", "stop", json!({}));
    add(&mut out, 23.0, sb, "main", "stop", json!({}));
    // Array.prototype.sort is stable; x[0] - y[0]
    out.sort_by(|a, b| a.sec.partial_cmp(&b.sec).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn script_for(scenario: &str) -> Vec<Step> {
    match scenario {
        "swarm" => swarm_script(),
        "world" => world_script(),
        _ => default_script(),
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
        "Monitor" => "flask",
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

/// `startWorldDemo`'s round: no ticks; every row carries its own sid; `old` rows play in round 1
/// only and are stamped `WORLD_SLEEP_AGO_MS` in the past; xmsg keys get `-r<round>`.
fn world_schedule(round: u32, t0: f64) -> Vec<(f64, Vec<Value>)> {
    let script = world_script();
    let mut timers: Vec<(f64, &Step)> = script
        .iter()
        .filter(|s| !(round > 1 && s.extra.get("old").is_some_and(|v| crate::js::truthy(Some(v)))))
        .map(|s| ((s.sec * 1000.0).max(1.0), s)) // a delay below 1 ms waits 1 ms
        .collect();
    timers.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut last_summary: HashMap<String, String> = HashMap::new();
    timers
        .into_iter()
        .map(|(off, s)| {
            let now = t0 + off;
            let old = s.extra.get("old").is_some_and(|v| crate::js::truthy(Some(v)));
            let mut ev = Map::new();
            let ts = n(if old { now - WORLD_SLEEP_AGO_MS + s.sec * 1000.0 } else { now });
            ev.insert("ts".into(), ts.clone());
            ev.insert("sid".into(), Value::from(s.sid.as_str()));
            ev.insert("aid".into(), Value::from(s.aid.as_str()));
            ev.insert("type".into(), Value::from(s.kind.as_str()));
            if let Some(extra) = s.extra.as_object() {
                for (key, v) in extra {
                    if key != "old" {
                        ev.insert(key.clone(), v.clone());
                    }
                }
            }
            let key = format!("{}/{}", s.sid, s.aid);
            let summary = s.extra.get("summary").and_then(Value::as_str);
            if s.kind == "tool_start" {
                match summary {
                    Some(x) => last_summary.insert(key.clone(), x.to_string()),
                    None => last_summary.remove(&key),
                };
            }
            let tool = s.extra.get("tool").and_then(Value::as_str).unwrap_or("");
            if !tool.is_empty() {
                let sum = match summary {
                    Some(x) if !x.is_empty() => x,
                    _ => last_summary.get(&key).map(String::as_str).unwrap_or(""),
                };
                ev.insert("station".into(), Value::from(station_of(tool, sum)));
            }
            if s.kind == "tool_end" {
                ev.insert("summary".into(), Value::from(last_summary.get(&key).cloned().unwrap_or_default()));
            }
            if s.kind == "xmsg" {
                let k = s.extra.get("k").map(crate::js::js_string).unwrap_or_else(|| "undefined".into());
                ev.insert("k".into(), Value::from(format!("{k}-r{round}")));
            }
            if let Some(bg) = ev.get_mut("bg").and_then(Value::as_object_mut) {
                if let Some(Value::String(id)) = bg.get_mut("id") {
                    if id.ends_with("-r") {
                        id.push_str(&round.to_string());
                    }
                }
                if let Some(said) = bg.get_mut("said") {
                    *said = ts;
                }
            }
            (off, vec![Value::Object(ev)])
        })
        .collect()
}

/// Every emit of one round, in timer order: `(offset_ms from round start, raw events)`.
/// Includes the usage + statusline ticks (300 ms, then every 2 s up to lastSec); events carry
/// `ts = t0 + offset`, sid `demo-session-<round>`, summary 'loop' on the main `session` from round 2.
/// The next round starts at `(lastSec + LOOP_GAP_SEC) * 1000` (see [`round_ms`]).
/// Timers with the same offset fire in creation order (ticks first, then script order), as in Node;
/// a delay below 1 ms waits 1 ms (Node's setTimeout coercion), so the 0.0 s rows fire at +1 ms.
/// The "world" scenario follows `startWorldDemo` instead (no ticks, per-row sids, see [`world_script`]).
pub fn schedule(scenario: &str, round: u32, t0: f64) -> Vec<(f64, Vec<Value>)> {
    if scenario == "world" {
        return world_schedule(round, t0);
    }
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
    if scenario == "swarm" {
        for i in 0..4 {
            let offset = f64::from(i) * round_ms("world");
            let cycle = world_schedule((round - 1) * 4 + i + 1, t0 + offset);
            out.extend(cycle.into_iter().map(|(off, evs)| (off + offset, evs)));
        }
        out.sort_by(|a, b| a.0.total_cmp(&b.0));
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
