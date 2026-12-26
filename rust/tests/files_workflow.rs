//! Port of test/workflow.test.mjs (journal / run / transcript liveness, the tailer parts).
//! The server.mjs parts (backfill / sync / sweep) are in files_sources.rs.

#[path = "fixtures/files/common.rs"]
mod common;

use agent_lab::workflow::{
    agent_finished, is_end_record, recent_sessions, script_phases, session_agents, transcript_ended, JournalCache,
    TRANSCRIPT_END_BYTES,
};
use common::AgentState::*;
use common::*;
use serde_json::json;
use std::collections::BTreeMap;

const IDLE: f64 = 15.0 * 60.0 * 1000.0;

#[test]
fn journal_cache_run_status_and_transcript_end_markers() {
    let f = fixture(&[("a1", "Build", "build", Result), ("a2", "Verify", "verify", Running)]);
    let mut jc = JournalCache::new();
    let j = jc.read(&f.journal());
    assert_eq!(j.started.keys().collect::<Vec<_>>(), ["a1", "a2"]);
    assert_eq!(j.started["a1"].label, "build");
    assert_eq!(j.results.iter().collect::<Vec<_>>(), ["a1"]);
    append(&f.journal(), &(l(json!({ "type": "result", "agentId": "a2" })) + "\n"));
    assert_eq!(jc.read(&f.journal()).results.iter().collect::<Vec<_>>(), ["a1", "a2"], "appended result is seen");
    assert!(!jc.run_ended(&f.session_dir, &f.run, NOW), "no run file yet");
    f.end_run("running");
    assert!(!jc.run_ended(&f.session_dir, &f.run, NOW));
    write(
        &f.session_dir.join("workflows").join(format!("{}.json", f.run)),
        &l(json!({ "status": "completed", "extra": "x" })),
    );
    assert!(jc.run_ended(&f.session_dir, &f.run, NOW));
    assert!(transcript_ended(&f.wf.join("agent-a1.jsonl"), false, TRANSCRIPT_END_BYTES), "toolEndsTurn record ends it");
    assert!(!transcript_ended(&f.wf.join("agent-a2.jsonl"), false, TRANSCRIPT_END_BYTES));
    // plain sub-agent ending with an end_turn reply
    let p = f.dir.join("plain.jsonl");
    write(
        &p,
        &(l(
            json!({ "type": "assistant", "message": { "stop_reason": "end_turn", "content": [{ "type": "text", "text": "done" }] } }),
        ) + "\n"),
    );
    assert!(!transcript_ended(&p, false, TRANSCRIPT_END_BYTES), "end_turn only counts when asked");
    assert!(transcript_ended(&p, true, TRANSCRIPT_END_BYTES));
}

#[test]
fn run_left_without_a_run_file_is_stopped_once_its_agents_went_quiet() {
    let f = fixture(&[("a1", "Build", "build", Running), ("a2", "Build", "docs", Running)]);
    let look = || -> Vec<&str> {
        let recs = session_agents(&f.dir, &f.sid, &mut JournalCache::new(), 1000.0, NOW, true);
        recs.iter().map(|r| r.run_state).collect()
    };
    set_mtime(&f.wf.join("agent-a1.jsonl"), NOW - 5000.0);
    assert_eq!(look(), ["running", "running"], "one is still at work");
    set_mtime(&f.wf.join("agent-a2.jsonl"), NOW - 5000.0);
    assert_eq!(look(), ["stopped", "stopped"]);
    set_mtime(&f.wf.join("agent-a2.jsonl"), NOW);
    assert_eq!(look(), ["running", "running"], "and goes on when one writes again");
}

#[test]
fn steps_of_a_workflow_script_are_read_never_run() {
    let titles: [(&str, &[&str]); 10] = [
        ("", &[]),
        (r#"export const metal = { phases: [{ title: "no" }] }"#, &[]),
        (
            "export const meta = { name: 'x', phases: [{ title: 'Build' }, { title: 'Read', detail: 'title: no, {[' }] }",
            &["Build", "Read"],
        ),
        (
            "const meta = {\n  // phases: [{ title: \"old\" }],\n  \"phases\": [ /* ] } */ { model: `m`, \"title\": \"It\\'s, {2}: \\\"A\\\"\" }, // {\n    { title: `งาน` },\n  ],\n}",
            &["It's, {2}: \"A\"", "งาน"],
        ),
        (
            "const meta = { title: 'run', more: { phases: [{ title: 'deep' }] }, phases: [{ steps: [{ title: 'deeper' }], title: 'A' }] }\nconst x = { phases: [{ title: 'later' }] }",
            &["A"],
        ),
        ("const meta = { phases: [{ title: make('B') }, { title: 'C' }, { title: 'cut", &["B", "C", "cut"]),
        ("const meta = { phases: [{ title: 'D' } /* open", &["D"]),
        ("// const meta: see below\nexport const meta={phases:[{title:'E'}]}", &["E"]),
        ("const meta", &[]),
        ("const meta =", &[]),
    ];
    for (src, want) in titles {
        assert_eq!(script_phases(src), want, "{src}");
    }
}

#[test]
fn journal_cache_partial_lines_and_truncation() {
    let tmp = TempDir::new("agentlab-jc-");
    let j = tmp.path().join("journal.jsonl");
    let line = l(json!({ "type": "started", "agentId": "é1", "label": "x" })) + "\n";
    // partial line: only whole lines are decoded
    let full = l(json!({ "type": "started", "agentId": "a1", "label": "héllo" }));
    let (head, tail) = full.as_bytes().split_at(full.find('é').unwrap() + 1); // split inside 'é'
    std::fs::write(&j, [line.as_bytes(), head].concat()).unwrap();
    let mut jc = JournalCache::new();
    assert!(jc.read(&j).started.is_empty(), "unsafe id skipped, partial line kept");
    let mut f = std::fs::OpenOptions::new().append(true).open(&j).unwrap();
    std::io::Write::write_all(&mut f, &[tail, b"\n"].concat()).unwrap();
    assert_eq!(jc.read(&j).started["a1"].label, "héllo");
    // the whole name of an agent is kept (43 letters, a real one)
    let name = "write:leaver-file-write-fails-state-dropped";
    std::fs::write(&j, l(json!({ "type": "started", "agentId": "a1", "label": name })) + "\n").unwrap();
    assert_eq!(jc.read(&j).started["a1"].label, name);
    // truncated file: read again from 0
    std::fs::write(&j, l(json!({ "type": "result", "agentId": "b1" })) + "\n").unwrap();
    let r = jc.read(&j);
    assert!(r.started.is_empty());
    assert_eq!(r.results.iter().collect::<Vec<_>>(), ["b1"]);
}

#[test]
fn end_records() {
    assert!(is_end_record(&json!({ "type": "user", "toolEndsTurn": true }), false));
    assert!(!is_end_record(&json!({ "type": "user" }), true));
    let tool =
        json!({ "type": "assistant", "message": { "stop_reason": "end_turn", "content": [{ "type": "tool_use" }] } });
    assert!(!is_end_record(&tool, true));
    assert_eq!(agent_lab::workflow::end_record(&json!({ "type": "system" }), true), None);
    assert_eq!(agent_lab::workflow::end_record(&json!({ "type": "assistant" }), false), Some(false));
}

#[test]
fn session_agents_and_agent_finished() {
    let f = fixture(&[
        ("b1", "Build", "build", Result),
        ("r1", "Review", "review", EndedTranscript),
        ("v1", "Verify", "final-verify", Running),
    ]);
    let mut jc = JournalCache::new();
    let recs: BTreeMap<String, bool> =
        session_agents(&f.dir, &f.sid, &mut jc, IDLE, NOW, true).into_iter().map(|r| (r.aid, r.done)).collect();
    assert_eq!(recs, BTreeMap::from([("b1".into(), true), ("r1".into(), true), ("v1".into(), false)]));
    assert!(!agent_finished(&f.dir, &f.sid, "v1", &mut jc));
    assert!(agent_finished(&f.dir, &f.sid, "b1", &mut jc));
    assert!(!agent_finished(&f.dir, &f.sid, "../x", &mut jc), "ids are not paths");
    f.end_run("completed");
    assert!(
        session_agents(&f.dir, &f.sid, &mut jc, IDLE, NOW, true).iter().all(|r| r.done),
        "run ended -> every agent done"
    );
    assert!(agent_finished(&f.dir, &f.sid, "v1", &mut jc));
}

/// A stopped run goes on under the same id and its old run file is still there.
#[test]
fn resumed_run_is_running_until_its_file_is_written_again() {
    let f = fixture(&[("k1", "Check", "check one", Running), ("k2", "Check", "check two", Running)]);
    let mut jc = JournalCache::new();
    let mut look = || -> BTreeMap<String, (bool, &'static str, bool)> {
        session_agents(&f.dir, &f.sid, &mut jc, IDLE, NOW, true)
            .into_iter()
            .map(|r| {
                let finished = agent_finished(&f.dir, &f.sid, &r.aid, &mut jc);
                (r.aid, (r.done, r.run_state, finished))
            })
            .collect()
    };
    f.end_run("killed");
    // the last records of a stopped agent land just after the run file
    set_mtime(&f.wf.join("agent-k1.jsonl"), NOW + 109.0);
    let out = (true, "stopped", true);
    assert_eq!(look(), BTreeMap::from([("k1".into(), out), ("k2".into(), out)]));
    // resumed: k2 goes on in its old transcript, n1 is new, k1 does not come back
    f.work_at("k2", "check two", "Check", NOW + 60e3);
    f.work_at("n1", "check three", "Check", NOW + 60e3);
    let (gone, at_work) = ((true, "running", true), (false, "running", false));
    assert_eq!(look(), BTreeMap::from([("k1".into(), gone), ("k2".into(), at_work), ("n1".into(), at_work)]));
    f.end_run_at("completed", NOW + 120e3);
    let out = (true, "done", true);
    assert_eq!(look(), BTreeMap::from([("k1".into(), out), ("k2".into(), out), ("n1".into(), out)]));
}

#[test]
fn session_agents_stale_plain_and_times() {
    let f = fixture(&[("v1", "Verify", "final-verify", Running)]);
    let sub = f.session_dir.join("subagents");
    write(&sub.join("agent-p1.jsonl"), &(working("p1") + "\n"));
    set_mtime(&sub.join("agent-p1.jsonl"), NOW - IDLE - 1.5);
    let mut jc = JournalCache::new();
    let recs = session_agents(&f.dir, &f.sid, &mut jc, IDLE, NOW, true);
    let p1 = recs.iter().find(|r| r.aid == "p1").unwrap();
    assert!(p1.stale && !p1.done && p1.run.is_empty());
    assert_eq!(p1.mtime, NOW - IDLE - 1.5, "fractional mtimeMs");
    assert!(p1.birth > 0.0);
    let v1 = recs.iter().find(|r| r.aid == "v1").unwrap();
    assert_eq!((v1.run.as_str(), v1.stale), ("wf_run1", false));
    // plain = false leaves plain sub-agents out
    assert!(session_agents(&f.dir, &f.sid, &mut jc, IDLE, NOW, false).iter().all(|r| r.aid != "p1"));
    assert!(session_agents(&f.dir, "../x", &mut jc, IDLE, NOW, true).is_empty());
    // start_event: label / type / phase / batch from the meta
    let ev = agent_lab::workflow::start_event(&f.sid, v1, 5.0);
    assert_eq!(
        l(ev),
        r#"{"ts":5,"sid":"sess1","aid":"v1","type":"agent_start","label":"final-verify","agentType":"workflow-subagent","phase":"Verify","batch":"wf_run1"}"#
    );
}

#[test]
fn recent_sessions_window_and_order() {
    let tmp = TempDir::new("agentlab-recent-");
    let d = tmp.path();
    for (sid, age) in [("a", 10.0), ("b", 5.0), ("c", 1000.0), ("bad.id", 1.0)] {
        write(&d.join(format!("{sid}.jsonl")), "{}\n");
        set_mtime(&d.join(format!("{sid}.jsonl")), NOW - age);
    }
    write(&d.join("x.txt"), "");
    let r: Vec<String> = recent_sessions(d, 100.0, NOW).into_iter().map(|r| r.sid).collect();
    assert_eq!(r, ["b", "a"]);
}

#[test]
fn tail_finished_workflow_agents_never_walk_in_live_ones_leave() {
    let f = fixture(&[
        ("b1", "Build", "build", Result),
        ("r1", "Review", "review", EndedTranscript),
        ("x1", "Fix", "fix", Running),
        ("i1", "Integrate", "integrate", Running),
        ("v1", "Verify", "final-verify", Running),
    ]);
    let (_vc, clock) = clock();
    let (mut t, got) = tailer(&f.dir, clock);
    t.start(None);
    let started = || aids(&got.lock().unwrap(), "agent_start");
    let stopped = || aids(&got.lock().unwrap(), "agent_stop");
    assert_eq!(started(), ["i1", "v1", "x1"], "only running agents are backfilled");
    // x1 gets its journal result, i1 writes its final StructuredOutput result
    append(&f.journal(), &(l(json!({ "type": "result", "agentId": "x1" })) + "\n"));
    append(&f.wf.join("agent-i1.jsonl"), &(finished() + "\n"));
    rounds(&mut t, 1);
    assert_eq!(stopped(), ["i1", "x1"]);
    // a new agent of a later phase appears while the run goes on
    write(&f.wf.join("agent-n1.meta.json"), &l(json!({ "description": "late", "workflowPhase": "Verify" })));
    write(&f.wf.join("agent-n1.jsonl"), &(working("n1") + "\n"));
    rounds(&mut t, 1);
    assert!(started().contains(&"n1".to_string()));
    // the whole run ends: everyone still inside leaves
    f.end_run("completed");
    rounds(&mut t, 1);
    t.stop();
    assert_eq!(stopped(), ["i1", "n1", "v1", "x1"]);
}

#[test]
fn tail_new_agents_of_a_resumed_run_walk_in() {
    let f = fixture(&[("k1", "Check", "check one", Running)]);
    let (_vc, clock) = clock();
    let (mut t, got) = tailer(&f.dir, clock);
    t.start(None);
    let started = || aids(&got.lock().unwrap(), "agent_start");
    let stopped = || aids(&got.lock().unwrap(), "agent_stop");
    f.end_run("killed");
    rounds(&mut t, 1);
    assert_eq!((started(), stopped()), (vec!["k1".to_string()], vec!["k1".to_string()]));
    // resumed under the same id, the old run file is still there
    f.work_at("n1", "check two", "Check", NOW + 60e3);
    rounds(&mut t, 2);
    assert_eq!((started(), stopped()), (vec!["k1".to_string(), "n1".to_string()], vec!["k1".to_string()]));
    f.end_run_at("completed", NOW + 120e3);
    rounds(&mut t, 1);
    t.stop();
    assert_eq!(stopped(), ["k1", "n1"]);
}

#[test]
fn tail_plain_sub_agent_comes_back_when_resumed() {
    let f = fixture(&[]);
    let sub = f.session_dir.join("subagents");
    write(&sub.join("agent-p1.meta.json"), &l(json!({ "agentType": "general-purpose", "description": "plain one" })));
    write(&sub.join("agent-p1.jsonl"), &(working("p1") + "\n"));
    // p2 already ended when the tailer starts: stays out until it is resumed
    write(&sub.join("agent-p2.jsonl"), &(working("p2") + "\n" + &end_turn("p2e") + "\n"));
    let (_vc, clock) = clock();
    let (mut t, got) = tailer(&f.dir, clock);
    t.start(None);
    let of = |typ: &str, aid: &str| count(&got.lock().unwrap(), typ, aid);
    assert_eq!(of("agent_start", "p1"), 1);
    assert_eq!(of("agent_start", "p2"), 0, "ended plain agent does not walk in");
    append(&sub.join("agent-p1.jsonl"), &(end_turn("p1e") + "\n"));
    rounds(&mut t, 1);
    assert_eq!(of("agent_stop", "p1"), 1, "end_turn closes it");
    // a trailing end record while it is out does not bring it back
    append(&sub.join("agent-p1.jsonl"), &(end_turn("p1f") + "\n"));
    rounds(&mut t, 1);
    assert_eq!(of("agent_start", "p1"), 1);
    // resumed: the coordinator's message and more work land in the same file
    append(&sub.join("agent-p1.jsonl"), &(resume_msg() + "\n" + &working("p1r") + "\n"));
    append(&sub.join("agent-p2.jsonl"), &(resume_msg() + "\n" + &working("p2r") + "\n"));
    rounds(&mut t, 1);
    assert_eq!(of("agent_start", "p1"), 2, "p1 walks back in");
    assert_eq!(of("agent_start", "p2"), 1, "p2 walks in on resume");
    let g = got.lock().unwrap().clone();
    let last_start = g.iter().rposition(|e| s(e, "type") == "agent_start" && s(e, "aid") == "p1").unwrap();
    assert_eq!(s(&g[last_start], "label"), "plain one", "label kept");
    let i_tool = g.iter().position(|e| s(e, "type") == "tool_start" && s(e, "toolUseId") == "tp1r");
    assert!(i_tool.is_some_and(|i| g[i].get("aid").unwrap() == "p1"), "resumed work is shown");
    assert!(g.iter().any(|e| s(e, "type") == "tool_start" && s(e, "aid") == "p2" && s(e, "toolUseId") == "tp2r"));
    assert!(last_start < i_tool.unwrap(), "agent_start comes before the resumed work");
    // and it can finish again
    append(&sub.join("agent-p1.jsonl"), &(end_turn("p1g") + "\n"));
    rounds(&mut t, 1);
    assert_eq!(of("agent_stop", "p1"), 2);
    t.stop();
}

#[test]
fn tail_dev_restart_ended_plain_agent_still_walks_back_in() {
    let f = fixture(&[]);
    let sub = f.session_dir.join("subagents");
    write(&sub.join("agent-p1.jsonl"), &(working("p1") + "\n"));
    let (_vc, clock) = clock();
    let (mut t1, got) = tailer(&f.dir, clock.clone());
    t1.start(None);
    let of = |typ: &str, aid: &str| count(&got.lock().unwrap(), typ, aid);
    append(&sub.join("agent-p1.jsonl"), &(end_turn("p1e") + "\n"));
    rounds(&mut t1, 1);
    assert_eq!(of("agent_stop", "p1"), 1);
    let pos = t1.position();
    t1.stop();
    t1.poll_all();
    let first = pos.agents.keys()[0].to_string();
    assert_eq!(pos.agents.get(&first).unwrap()["done"], json!(true), "revivable agent keeps its position");
    let g2 = got.clone();
    let mut t2 = agent_lab::transcript::Tailer::new(
        f.dir.clone(),
        Default::default(),
        clock,
        Box::new(move |evs| g2.lock().unwrap().extend(evs)),
    );
    t2.start(Some(&pos));
    rounds(&mut t2, 1);
    assert_eq!(of("agent_start", "p1"), 1, "no second walk-in on restart");
    append(&sub.join("agent-p1.jsonl"), &(resume_msg() + "\n" + &working("p1r") + "\n"));
    rounds(&mut t2, 1);
    assert_eq!(of("agent_start", "p1"), 2, "walks back in after the restart");
    assert!(got.lock().unwrap().iter().any(|e| s(e, "type") == "tool_start" && s(e, "toolUseId") == "tp1r"));
    t2.stop();
}

#[test]
fn tail_quiet_agents_leave_after_idle() {
    let f = fixture(&[("v1", "Verify", "final-verify", Running)]);
    let (vc, clock) = clock();
    let (mut t, got) = tailer(&f.dir, clock);
    t.start(None);
    assert_eq!(aids(&got.lock().unwrap(), "agent_start"), ["v1"]);
    vc.advance(IDLE + 1.0);
    rounds(&mut t, 1);
    let g = got.lock().unwrap().clone();
    let stop = g.iter().find(|e| s(e, "type") == "agent_stop").unwrap();
    assert_eq!((s(stop, "aid"), stop["ts"].as_f64()), ("v1".into(), Some(NOW + IDLE + 1.0)));
    assert_eq!(t.position().agents.get("sess1/v1"), Some(&serde_json::Value::Null), "finished agents are null");
}
