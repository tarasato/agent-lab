//! The other coding agents: each adapter on small invented logs, Herdr's JSON, and one character
//! per agent when both see it.

mod server_util;

use agent_lab::agents::herdr::{parse, Merge, Pane};
use agent_lab::agents::{codex::Codex, copilot::Copilot, hermes::Hermes, jsonl::Watcher};
use agent_lab::agents::{condense, session_id, tool_of, Roots, Source, LINGER_MS, STUCK_MS, WINDOW_MS};
use agent_lab::clock::{Clock, RealClock};
use agent_lab::js::stringify;
use agent_lab::state::{apply, State};
use serde_json::{json, Value};
use server_util::TempDir;
use std::io::Write;
use std::path::Path;

fn now() -> f64 {
    RealClock.now_ms()
}

/// Run raw events through the same path as the server.
fn lab(st: &mut State, evs: &[Value], t: f64) {
    for e in evs {
        if let Some(e) = agent_lab::mapping::sanitize(e, t) {
            apply(st, &e, t);
        }
    }
}

fn append(f: &Path, recs: &[Value]) {
    std::fs::create_dir_all(f.parent().unwrap()).unwrap();
    let mut h = std::fs::OpenOptions::new().create(true).append(true).open(f).unwrap();
    for r in recs {
        writeln!(h, "{r}").unwrap();
    }
}

fn types(evs: &[Value]) -> Vec<&str> {
    evs.iter().map(|e| e["type"].as_str().unwrap()).collect()
}

const SECRET: &str = "INVENTED-PRIVATE-TEXT";

// ------------------------------------------------------------------ Codex

fn codex_meta(id: &str, x: Value) -> Value {
    let mut p = json!({ "id": id, "session_id": id, "cwd": "D:\\Invented\\deep\\shop", "originator": "codex-tui", "source": "cli" });
    p.as_object_mut().unwrap().extend(x.as_object().unwrap().clone());
    json!({ "type": "session_meta", "payload": p })
}
fn item(p: Value) -> Value {
    json!({ "type": "response_item", "payload": p })
}
fn msg(p: Value) -> Value {
    json!({ "type": "event_msg", "payload": p })
}
fn cell(id: &str, js: &str) -> Value {
    item(json!({ "type": "custom_tool_call", "name": "exec", "call_id": id, "input": js }))
}

#[test]
fn codex_session_live() {
    let tmp = TempDir::new("codex");
    let f = tmp.path().join("sessions/2026/01/02/rollout-a.jsonl");
    append(
        &f,
        &[
            codex_meta("t-1", json!({})),
            json!({ "type": "turn_context", "payload": { "model": "gpt-test" } }),
            msg(json!({ "type": "task_started" })),
            item(json!({ "type": "message", "role": "user", "content": [{ "text": SECRET }] })),
        ],
    );
    let mut w = Watcher::new(Codex, tmp.path().to_path_buf());
    let t = now();
    let mut st = State::new();
    let mut all = w.poll(t);
    assert_eq!(types(&all), ["session", "usage", "think"], "the backlog is cut down to where it stands");
    lab(&mut st, &all, t);
    let sid = session_id("codex", "t-1", false);
    let s = st.sessions.get(&sid).expect("the session is shown");
    assert_eq!((s.agent.as_deref(), s.label.as_str(), s.status.model.as_str()), (Some("codex"), "shop", "gpt-test"));
    assert_eq!(s.agents.get("main").unwrap().status, "working");

    let js = r#"const r = await tools.exec_command({cmd: "cd x && npm test -- --token=INVENTED-PRIVATE-TEXT", timeout: 5});"#;
    append(&f, &[cell("c1", js)]);
    let evs = w.poll(t + 1.0);
    lab(&mut st, &evs, t + 1.0);
    all.extend(evs);
    let a = st.sessions.get(&sid).unwrap().agents.get("main").unwrap().clone();
    assert_eq!((a.tool.as_str(), a.station.as_str(), a.summary.as_str()), ("Bash", "centrifuge", "npm test"));

    append(
        &f,
        &[
            msg(
                json!({ "type": "item_completed", "item": { "type": "CommandExecution", "exit_code": 1, "aggregated_output": SECRET } }),
            ),
            item(json!({ "type": "custom_tool_call_output", "call_id": "c1", "output": SECRET })),
            msg(json!({ "type": "token_count", "info": {
                "last_token_usage": { "total_tokens": 50000 }, "total_token_usage": { "output_tokens": 700 }, "model_context_window": 200000
            }, "rate_limits": { "primary": { "used_percent": 12.0, "window_minutes": 10080, "resets_at": 1900000000 } } })),
            cell("c2", r#"await tools.apply_patch("*** Begin Patch\n*** Update File: src\\deep\\new.rs\n@@\n+x")"#),
        ],
    );
    let evs = w.poll(t + 2.0);
    assert_eq!(evs[0]["ok"], false, "a step failed");
    lab(&mut st, &evs, t + 2.0);
    all.extend(evs);
    let s = st.sessions.get(&sid).unwrap();
    let a = s.agents.get("main").unwrap();
    assert_eq!((a.tool.as_str(), a.summary.as_str()), ("Edit", "new.rs"));
    assert_eq!(a.tokens["ctx"], 50000);
    let sl = s.sl.as_ref().unwrap();
    assert_eq!((sl["ctxPct"].as_f64(), sl["seven"]["pct"].as_f64()), (Some(25.0), Some(12.0)));

    // the CLI asks for a permission, then the turn ends
    append(&f, &[cell("c3", "await tools.request_permissions({})")]);
    let evs = w.poll(t + 3.0);
    lab(&mut st, &evs, t + 3.0);
    assert_eq!(st.sessions.get(&sid).unwrap().agents.get("main").unwrap().status, "waiting");
    append(&f, &[msg(json!({ "type": "task_complete", "last_agent_message": SECRET }))]);
    let evs = w.poll(t + 4.0);
    lab(&mut st, &evs, t + 4.0);
    all.extend(evs);
    let s = st.sessions.get(&sid).unwrap();
    assert!(!s.ended && s.agents.get("main").unwrap().status == "idle", "an interactive session goes on");

    let raw = stringify(&all);
    assert!(!raw.contains(SECRET), "no text, output or arguments, not even inside the server");
    let sent = stringify(&agent_lab::state::snapshot(&st));
    assert!(!sent.contains("Invented") && !sent.contains("deep"), "no path in the state: {sent}");
}

#[test]
fn codex_exec_ends_with_its_turn_and_leaves() {
    let tmp = TempDir::new("codex");
    let f = tmp.path().join("sessions/2026/01/02/rollout-b.jsonl");
    let mut w = Watcher::new(Codex, tmp.path().to_path_buf());
    let t = now();
    append(
        &f,
        &[
            codex_meta("t-2", json!({ "originator": "codex_exec", "source": "exec" })),
            msg(json!({ "type": "task_started" })),
        ],
    );
    let sid = session_id("codex", "t-2", true);
    let mut st = State::new();
    lab(&mut st, &w.poll(t), t);
    let s = st.sessions.get(&sid).unwrap();
    assert_eq!((s.agent.as_deref(), s.label.as_str()), (Some("codex"), "shop"));
    assert!(s.has_activity && !s.ended);
    assert_eq!(s.agents.get("main").unwrap().status, "working");
    append(&f, &[msg(json!({ "type": "task_complete" }))]);
    let done = w.poll(t + 1.0);
    assert_eq!(types(&done), ["session_end"]);
    assert_eq!(done[0]["ok"], true);
    lab(&mut st, &done, t + 1.0);
    let s = st.sessions.get(&sid).unwrap();
    assert!(s.ended);
    assert_eq!(s.agents.get("main").unwrap().status, "idle");
    assert!(w.poll(t + LINGER_MS).is_empty());
    let evs = w.poll(t + LINGER_MS + 10.0);
    assert_eq!(types(&evs), ["session_gone"]);
    lab(&mut st, &evs, t);
    assert!(st.sessions.is_empty());
    assert!(w.poll(t + LINGER_MS + 20_000.0).is_empty(), "it does not come back");
    // a session that had already ended when the lab started is never shown
    assert!(Watcher::new(Codex, tmp.path().to_path_buf()).poll(t).is_empty());
}

#[test]
fn short_exec_between_polls_is_live_but_the_same_file_at_startup_is_history() {
    let tmp = TempDir::new("codex");
    let f = tmp.path().join("sessions/2026/01/02/rollout-short.jsonl");
    let mut w = Watcher::new(Codex, tmp.path().to_path_buf());
    let born = "2026-01-02T00:00:00.000Z";
    let t = agent_lab::js::date_parse(born);
    assert!(w.poll(t - 1000.0).is_empty());
    let mut header = codex_meta("short", json!({ "source": "exec", "originator": "codex_exec" }));
    header["timestamp"] = born.into();
    append(&f, &[header, msg(json!({ "type": "task_started" })), msg(json!({ "type": "task_complete" }))]);
    let events = w.poll(t + 5000.0);
    assert_eq!(types(&events), ["session", "prompt", "session_end"]);
    assert_eq!(events[2]["ok"], true);
    assert!(Watcher::new(Codex, tmp.path().to_path_buf()).poll(t + 5000.0).is_empty());
}

#[test]
fn codex_exec_abort_is_a_failed_end() {
    let tmp = TempDir::new("codex");
    let f = tmp.path().join("sessions/2026/01/02/rollout-abort.jsonl");
    append(
        &f,
        &[
            codex_meta("aborted", json!({ "source": "exec", "originator": "codex_exec" })),
            msg(json!({ "type": "task_started" })),
        ],
    );
    let mut w = Watcher::new(Codex, tmp.path().to_path_buf());
    let t = now();
    let mut st = State::new();
    lab(&mut st, &w.poll(t), t);
    append(&f, &[msg(json!({ "type": "turn_aborted" }))]);
    let end = w.poll(t + 1.0);
    assert_eq!(types(&end), ["session_end"]);
    assert_eq!(end[0]["ok"], false);
    lab(&mut st, &end, t + 1.0);
    assert!(st.sessions.get(&session_id("codex", "aborted", true)).unwrap().ended);
}

#[test]
fn codex_sub_thread_joins_its_parent() {
    let tmp = TempDir::new("codex");
    let dir = tmp.path().join("sessions/2026/01/02");
    append(&dir.join("rollout-a.jsonl"), &[codex_meta("root", json!({})), msg(json!({ "type": "task_started" }))]);
    append(
        &dir.join("rollout-b.jsonl"),
        &[
            codex_meta(
                "kid",
                json!({ "session_id": "root", "parent_thread_id": "root", "thread_source": "guardian_review" }),
            ),
            msg(json!({ "type": "task_started" })),
        ],
    );
    let mut w = Watcher::new(Codex, tmp.path().to_path_buf());
    let t = now();
    let mut st = State::new();
    lab(&mut st, &w.poll(t), t);
    assert_eq!(st.sessions.len(), 1);
    let s = st.sessions.get(&session_id("codex", "root", false)).unwrap();
    assert_eq!(s.agents.get("kid").unwrap().label, "guardian review");
    append(&dir.join("rollout-b.jsonl"), &[msg(json!({ "type": "task_complete" }))]);
    lab(&mut st, &w.poll(t + 1.0), t);
    let s = st.sessions.get(&session_id("codex", "root", false)).unwrap();
    assert_eq!((s.agents.get("kid").unwrap().status.as_str(), s.ended), ("done", false));
}

#[test]
fn a_half_written_line_waits_and_a_dead_agent_stops_working() {
    let tmp = TempDir::new("codex");
    let f = tmp.path().join("sessions/2026/01/02/rollout-a.jsonl");
    append(&f, &[codex_meta("t", json!({})), msg(json!({ "type": "task_started" }))]);
    let mut w = Watcher::new(Codex, tmp.path().to_path_buf());
    let t = now();
    w.poll(t);
    let line = cell("c1", "await tools.web__run({})").to_string();
    let (a, b) = line.split_at(20);
    let mut h = std::fs::OpenOptions::new().append(true).open(&f).unwrap();
    write!(h, "{a}").unwrap();
    assert!(w.poll(t + 1.0).is_empty());
    writeln!(h, "{b}").unwrap();
    let evs = w.poll(t + 2.0);
    assert_eq!((evs[0]["tool"].as_str(), evs[0]["summary"].as_str()), (Some("WebSearch"), Some("search")));
    let timeout = w.poll(t + STUCK_MS + 10.0);
    assert_eq!(types(&timeout), ["stop"]);
    assert_eq!(timeout[0]["silent"], true);
    assert_eq!(types(&w.poll(t + WINDOW_MS + 10.0)), ["session_gone"]);
}

// ------------------------------------------------------------------ Copilot

#[test]
fn copilot_session() {
    let tmp = TempDir::new("copilot");
    let f = tmp.path().join("session-state/s-1/events.jsonl");
    std::fs::create_dir_all(tmp.path().join("session-state/.session-operation-locks")).unwrap();
    let e = |ty: &str, data: Value| json!({ "type": ty, "data": data });
    append(
        &f,
        &[
            e(
                "session.start",
                json!({ "sessionId": "s-1", "selectedModel": "model-x", "context": { "cwd": "/srv/invented/site", "branch": "dev" } }),
            ),
            e("user.message", json!({ "content": SECRET })),
            e("assistant.message", json!({ "content": SECRET, "outputTokens": 40, "toolRequests": [{}] })),
            e(
                "tool.execution_start",
                json!({ "toolCallId": "t1", "toolName": "powershell", "arguments": { "command": "git push origin INVENTED-PRIVATE-TEXT" } }),
            ),
        ],
    );
    let mut w = Watcher::new(Copilot, tmp.path().to_path_buf());
    let t = now();
    let mut st = State::new();
    let evs = w.poll(t);
    assert!(!stringify(&evs).contains(SECRET));
    lab(&mut st, &evs, t);
    let sid = session_id("copilot", "s-1", false);
    let s = st.sessions.get(&sid).unwrap();
    let a = s.agents.get("main").unwrap();
    assert_eq!((s.label.as_str(), s.status.model.as_str(), s.status.branch.as_str()), ("site", "model-x", "dev"));
    assert_eq!((a.station.as_str(), a.summary.as_str(), a.tokens["out"].as_f64()), ("rocket", "git push", Some(40.0)));

    let mut sub = e("subagent.started", json!({ "agentDisplayName": "Explore", "agentName": "explore" }));
    sub["agentId"] = json!("k1");
    append(
        &f,
        &[
            e("tool.execution_complete", json!({ "toolCallId": "t1", "success": true, "result": SECRET })),
            sub,
            e("permission.requested", json!({ "requestId": "r" })),
        ],
    );
    lab(&mut st, &w.poll(t + 1.0), t);
    let s = st.sessions.get(&sid).unwrap();
    assert_eq!(s.agents.get("main").unwrap().status, "waiting");
    assert_eq!(s.agents.get("k1").unwrap().label, "Explore");
    append(
        &f,
        &[
            e("permission.completed", json!({})),
            e("assistant.message", json!({ "outputTokens": 2, "toolRequests": [] })),
            e("assistant.turn_end", json!({})),
        ],
    );
    lab(&mut st, &w.poll(t + 2.0), t);
    assert_eq!(st.sessions.get(&sid).unwrap().agents.get("main").unwrap().status, "idle");
    let mut failed = e("subagent.failed", json!({}));
    failed["agentId"] = json!("k1");
    append(&f, &[failed, e("abort", json!({}))]);
    let errors = w.poll(t + 2.5);
    assert_eq!(types(&errors), ["agent_stop", "stop"]);
    assert!(errors.iter().all(|e| e["ok"] == false));
    append(&f, &[e("session.shutdown", json!({}))]);
    lab(&mut st, &w.poll(t + 3.0), t);
    assert!(st.sessions.get(&sid).unwrap().ended);
}

// ------------------------------------------------------------------ Hermes

/// The columns the adapter reads (Hermes has many more). The connection stays open, as Hermes keeps it.
fn hermes_db(dir: &Path) -> rusqlite::Connection {
    let c = rusqlite::Connection::open(dir.join("state.db")).unwrap();
    c.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, model TEXT, parent_session_id TEXT, cwd TEXT,
           git_branch TEXT, output_tokens INTEGER, ended_at REAL);
         CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
           tool_calls TEXT, tool_name TEXT, timestamp REAL, finish_reason TEXT);",
    )
    .unwrap();
    c
}

fn hermes_msg(
    c: &rusqlite::Connection,
    ses: &str,
    role: &str,
    calls: Option<&str>,
    tool: Option<&str>,
    fin: Option<&str>,
) {
    let calls =
        calls.map(|n| json!([{ "type": "function", "function": { "name": n, "arguments": SECRET } }]).to_string());
    c.execute(
        "INSERT INTO messages (session_id, role, content, tool_calls, tool_name, timestamp, finish_reason) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        rusqlite::params![ses, role, SECRET, calls, tool, now() / 1000.0, fin],
    )
    .unwrap();
}

#[test]
fn hermes_sessions_and_sub_agents() {
    let tmp = TempDir::new("hermes");
    let c = hermes_db(tmp.path());
    c.execute_batch(
        "INSERT INTO sessions VALUES ('top','cli','m-1',NULL,'/srv/invented/bot','main',5,NULL);
         INSERT INTO sessions VALUES ('kid','subagent','m-2','top','/srv/invented/bot',NULL,0,NULL);
         INSERT INTO sessions VALUES ('old','cli','m-1',NULL,'/x',NULL,0,NULL);
         INSERT INTO messages (session_id, role, timestamp) VALUES ('old','user',1000);",
    )
    .unwrap();
    hermes_msg(&c, "top", "user", None, None, None);
    let mut h = Hermes::new(tmp.path().to_path_buf());
    let mut st = State::new();
    let mut raw = h.poll(now());
    lab(&mut st, &raw, now());
    let sid = session_id("hermes", "top", false);
    assert_eq!(st.sessions.len(), 1, "yesterday's session is not shown");
    let s = st.sessions.get(&sid).unwrap();
    assert_eq!((s.agent.as_deref(), s.label.as_str(), s.status.model.as_str()), (Some("hermes"), "bot", "m-1"));
    assert_eq!(s.agents.get("main").unwrap().status, "working");

    hermes_msg(&c, "top", "assistant", Some("delegate_task"), None, Some("tool_calls"));
    hermes_msg(&c, "kid", "assistant", Some("read_file"), None, Some("tool_calls"));
    let evs = h.poll(now());
    lab(&mut st, &evs, now());
    raw.extend(evs);
    let s = st.sessions.get(&sid).unwrap();
    assert_eq!(s.agents.get("main").unwrap().station, "summon");
    let kid = s.agents.values().find(|a| a.id != "main").expect("the sub-agent is in its parent's country").clone();
    assert_eq!((kid.station.as_str(), kid.status.as_str()), ("microscope", "working"));

    hermes_msg(&c, "kid", "assistant", None, None, Some("stop"));
    hermes_msg(&c, "top", "tool", None, Some("delegate_task"), None);
    hermes_msg(&c, "top", "assistant", None, None, Some("stop"));
    c.execute_batch("UPDATE sessions SET output_tokens = 90 WHERE id = 'top'").unwrap();
    let evs = h.poll(now());
    lab(&mut st, &evs, now());
    raw.extend(evs);
    let s = st.sessions.get(&sid).unwrap();
    assert_eq!(s.agents.get(&kid.id).unwrap().status, "done");
    let a = s.agents.get("main").unwrap();
    assert_eq!((a.status.as_str(), a.tokens["out"].as_f64()), ("idle", Some(90.0)));
    assert!(!stringify(&raw).contains(SECRET));

    c.execute_batch("UPDATE sessions SET ended_at = 1 WHERE id = 'top'").unwrap();
    lab(&mut st, &h.poll(now()), now());
    assert!(st.sessions.get(&sid).unwrap().ended);
    assert!(h.poll(now() + LINGER_MS + 1000.0).iter().any(|e| e["type"] == "session_gone"));
}

#[test]
fn hermes_leaves_a_closed_or_foreign_database_alone() {
    let tmp = TempDir::new("hermes");
    drop(hermes_db(tmp.path())); // closed cleanly: no -wal / -shm
    let names = || {
        let mut v: Vec<_> = std::fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        v.sort();
        v
    };
    let before = names();
    assert!(Hermes::new(tmp.path().to_path_buf()).poll(now()).is_empty());
    assert_eq!(names(), before, "nothing is created next to it");
    // another schema: quiet, no panic
    let tmp = TempDir::new("hermes");
    let c = rusqlite::Connection::open(tmp.path().join("state.db")).unwrap();
    c.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE messages (x)").unwrap();
    assert!(Hermes::new(tmp.path().to_path_buf()).poll(now()).is_empty());
}

// ------------------------------------------------------------------ missing agents, shared helpers

#[test]
fn missing_folders_give_nothing() {
    let tmp = TempDir::new("none");
    let no = tmp.path().join("nope");
    let roots = Roots { codex: Some(no.clone()), copilot: Some(no.clone()), hermes: vec![no], herdr: false };
    let mut src = roots.sources();
    assert_eq!(src.len(), 3);
    for s in &mut src {
        assert!(s.poll(now()).is_empty());
    }
    assert!(Roots::default().sources().is_empty());
}

#[test]
fn tools_keep_only_safe_words() {
    let t = tool_of("terminal", &json!({ "command": "git push https://u:p@h/x" }));
    assert_eq!((t.name.as_str(), t.station.as_str(), t.summary.as_str()), ("Bash", "rocket", "git push"));
    let t = tool_of("rg", &json!({ "pattern": SECRET }));
    assert_eq!((t.name.as_str(), t.summary.as_str()), ("Grep", "search"));
    let t = tool_of("mcp__shop__list_items", &json!({ "q": SECRET }));
    assert_eq!((t.station.as_str(), t.summary.as_str()), ("tube", "shop:list_items"));
    assert_eq!(tool_of("brand_new_tool", &Value::Null).station, "console");
}

#[test]
fn condense_adds_tokens_up_and_skips_finished_sub_agents() {
    let e = |aid: &str, ty: &str, x: Value| {
        let mut o = json!({ "ts": 1, "sid": "s", "aid": aid, "type": ty });
        o.as_object_mut().unwrap().extend(x.as_object().unwrap().clone());
        o
    };
    let evs = condense(vec![
        e("main", "session", json!({})),
        e("main", "usage", json!({ "tokens": { "outDelta": 3 } })),
        e("k", "agent_start", json!({})),
        e("main", "usage", json!({ "model": "m", "tokens": { "outDelta": 4 } })),
        e("k", "agent_stop", json!({})),
        e("main", "stop", json!({})),
    ]);
    assert_eq!(types(&evs), ["session", "usage", "stop"]);
    assert_eq!((evs[1]["tokens"]["outDelta"].as_f64(), evs[1]["model"].as_str()), (Some(7.0), Some("m")));
}

// ------------------------------------------------------------------ Herdr

fn pane(id: &str, kind: &str, status: &str, folder: &str) -> Pane {
    Pane {
        id: id.into(),
        kind: kind.into(),
        status: status.into(),
        folders: vec![folder.into()].into_iter().filter(|f: &String| !f.is_empty()).collect(),
        ..Default::default()
    }
}

struct World {
    st: State,
    m: Merge,
    t: f64,
}
impl World {
    fn new() -> Self {
        Self { st: State::new(), m: Merge::default(), t: 1_000_000.0 }
    }
    fn ev(&mut self, sid: &str, ty: &str, x: Value) {
        let mut o = json!({ "ts": self.t, "sid": sid, "aid": "main", "type": ty });
        o.as_object_mut().unwrap().extend(x.as_object().unwrap().clone());
        lab(&mut self.st, &[o], self.t);
    }
    fn see(&mut self, list: &[Pane]) -> Vec<Value> {
        self.t += 2500.0;
        let evs = self.m.update(&self.st, list, self.t);
        lab(&mut self.st, &evs, self.t);
        evs
    }
    fn ids(&self) -> Vec<String> {
        self.st.sessions.keys().into_iter().map(str::to_string).collect()
    }
    fn status(&self, sid: &str) -> String {
        self.st.sessions.get(sid).unwrap().agents.get("main").unwrap().status.clone()
    }
}

#[test]
fn herdr_json() {
    let home = agent_lab::agents::home_dir().unwrap();
    let text = json!({ "id": "x", "result": { "type": "agent_list", "agents": [
        { "agent": "gemini", "agent_status": "blocked", "cwd": "/srv/invented/site/", "pane_id": "w1:p2",
          "terminal_title_stripped": SECRET, "agent_session": { "source": "x", "agent": "gemini", "kind": "id", "value": "abc" } },
        { "agent": "claude", "agent_status": "idle", "cwd": home, "pane_id": "w1:p3", "name": "helper" },
        { "agent": null, "agent_status": "unknown", "pane_id": "w1:p4" },
        { "agent": "pi", "agent_status": "idle" },
    ] } })
    .to_string();
    let v = parse(&text).unwrap();
    assert_eq!(v.len(), 2, "no kind or no pane id: skipped");
    assert_eq!((v[0].kind.as_str(), v[0].status.as_str(), v[0].session.as_str()), ("gemini", "blocked", "abc"));
    assert_eq!(v[0].folders, ["site"]);
    assert_eq!((v[1].name.as_str(), v[1].folders.len()), ("helper", 0), "the home folder says nothing");
    assert!(parse(r#"{"error":{"code":"server_not_running"}}"#).is_none());
    assert!(parse("not json").is_none());
}

#[test]
fn an_agent_only_herdr_knows_gets_its_own_character() {
    let mut w = World::new();
    let mut p = pane("w1:p2", "gemini", "working", "site");
    p.title = SECRET.into();
    let evs = w.see(&[p.clone(), pane("w1:p3", "somethingnew", "unknown", "")]);
    assert!(!stringify(&evs).contains(SECRET), "titles are never published");
    let s = w.st.sessions.get("herdr-gemini-w1-p2").unwrap();
    assert_eq!((s.agent.as_deref(), s.label.as_str()), (Some("gemini"), "site"));
    assert_eq!(w.status("herdr-gemini-w1-p2"), "working");
    let s = w.st.sessions.get("herdr-somethingnew-w1-p3").unwrap();
    assert_eq!((s.agent.as_deref(), s.label.as_str()), (Some("somethingnew"), "somethingnew"));

    let one = |st: &str| [pane("w1:p2", "gemini", st, "site")];
    w.see(&one("blocked"));
    assert_eq!(w.status("herdr-gemini-w1-p2"), "waiting");
    assert!(w.see(&one("blocked")).iter().all(|e| e["sid"] != "herdr-gemini-w1-p2"), "said once");
    w.see(&one("done"));
    assert_eq!(w.status("herdr-gemini-w1-p2"), "idle");
    w.see(&one("working"));
    w.t += 30_000.0;
    assert_eq!(types(&w.see(&one("working"))), ["think"], "still working");
    // the pane closes: the session ends, then leaves
    w.see(&[]);
    assert!(w.st.sessions.get("herdr-gemini-w1-p2").unwrap().ended);
    w.t += LINGER_MS;
    w.see(&[]);
    assert!(w.st.sessions.is_empty());
}

#[test]
fn an_agent_seen_twice_is_one_character() {
    let mut w = World::new();
    w.ev("claude-session", "session", json!({ "cwd": "app" }));
    w.ev("codex-p1", "session", json!({ "cwd": "shop", "agent": "codex" }));
    w.ev("codex-p2", "session", json!({ "cwd": "api", "agent": "codex" }));
    w.ev("codex-bg-p3", "session", json!({ "cwd": "api", "agent": "codex" }));
    // Herdr's folder for Claude can be where the shell started, not where Claude works
    let list = |st: &str| {
        [pane("a", "claude", st, "elsewhere"), pane("b", "codex", st, "api"), pane("c", "codex", st, "shop")]
    };
    assert!(w.see(&list("working")).is_empty());
    assert_eq!(w.st.sessions.len(), 4);
    // what no log says: the approval. Claude Code's own hooks say it, so it is left alone
    let evs = w.see(&list("blocked"));
    let ids: Vec<&str> = evs.iter().map(|e| e["sid"].as_str().unwrap()).collect();
    assert_eq!((types(&evs), ids), (vec!["wait", "wait"], vec!["codex-p2", "codex-p1"]));
    assert!(w.st.sessions.get("claude-session").unwrap().agent.is_none());
    w.see(&list("working"));
    assert_eq!(w.status("codex-p1"), "working");
    // the terminal closes: Codex has no record of that, Herdr does
    w.see(&[pane("b", "codex", "idle", "api")]);
    assert!(w.st.sessions.get("codex-p1").unwrap().ended && !w.st.sessions.get("claude-session").unwrap().ended);
}

#[test]
fn a_session_id_from_herdr_wins_and_a_late_log_takes_over() {
    let mut w = World::new();
    let mut p = pane("a", "codex", "working", "shop");
    p.session = "thread-9".into();
    w.see(&[p.clone()]);
    assert_eq!(w.ids(), ["herdr-codex-a"]);
    w.ev(&session_id("codex", "thread-9", false), "session", json!({ "cwd": "moved", "agent": "codex" }));
    w.see(&[p.clone()]);
    assert_eq!(w.ids(), [session_id("codex", "thread-9", false)], "the stand-in made way");
    assert!(w.see(&[p]).is_empty());
}

#[tokio::test]
async fn the_server_ties_panes_and_never_names_a_foreign_session_after_a_claude_project() {
    let tmp = TempDir::new("lab");
    let s = server_util::start_with(server_util::opts(tmp.path()), |l| l.tail_project = Some("-srv-proj".into())).await;
    s.h.publish(vec![json!({ "sid": "codex-p1", "aid": "main", "type": "session", "agent": "codex", "cwd": "shop" })]);
    s.h.with(|l| {
        l.herdr_seen(&[pane("a", "codex", "blocked", "shop"), pane("b", "amp", "working", "x")]);
        l.sync();
    })
    .await;
    let st = s.h.hello(true).await.unwrap().state;
    let ses = st["sessions"].as_object().unwrap();
    assert_eq!(ses.keys().collect::<Vec<_>>(), ["codex-p1", "herdr-amp-b"]);
    assert_eq!(ses["codex-p1"]["agents"]["main"]["status"], "waiting");
    assert!(ses.values().all(|s| s.get("country").is_none()));
    s.h.close().await;
}
