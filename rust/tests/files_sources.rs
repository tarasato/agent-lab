//! The server.mjs parts of test/workflow.test.mjs (backfill / sync / sweep), rewritten against the
//! pure producers in sources.rs, plus labAgents. `publish` = sanitizeEvent + applyEvent, as server.mjs.

#[path = "fixtures/files/common.rs"]
mod common;

use agent_lab::sources::{backfill, lab_agents, sweep, sync, Transcripts, AGENT_IDLE_MS, SYNCED_MAX};
use agent_lab::state::{Agent, Session, State};
use agent_lab::workflow::JournalCache;
use common::AgentState::*;
use common::*;
use indexmap::IndexSet;
use serde_json::{json, Value};

fn publish(state: &mut State, evs: &[Value]) {
    for raw in evs {
        if let Some(ev) = agent_lab::mapping::sanitize(raw, NOW) {
            agent_lab::state::apply(state, &ev, NOW);
        }
    }
}

struct Lab {
    state: State,
    transcripts: Transcripts,
    synced: IndexSet<String>,
    journals: JournalCache,
}

impl Lab {
    fn new() -> Lab {
        Lab {
            state: State::new(),
            transcripts: Transcripts::new(),
            synced: IndexSet::new(),
            journals: JournalCache::new(),
        }
    }
    fn sync(&mut self) -> Vec<Value> {
        let out = sync(&self.state, &self.transcripts, &mut self.synced, &mut self.journals, AGENT_IDLE_MS, NOW);
        publish(&mut self.state, &out);
        out
    }
    fn sweep(&mut self) -> Vec<Value> {
        let out = sweep(&self.state, &self.transcripts, &mut self.journals, AGENT_IDLE_MS, NOW);
        publish(&mut self.state, &out);
        out
    }
    fn backfill(&mut self, root: &std::path::Path, skip: Option<&str>) -> Vec<Value> {
        let evs = backfill(root, skip, &self.state, &mut self.transcripts, NOW);
        publish(&mut self.state, &evs);
        self.sync();
        evs
    }
    fn agent(&self, sid: &str, aid: &str) -> &Agent {
        self.state.sessions.get(sid).unwrap().agents.get(aid).unwrap()
    }
}

#[test]
fn workflow_results_and_final_state_are_safe_and_idempotent() {
    let f = fixture(&[("a", "", "job", Running)]);
    let mut lab = Lab::new();
    lab.backfill(&f.root, None);
    assert_eq!(lab.agent(&f.sid, "a").batch, f.run);
    append(&f.journal(), &(l(json!({"type":"result", "agentId":"a", "ok":false, "result":"private"})) + "\n"));
    f.end_run("cancelled");
    let evs = lab.sync();
    assert!(!l(json!(evs)).contains("private"));
    assert_eq!(lab.agent(&f.sid, "a").extra["outcome"], "failed");
    assert_eq!(lab.state.sessions.get(&f.sid).unwrap().workflow[0]["runState"], "stopped");
    assert!(lab.sync().is_empty());
}

#[test]
fn backfill_rebuilds_head_and_running_workflow_agents() {
    let f = fixture(&[("b1", "Build", "build", Result), ("v1", "Verify", "final-verify", Running)]);
    let mut lab = Lab::new();
    let evs = lab.backfill(&f.root, None);
    assert_eq!(
        l(Value::Array(evs)),
        format!(r#"[{{"ts":{NOW},"sid":"sess1","aid":"main","type":"usage","tokens":{{"ctx":10}},"cwd":"proj"}}]"#)
    );
    assert_eq!(lab.transcripts.get("sess1"), Some(&f.dir.join("sess1.jsonl")));
    let s = lab.state.sessions.get(&f.sid).expect("session rebuilt");
    assert_eq!(s.label, "proj");
    assert!(s.agents.contains_key("main"));
    assert_eq!(
        s.agents.keys().into_iter().filter(|k| *k != "main").collect::<Vec<_>>(),
        ["v1"],
        "finished agent is not brought back"
    );
    let v1 = lab.agent(&f.sid, "v1");
    assert_eq!([v1.status.as_str(), v1.label.as_str(), v1.phase.as_str()], ["working", "final-verify", "Verify"]);
    // hook fallback: no SubagentStart / SubagentStop hooks for workflow agents -> journal drives them
    write(&f.wf.join("agent-w2.meta.json"), &l(json!({ "description": "second", "workflowPhase": "Verify" })));
    write(&f.wf.join("agent-w2.jsonl"), &(working("w2") + "\n"));
    append(
        &f.journal(),
        &(l(json!({ "type": "started", "agentId": "w2", "label": "second", "phase": "Verify" })) + "\n"),
    );
    lab.sync();
    assert_eq!(lab.agent(&f.sid, "w2").status, "working");
    append(&f.journal(), &(l(json!({ "type": "result", "agentId": "v1" })) + "\n"));
    lab.sync();
    assert_eq!(lab.agent(&f.sid, "v1").status, "done");
    assert_eq!(lab.agent(&f.sid, "w2").status, "working");
    f.end_run("completed");
    lab.sweep();
    assert_eq!(lab.agent(&f.sid, "w2").status, "done", "sweep closes agents of an ended run");
}

#[test]
fn resumed_run_shows_its_agents_again() {
    let f = fixture(&[("k1", "Check", "check one", Running)]);
    let mut lab = Lab::new();
    lab.backfill(&f.root, None);
    f.end_run("killed");
    lab.sync();
    assert_eq!(lab.agent(&f.sid, "k1").status, "done");
    // resumed under the same id, the old run file is still there
    f.work_at("n1", "check two", "Check", NOW + 60e3);
    lab.sync();
    lab.sync();
    assert!(lab.sweep().is_empty(), "neither sync nor sweep closes it");
    assert_eq!((lab.agent(&f.sid, "n1").status.as_str(), lab.agent(&f.sid, "k1").status.as_str()), ("working", "done"));
    f.end_run_at("completed", NOW + 120e3);
    lab.sync();
    assert_eq!(lab.agent(&f.sid, "n1").status, "done");
    let states: Vec<String> =
        lab.state.sessions.get(&f.sid).unwrap().workflow.iter().map(|e| s(e, "runState")).collect();
    assert_eq!(states, ["stopped", "running", "done"], "the run card opens again");
}

#[test]
fn run_is_named_once_by_its_script_or_by_its_run_file() {
    let f = fixture(&[("a1", "Build", "build", Running)]);
    let mut lab = Lab::new();
    let workflows = f.session_dir.join("workflows");
    let script = workflows.join("scripts").join(format!("release-notes-{}.js", f.run));
    write(&workflows.join("scripts/other-wf_run2.js"), "");
    lab.backfill(&f.root, None);
    let rows = |lab: &Lab| -> Vec<[String; 3]> {
        let rows = &lab.state.sessions.get(&f.sid).unwrap().workflow;
        rows.iter().map(|e| [s(e, "batch"), s(e, "label"), s(e, "runState")]).collect()
    };
    assert!(lab.sync().is_empty(), "no name known, nothing to tell");
    write(&script, "");
    assert_eq!([lab.sync().len(), lab.sync().len()], [1, 0]);
    assert_eq!(rows(&lab), [[f.run.as_str(), "release-notes", ""]]);
    // launched again from the script of another run: only the run file knows the name
    std::fs::remove_file(&script).unwrap();
    lab.state.sessions.get_mut(&f.sid).unwrap().workflow.clear();
    let name = format!("notes token=abc123def456 {}", "and more ".repeat(9));
    write(&workflows.join(format!("{}.json", f.run)), &l(json!({ "status": "completed", "workflowName": name })));
    assert_eq!([lab.sync().len(), lab.sync().len()], [2, 0]);
    let label = lab.journals.run_name(&f.session_dir, &f.run);
    assert_eq!(rows(&lab), [[f.run.as_str(), label.as_str(), "done"]]);
    assert!(label.starts_with("notes ") && label.ends_with('…') && !label.contains("abc123def456"), "{label}");
}

#[test]
fn backfill_window_skip_and_max_sessions() {
    let tmp = TempDir::new("agentlab-bf-");
    let root = tmp.path();
    // 14 recent sessions over two projects + one old one + one in the skipped project
    for i in 0..14 {
        let p = root.join(if i % 2 == 0 { "p-a" } else { "p-b" }).join(format!("s{i:02}.jsonl"));
        write(&p, "{}\n");
        set_mtime(&p, NOW - 1000.0 * i as f64);
    }
    write(&root.join("p-a/old.jsonl"), "{}\n");
    set_mtime(&root.join("p-a/old.jsonl"), NOW - 31.0 * 60e3);
    write(&root.join("tailed/t1.jsonl"), "{}\n");
    let mut transcripts = Transcripts::new();
    let state = State::new();
    let evs = backfill(root, Some("tailed"), &state, &mut transcripts, NOW);
    let sids: Vec<String> = evs.iter().map(|e| s(e, "sid")).collect();
    assert_eq!(sids, (0..12).map(|i| format!("s{i:02}")).collect::<Vec<_>>(), "newest MAX_SESSIONS, newest first");
    assert_eq!(evs[3]["ts"].as_f64(), Some(NOW - 3000.0));
    assert_eq!(transcripts.len(), 12);
    assert!(backfill(&root.join("missing"), None, &state, &mut transcripts, NOW).is_empty());
}

#[test]
fn sync_sorts_by_ts_and_backfills_plain_agents_once() {
    let f = fixture(&[("v1", "Verify", "final-verify", Running)]);
    let sub = f.session_dir.join("subagents");
    write(&sub.join("agent-p1.jsonl"), &(working("p1") + "\n"));
    let mut lab = Lab::new();
    lab.transcripts.insert(f.sid.clone(), f.dir.join("sess1.jsonl"));
    publish(
        &mut lab.state,
        &[json!({ "ts": NOW, "sid": f.sid, "aid": "main", "type": "usage", "tokens": { "ctx": 1 } })],
    );
    let out = lab.sync();
    let mut got: Vec<String> = out.iter().map(|e| s(e, "aid")).collect();
    got.sort();
    assert_eq!(got, ["p1", "v1"]);
    let ts: Vec<f64> = out.iter().map(|e| e["ts"].as_f64().unwrap()).collect();
    assert!(ts.windows(2).all(|w| w[0] <= w[1]) && ts.iter().all(|t| *t <= NOW));
    // a second plain agent after the first sync is left to the hooks
    write(&sub.join("agent-p2.jsonl"), &(working("p2") + "\n"));
    assert!(lab.sync().is_empty());
    assert!(lab.synced.contains("sess1"));
    let _ = SYNCED_MAX;
}

#[test]
fn hook_known_session_workflow_agent_closed_by_journal_result() {
    let f = fixture(&[("v1", "Verify", "final-verify", Running)]);
    let mut lab = Lab::new();
    lab.transcripts.insert(f.sid.clone(), f.dir.join(format!("{}.jsonl", f.sid)));
    publish(
        &mut lab.state,
        &[
            json!({ "ts": NOW, "sid": f.sid, "aid": "v1", "type": "tool_start", "tool": "Read", "station": "microscope", "summary": "a.ts" }),
        ],
    );
    assert_eq!(lab.agent(&f.sid, "v1").status, "working");
    assert!(lab.sweep().is_empty());
    assert_eq!(lab.agent(&f.sid, "v1").status, "working");
    append(&f.journal(), &(l(json!({ "type": "result", "agentId": "v1" })) + "\n"));
    let out = lab.sweep();
    assert_eq!(l(Value::Array(out)), format!(r#"[{{"ts":{NOW},"sid":"sess1","aid":"v1","type":"agent_stop"}}]"#));
    assert_eq!(lab.agent(&f.sid, "v1").status, "done");
}

/// A State built by hand (no reducer): sweep idles out, labAgents shape.
#[test]
fn sweep_idle_and_lab_agents_on_a_built_state() {
    let mut state = State::new();
    let mut s = Session { id: "s".into(), ..Default::default() };
    let agent = |id: &str, status: &str, last_at: f64| Agent {
        id: id.into(),
        sid: "s".into(),
        status: status.into(),
        tool: "Read".into(),
        station: "microscope".into(),
        summary: "a.ts".into(),
        since: agent_lab::js::JsNum(5.0),
        last_at: agent_lab::js::JsNum(last_at),
        ..Default::default()
    };
    s.agents.insert("main", agent("main", "idle", 0.0));
    s.agents.insert("old", agent("old", "working", NOW - AGENT_IDLE_MS - 1.0));
    s.agents.insert("new", agent("new", "working", NOW));
    s.agents.insert("gone", agent("gone", "done", 0.0));
    let mut a = agent("t", "working", NOW);
    a.extra.insert("toolAt".into(), json!(77));
    s.agents.insert("t", a);
    state.sessions.insert("s", s);
    let out = sweep(&state, &Transcripts::new(), &mut JournalCache::new(), AGENT_IDLE_MS, NOW);
    assert_eq!(out.iter().map(s_).collect::<Vec<_>>(), ["old"]);
    let la = lab_agents(&state);
    assert_eq!(la.iter().map(|a| a.aid.as_str()).collect::<Vec<_>>(), ["main", "old", "new", "gone", "t"]);
    assert_eq!((la[0].since, la[4].since), (5.0, 77.0));
    assert_eq!((la[1].tool.as_str(), la[1].station.as_str(), la[1].status.as_str()), ("Read", "microscope", "working"));
}

fn s_(e: &Value) -> String {
    s(e, "aid")
}
