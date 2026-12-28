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
fn restart_brings_the_finished_agents_of_a_run_that_goes_on_back_once_and_as_finished() {
    let f = fixture(&[
        ("b1", "Build", "build", Result),
        ("b2", "Build", "docs", Running),
        ("v1", "Verify", "final-verify", Running),
    ]);
    append(&f.journal(), &(l(json!({ "type": "result", "agentId": "b2", "ok": false })) + "\n"));
    let mut lab = Lab::new();
    lab.backfill(&f.root, None);
    let row = |lab: &Lab, aid: &str| {
        let a = lab.agent(&f.sid, aid);
        let outcome = a.extra.get("outcome").and_then(Value::as_str).unwrap_or("").to_string();
        [a.status.clone(), a.label.clone(), a.phase.clone(), outcome]
    };
    assert_eq!(row(&lab, "b1"), ["done", "build", "Build", ""]);
    assert_eq!(row(&lab, "b2"), ["done", "docs", "Build", "failed"]);
    assert_eq!(row(&lab, "v1"), ["working", "final-verify", "Verify", ""]);
    lab.sync(); // the name and state of the run
    assert!(lab.sync().is_empty(), "nothing is told again");
    // it ended when its transcript did
    let ended =
        (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + 60) as f64 * 1e3;
    set_mtime(&f.wf.join("agent-b1.jsonl"), ended);
    let look = |lab: &mut Lab| {
        sync(&lab.state, &lab.transcripts, &mut lab.synced, &mut lab.journals, AGENT_IDLE_MS, ended + 5e3)
    };
    lab.state.sessions.get_mut(&f.sid).unwrap().agents.remove("b1");
    let evs = look(&mut lab);
    let types: Vec<(String, String)> = evs.iter().map(|e| (s(e, "aid"), s(e, "type"))).collect();
    assert_eq!(types, [("b1".into(), "agent_start".into()), ("b1".into(), "agent_stop".into())]);
    assert_eq!(evs[1]["ts"].as_f64(), Some(ended));
    // one that has left the roster since then stays in the timeline only
    lab.state.sessions.get_mut(&f.sid).unwrap().retired.push(json!({ "id": "b1" }));
    assert!(look(&mut lab).is_empty());
    // once the run is over nobody comes back
    lab.state.sessions.get_mut(&f.sid).unwrap().retired.clear();
    f.end_run_at("completed", ended + 4e3);
    assert!(look(&mut lab).iter().all(|e| s(e, "aid") != "b1"));
}

#[test]
fn agent_at_work_for_longer_than_the_idle_time_stays_after_a_restart() {
    let f = fixture(&[("v1", "Verify", "final-verify", Running)]);
    let p1 = f.session_dir.join("subagents/agent-p1.jsonl");
    write(&p1, &(working("p1") + "\n"));
    let min = 60e3;
    let now =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as f64 * 1e3 + 45.0 * min;
    set_mtime(&p1, now - min);
    set_mtime(&f.wf.join("agent-v1.jsonl"), now - min);
    let mut lab = Lab::new();
    lab.transcripts.insert(f.sid.clone(), f.dir.join("sess1.jsonl"));
    lab.state.sessions.insert(f.sid.clone(), Session { id: f.sid.clone(), ..Default::default() });
    let evs = sync(&lab.state, &lab.transcripts, &mut lab.synced, &mut lab.journals, AGENT_IDLE_MS, now);
    for raw in &evs {
        let ev = agent_lab::mapping::sanitize(raw, now).unwrap();
        agent_lab::state::apply(&mut lab.state, &ev, now);
    }
    for aid in ["v1", "p1"] {
        assert!(now - lab.agent(&f.sid, aid).last_at.0 > 40.0 * min, "all that is known of it is when it began");
    }
    let mut sweep_at = |now: f64| sweep(&lab.state, &lab.transcripts, &mut lab.journals, AGENT_IDLE_MS, now);
    assert!(sweep_at(now + 1e3).is_empty());
    assert_eq!(sweep_at(now + 21.0 * min).len(), 2, "until they write no more");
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
    let mut team: Vec<_> = s.agents.iter().filter(|(k, _)| *k != "main").map(|(k, a)| (&**k, &*a.status)).collect();
    team.sort();
    assert_eq!(team, [("b1", "done"), ("v1", "working")]);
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
fn steps_still_to_come_are_told_once_when_the_run_is_first_seen() {
    let f = fixture(&[("a1", "Check", "check", Running)]);
    let mut lab = Lab::new();
    let script = f.session_dir.join("workflows/scripts").join(format!("release-{}.js", f.run));
    let mut steps: Vec<String> = ["Build", "Check", "", "Build", "Ship token=abc123def456"].map(String::from).to_vec();
    steps.extend((0..30).map(|i| format!("S{i}")));
    let phases: Vec<Value> = steps.iter().map(|t| json!({ "title": t })).collect();
    write(&script, &format!("export const meta = {{ name: 'release', phases: {} }}\n", l(json!(phases))));
    lab.backfill(&f.root, None);
    let rows = |lab: &Lab| -> Vec<[String; 4]> {
        let rows = &lab.state.sessions.get(&f.sid).unwrap().workflow;
        rows.iter().map(|e| [s(e, "batch"), s(e, "label"), s(e, "phase"), s(e, "runState")]).collect()
    };
    assert_eq!([lab.sync().len(), lab.sync().len()], [24, 0]);
    let told = rows(&lab);
    assert_eq!(told[0], [f.run.as_str(), "release", "Build", "running"]);
    assert_eq!(told[1], [f.run.as_str(), "", "Check", ""]);
    assert!(told[2][2].starts_with("Ship ") && !told[2][2].contains("abc123def456"), "{}", told[2][2]);
    assert_eq!((told[3][2].as_str(), told[23][2].as_str()), ("S0", "S20"));
    // a run that ended before the lab saw it tells no steps
    f.end_run("completed");
    assert_eq!(lab.sync().len(), 2, "the agent stops, the run is done");
    lab.state.sessions.get_mut(&f.sid).unwrap().workflow.clear();
    assert_eq!(lab.sync().len(), 1);
    assert_eq!(rows(&lab), [[f.run.as_str(), "release", "", "done"]]);
}

#[test]
fn run_is_running_until_its_file_says_how_it_ended_and_is_named_once_by_its_script_or_by_that_file() {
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
    assert_eq!([lab.sync().len(), lab.sync().len()], [1, 0], "no name known yet");
    write(&script, "");
    assert_eq!([lab.sync().len(), lab.sync().len()], [1, 0]);
    assert_eq!(rows(&lab), [[f.run.as_str(), "", "running"], [f.run.as_str(), "release-notes", ""]]);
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
    assert!(aids(&lab.sync(), "agent_start").is_empty());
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

#[test]
fn every_profile_is_read_and_a_session_keeps_the_folder_it_was_started_in() {
    let home = std::env::temp_dir().join(format!("lab-profiles-{}", std::process::id()));
    let line = |cwd: &str| {
        format!(
            "{}\n",
            serde_json::json!({ "type": "assistant", "cwd": cwd, "gitBranch": "main",
                "message": { "model": "claude-opus-5-5", "usage": { "input_tokens": 10 }, "content": [] } })
        )
    };
    for (profile, sid) in [(".claude", "one"), (".claude-work", "two"), (".other", "three")] {
        let d = home.join(profile).join("projects").join("-home-u-my-app");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join(format!("{sid}.jsonl")), line("/home/u/my-app") + &line("/home/u/my-app/web")).unwrap();
    }
    let root = home.join(".claude").join("projects");
    // "closed" is not among the sessions Claude Code has open
    std::fs::write(root.join("-home-u-my-app").join("closed.jsonl"), line("/home/u/my-app")).unwrap();
    let open = home.join(".claude").join("sessions");
    std::fs::create_dir_all(&open).unwrap();
    std::fs::write(open.join(format!("{}.json", std::process::id())), r#"{"sessionId":"one"}"#).unwrap();
    let state = State::default();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as f64;
    let mut transcripts = Default::default();
    let mut seen: Vec<(String, String)> = backfill(&root, None, &state, &mut transcripts, now + 1000.0)
        .iter()
        .map(|e| (e["sid"].as_str().unwrap().into(), e["cwd"].as_str().unwrap().into()))
        .collect();
    seen.sort();
    std::fs::remove_dir_all(&home).unwrap();
    assert_eq!(seen, [("one".into(), "my-app".into()), ("two".into(), "my-app".into())]);
}
