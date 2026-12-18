//! Port of test/state.test.mjs plus the reducer parts of test/names.test.mjs,
//! test/legend-talk.test.mjs and test/mail-statusline.test.mjs (owner: model).

use agent_lab::event::LabEvent;
use agent_lab::js::stringify;
use agent_lab::mapping::{normalize_hook, sanitize, statusline_fields};
use agent_lab::meta::AgentMeta;
use agent_lab::state::*;
use serde_json::{json, Value};

/// A raw (unsanitized) event, as the JS tests pass to applyEvent.
fn ev(v: Value) -> LabEvent {
    serde_json::from_value(v).expect("event shape")
}

fn with(defaults: &Value, e: &Value) -> Value {
    let mut out = defaults.clone();
    for (k, v) in e.as_object().unwrap() {
        out[k] = v.clone();
    }
    out
}

fn run(evs: &[Value]) -> State {
    let mut s = State::new();
    let d = json!({ "sid": "s1", "aid": "main", "ts": 1000 });
    for e in evs {
        apply(&mut s, &ev(with(&d, e)), 0.0);
    }
    s
}

fn agent<'a>(s: &'a State, sid: &str, aid: &str) -> &'a Agent {
    s.sessions.get(sid).unwrap().agents.get(aid).unwrap()
}

fn sess<'a>(s: &'a State, sid: &str) -> &'a Session {
    s.sessions.get(sid).unwrap()
}

#[test]
fn lab_head_activity_tool_counts_and_idle() {
    let mut s = run(&[
        json!({ "type": "session" }),
        json!({ "type": "prompt", "ts": 1100 }),
        json!({ "type": "tool_start", "tool": "Read", "station": "microscope", "summary": "a.md", "ts": 1200 }),
        json!({ "type": "tool_end", "tool": "Read", "station": "microscope", "ok": true, "ts": 1300 }),
        json!({ "type": "tool_start", "tool": "Read", "station": "microscope", "summary": "b.md", "ts": 1400 }),
    ]);
    let h = agent(&s, "s1", "main");
    assert_eq!(h.kind, "head");
    assert_eq!(h.station, "microscope");
    assert_eq!(h.summary, "b.md");
    assert_eq!(h.tools.get("Read").unwrap().0, 2.0);
    apply(&mut s, &ev(json!({ "sid": "s1", "aid": "main", "type": "stop", "ts": 1500 })), 0.0);
    let h = agent(&s, "s1", "main");
    assert_eq!(h.status, "idle");
    assert_eq!(h.station, "coffee");
}

#[test]
fn sub_agent_gets_the_description_then_leaves() {
    let mut s = run(&[
        json!({ "type": "tool_start", "tool": "Agent", "station": "summon", "summary": "Write tests", "spawnLabel": "Write tests" }),
        json!({ "type": "agent_start", "aid": "a1", "agentType": "general-purpose" }),
        json!({ "type": "tool_start", "aid": "a1", "tool": "Bash", "station": "centrifuge", "summary": "npm test" }),
        json!({ "type": "tool_end", "aid": "a1", "tool": "Bash", "station": "centrifuge", "ok": false, "ts": 2000 }),
    ]);
    let a = agent(&s, "s1", "a1");
    assert_eq!(a.label, "Write tests");
    assert_eq!(a.kind, "researcher");
    assert_eq!(stringify(&a.result), r#"{"station":"centrifuge","ok":false,"at":2000}"#);
    assert!(s.feed.iter().any(|f| f.kind == "tool_end" && f.ok == Some(false)), "failures reach the feed");
    apply(&mut s, &ev(json!({ "sid": "s1", "aid": "a1", "type": "agent_stop", "ts": 3000 })), 0.0);
    let a = agent(&s, "s1", "a1");
    assert_eq!(a.status, "done");
    assert_eq!(a.ended_at.unwrap().0, 3000.0);
}

#[test]
fn waiting_compaction_and_usage() {
    let mut s = run(&[json!({ "type": "wait", "summary": "Permission" })]);
    assert_eq!(agent(&s, "s1", "main").status, "waiting");
    assert_eq!(agent(&s, "s1", "main").station, "waiting");
    let step = |s: &mut State, e: Value| apply(s, &ev(e), 0.0);
    step(&mut s, json!({ "sid": "s1", "aid": "main", "type": "tool_end", "ok": true, "station": "flask", "ts": 1100 }));
    assert_eq!(agent(&s, "s1", "main").status, "working");
    step(&mut s, json!({ "sid": "s1", "aid": "main", "type": "compact", "ts": 1200 }));
    assert_eq!(agent(&s, "s1", "main").station, "recycle");
    step(
        &mut s,
        json!({ "sid": "s1", "aid": "main", "ts": 1300, "type": "usage", "tokens": { "ctx": 5000, "outDelta": 10 } }),
    );
    step(
        &mut s,
        json!({ "sid": "s1", "aid": "main", "ts": 1300, "type": "usage", "tokens": { "ctx": 6000, "outDelta": 15 } }),
    );
    assert_eq!(stringify(&agent(&s, "s1", "main").tokens), r#"{"ctx":6000,"out":25}"#);
}

#[test]
fn session_end_closes_researchers_latest_session_picks_newest() {
    let mut s = run(&[json!({ "type": "agent_start", "aid": "a1" }), json!({ "type": "session_end", "ts": 1500 })]);
    assert_eq!(agent(&s, "s1", "a1").status, "done");
    apply(&mut s, &ev(json!({ "sid": "s2", "aid": "main", "type": "session", "ts": 9000 })), 0.0);
    assert_eq!(latest_session(&s).as_deref(), Some("s2"));
    assert_eq!(latest_session(&State::new()), None);
}

#[test]
fn big_teams_sixty_agents_phase_batch_stored_once() {
    let mut s = State::new();
    for i in 0..60 {
        let e = json!({ "sid": "s1", "aid": format!("w{i}"), "type": "agent_start", "ts": 1000 + i, "label": format!("impl:{i}"), "phase": "Implement", "batch": "wf_1" });
        apply(&mut s, &ev(e), 0.0);
    }
    let ags: Vec<&Agent> = sess(&s, "s1").agents.values().filter(|a| a.id != "main").collect();
    assert_eq!(ags.len(), 60);
    assert!(ags.iter().all(|a| a.status == "working" && a.phase == "Implement" && a.batch == "wf_1"));
    apply(
        &mut s,
        &ev(
            json!({ "sid": "s1", "aid": "w0", "type": "tool_start", "tool": "Read", "station": "microscope", "phase": "Other", "ts": 2000 }),
        ),
        0.0,
    );
    assert_eq!(agent(&s, "s1", "w0").phase, "Implement", "first phase wins");
}

#[test]
fn tool_at_moves_on_every_call_since_only_on_change() {
    let s = run(&[
        json!({ "type": "tool_start", "aid": "a1", "tool": "Bash", "station": "centrifuge", "summary": "npm test", "ts": 1000 }),
        json!({ "type": "tool_end", "aid": "a1", "tool": "Bash", "station": "centrifuge", "ok": true, "ts": 5000 }),
        json!({ "type": "tool_start", "aid": "a1", "tool": "Bash", "station": "centrifuge", "summary": "npm test", "ts": 9000 }),
    ]);
    let a = agent(&s, "s1", "a1");
    assert_eq!(a.since.0, 1000.0, "same command again: the activity did not change");
    assert_eq!(a.extra["toolAt"], json!(9000), "but the tool call time did");
}

#[test]
fn whole_snapshot_matches_node() {
    // Node: same events through lib/state.mjs, JSON.stringify(snapshot(state)).
    let s = run(&[
        json!({ "type": "session", "cwd": "app" }),
        json!({ "type": "tool_start", "tool": "Agent", "station": "summon", "summary": "Job", "spawnLabel": "Job", "spawnType": "Explore", "toolUseId": "tu1" }),
        json!({ "type": "tool_start", "aid": "a1", "tool": "Read", "station": "microscope", "summary": "x", "parentToolUseId": "tu1", "ts": 1100 }),
        json!({ "type": "tool_end", "aid": "a1", "tool": "Read", "station": "microscope", "ok": true, "ts": 1200 }),
    ]);
    let want = concat!(
        r#"{"sessions":{"s1":{"id":"s1","label":"app","startedAt":1000,"lastAt":1200,"ended":false,"agents":{"main":{"id":"main","sid":"s1","kind":"head","label":"","agentType":"","phase":"","batch":"","status":"working","station":"summon","summary":"Job","tool":"Agent","since":1000,"startedAt":1000,"endedAt":null,"lastAt":1000,"tools":{"Agent":1},"toolTotal":1,"tokens":{"ctx":0,"out":0},"result":null,"waiting":false,"toolAt":1000},"#,
        r#""a1":{"id":"a1","sid":"s1","kind":"researcher","label":"Job","agentType":"Explore","phase":"","batch":"","status":"working","station":"microscope","summary":"x","tool":"Read","since":1100,"startedAt":1100,"endedAt":null,"lastAt":1200,"tools":{"Read":1},"toolTotal":1,"tokens":{"ctx":0,"out":0},"result":{"station":"microscope","ok":true,"at":1200},"waiting":false,"parentToolUseId":"tu1","toolAt":1100}},"#,
        r#""pendingLabels":[],"spawns":{"tu1":{"label":"Job","type":"Explore"}},"talk":null,"mail":null,"status":{"model":"","branch":"","add":0,"del":0},"sl":null}},"#,
        r#""feed":[{"n":1,"ts":1000,"sid":"s1","aid":"main","label":"","type":"session","station":"coffee","summary":"","tool":""},"#,
        r#"{"n":2,"ts":1000,"sid":"s1","aid":"main","label":"","type":"tool_start","station":"summon","summary":"Job","tool":"Agent"},"#,
        r#"{"n":3,"ts":1100,"sid":"s1","aid":"a1","label":"Job","type":"tool_start","station":"microscope","summary":"x","tool":"Read"}],"seq":4}"#,
    );
    assert_eq!(stringify(&snapshot(&s)), want);
    assert!(s.last_feed.is_none(), "an ok tool_end leaves lastFeed null");
    // restore round trip
    let mut r = State::new();
    assert!(restore(&mut r, &snapshot(&s)));
    assert_eq!(stringify(&snapshot(&r)), want);
    assert!(!restore(&mut r, &json!({ "sessions": {}, "feed": {} })));
    assert!(restore(&mut r, &json!({ "sessions": {}, "feed": [], "seq": "7" })));
    assert_eq!(r.seq.0, 7.0);
}

#[test]
fn prune_keeps_agents_max_and_drops_old_done() {
    let mut s = State::new();
    for i in 0..(AGENTS_MAX + 5) {
        apply(&mut s, &ev(json!({ "sid": "s", "aid": format!("a{i}"), "type": "agent_start", "ts": 10_000 + i })), 0.0);
    }
    let ses = sess(&s, "s");
    assert_eq!(ses.agents.len(), AGENTS_MAX);
    assert!(!ses.agents.contains_key("a0") && ses.agents.contains_key("a5"));
    // a done agent older than DONE_KEEP_MS goes on the next new agent
    apply(&mut s, &ev(json!({ "sid": "s", "aid": "a5", "type": "agent_stop", "ts": 20_000 })), 0.0);
    apply(
        &mut s,
        &ev(json!({ "sid": "s", "aid": "late", "type": "agent_start", "ts": 20_000.0 + DONE_KEEP_MS + 1.0 })),
        0.0,
    );
    assert!(!sess(&s, "s").agents.contains_key("a5"));
    // an agent created older than every other one is pruned at once (JS mutates a detached object)
    let before = sess(&s, "s").agents.len();
    apply(&mut s, &ev(json!({ "sid": "s", "aid": "ancient", "type": "tool_start", "tool": "Read", "ts": 1 })), 0.0);
    assert!(!sess(&s, "s").agents.contains_key("ancient"));
    assert_eq!(sess(&s, "s").agents.len(), before);
    assert_eq!(s.feed.last().unwrap().aid, "ancient", "the feed entry is still written");
}

#[test]
fn feed_max_and_spawn_eviction() {
    let mut s = State::new();
    for i in 0..(FEED_MAX + 10) {
        let e = json!({ "sid": "s", "aid": "main", "type": "tool_start", "tool": "Agent", "spawnLabel": "L", "toolUseId": format!("t{i}"), "ts": 1 + i });
        apply(&mut s, &ev(e), 0.0);
    }
    assert_eq!(s.feed.len(), FEED_MAX);
    assert_eq!(s.feed[0].n.0, 11.0);
    let ses = sess(&s, "s");
    assert_eq!(ses.spawns.len(), 300);
    assert_eq!(ses.spawns.keys()[0], "t10");
    assert_eq!(ses.pending_labels.len(), 64);
}

// ---- names.test.mjs (reducer + mapping) ----

const SID: &str = "0b7c1d2e-1111-4222-8333-444455556666";

fn base() -> Value {
    json!({ "session_id": SID, "transcript_path": format!("/home/u/.claude/projects/-home-u-demo/{SID}.jsonl"), "cwd": "/home/u/demo", "permission_mode": "default" })
}
fn pre_agent(id: &str, description: &str, ty: &str) -> Value {
    with(
        &base(),
        &json!({ "hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_use_id": id, "tool_input": { "description": description, "prompt": "secret instructions", "subagent_type": ty } }),
    )
}
fn sub_tool(agent_id: &str) -> Value {
    with(
        &base(),
        &json!({ "hook_event_name": "PreToolUse", "agent_id": agent_id, "tool_name": "Bash", "tool_use_id": format!("toolu_x{agent_id}"), "tool_input": { "command": "python -m pytest -q" } }),
    )
}

fn hook(state: &mut State, payload: &Value, rm: Option<agent_lab::mapping::ReadMeta<'_>>) {
    for e in normalize_hook(payload, rm) {
        if let Some(e) = sanitize(&e, 1.0) {
            apply(state, &e, 1.0);
        }
    }
}

fn meta(desc: &str, ty: &str, tu: Option<&str>) -> AgentMeta {
    AgentMeta { description: desc.into(), agent_type: ty.into(), tool_use_id: tu.map(Into::into), ..Default::default() }
}

#[test]
fn agent_first_seen_via_own_tool_call_takes_meta_name() {
    let mut s = State::new();
    let rm = |id: &str, _: &Value| (id == "a11").then(|| meta("Run python tests", "general-purpose", None));
    hook(&mut s, &sub_tool("a11"), Some(&rm));
    let a = agent(&s, SID, "a11");
    assert_eq!(a.label, "Run python tests");
    assert_eq!(a.agent_type, "general-purpose");
    assert_eq!(a.station, "centrifuge");
}

#[test]
fn agent_linked_to_agent_call_by_tool_use_id() {
    let mut s = State::new();
    hook(&mut s, &pre_agent("toolu_A", "Map the routes", "Explore"), None);
    hook(&mut s, &pre_agent("toolu_B", "Write the tests", "general-purpose"), None);
    hook(&mut s, &sub_tool("b22"), Some(&|_: &str, _: &Value| Some(meta("", "", Some("toolu_B")))));
    hook(&mut s, &sub_tool("a11"), Some(&|_: &str, _: &Value| Some(meta("", "", Some("toolu_A")))));
    assert_eq!(agent(&s, SID, "b22").label, "Write the tests");
    assert_eq!(agent(&s, SID, "b22").agent_type, "general-purpose");
    assert_eq!(agent(&s, SID, "a11").label, "Map the routes");
    assert_eq!(agent(&s, SID, "a11").agent_type, "Explore");
    assert!(sess(&s, SID).pending_labels.is_empty());
}

#[test]
fn subagent_start_with_meta_keeps_spawn_queue_aligned() {
    let mut s = State::new();
    hook(&mut s, &pre_agent("toolu_1", "First job", "Explore"), None);
    hook(&mut s, &pre_agent("toolu_2", "Second job", "Explore"), None);
    let start = |id: &str| {
        with(&base(), &json!({ "hook_event_name": "SubagentStart", "agent_id": id, "agent_type": "Explore" }))
    };
    hook(&mut s, &start("x2"), Some(&|_: &str, _: &Value| Some(meta("Second job", "", None))));
    hook(&mut s, &start("x1"), Some(&|_: &str, _: &Value| None));
    assert_eq!(agent(&s, SID, "x2").label, "Second job");
    assert_eq!(agent(&s, SID, "x1").label, "First job");
}

// ---- legend-talk.test.mjs (reducer) ----

#[test]
fn reducer_records_who_talks_to_whom() {
    let mut s = State::new();
    let step = |s: &mut State, e: Value| apply(s, &ev(e), 0.0);
    step(&mut s, json!({ "sid": "s", "aid": "a1f00d", "type": "agent_start", "label": "Write tests", "ts": 1 }));
    step(
        &mut s,
        json!({ "sid": "s", "aid": "main", "type": "tool_start", "tool": "SendMessage", "station": "talk", "talkTo": "f00d", "talkKind": "task", "ts": 2 }),
    );
    assert_eq!(stringify(&sess(&s, "s").talk), r#"{"from":"main","to":"a1f00d","kind":"task","at":2}"#);
    step(
        &mut s,
        json!({ "sid": "s", "aid": "main", "type": "tool_start", "tool": "SendMessage", "station": "talk", "talkTo": "Write tests", "talkKind": "task", "ts": 3 }),
    );
    assert_eq!(sess(&s, "s").talk.as_ref().unwrap()["to"], "a1f00d");
    step(
        &mut s,
        json!({ "sid": "s", "aid": "a1f00d", "type": "tool_start", "tool": "SubagentHandback", "station": "talk", "talkTo": "main", "talkKind": "report", "ts": 4 }),
    );
    assert_eq!(stringify(&sess(&s, "s").talk), r#"{"from":"a1f00d","to":"main","kind":"report","at":4}"#);
    assert_eq!(resolve_agent(sess(&s, "s"), Some("nobody")), None);
    assert_eq!(resolve_agent(sess(&s, "s"), None), None);
}

#[test]
fn mcp_failure_kept_for_the_red_light() {
    let raw = normalize_hook(
        &json!({ "hook_event_name": "PostToolUseFailure", "session_id": "s", "tool_name": "mcp__docs__fetch", "tool_input": { "url": "https://x" } }),
        None,
    )
    .remove(0);
    let mut e = sanitize(&raw, 0.0).unwrap();
    e.ts = agent_lab::js::JsNum(5.0);
    let mut s = State::new();
    apply(&mut s, &e, 0.0);
    assert_eq!(stringify(&agent(&s, "s", "main").result), r#"{"station":"tube","ok":false,"at":5}"#);
}

// ---- mail-statusline.test.mjs (reducer) ----

#[test]
fn a_prompt_drops_mail_into_the_tube() {
    let mut s = State::new();
    apply(&mut s, &ev(json!({ "sid": "s", "aid": "main", "type": "prompt", "source": "telegram", "ts": 10 })), 0.0);
    assert_eq!(stringify(&sess(&s, "s").mail), r#"{"at":10,"source":"telegram"}"#);
}

#[test]
fn statusline_and_usage_reach_the_session() {
    let sl = statusline_fields(&json!({ "workspace": { "current_dir": "/w/app" }, "cost": { "total_cost_usd": 1.5 } }));
    let mut s = State::new();
    apply(
        &mut s,
        &ev(
            json!({ "sid": "x", "aid": "main", "type": "usage", "ts": 1, "tokens": { "ctx": 50000 }, "model": "claude-opus-5-5", "branch": "main" }),
        ),
        0.0,
    );
    apply(&mut s, &ev(json!({ "sid": "x", "aid": "main", "type": "statusline", "ts": 1000, "sl": sl })), 0.0);
    let ses = sess(&s, "x");
    assert_eq!(stringify(&ses.sl), r#"{"folder":"app","cost":1.5,"at":1000}"#);
    assert_eq!(stringify(&ses.status), r#"{"model":"claude-opus-5-5","branch":"main","add":0,"del":0}"#);
    assert_eq!(stringify(&agent(&s, "x", "main").tokens), r#"{"ctx":50000,"out":0}"#);
    apply(
        &mut s,
        &ev(
            json!({ "sid": "x", "aid": "main", "type": "tool_start", "ts": 2, "tool": "Edit", "station": "computer", "lines": { "add": 5, "del": 2 } }),
        ),
        0.0,
    );
    assert_eq!(stringify(&sess(&s, "x").status), r#"{"model":"claude-opus-5-5","branch":"main","add":5,"del":2}"#);
}

#[test]
fn ts_zero_falls_back_to_now() {
    let mut s = State::new();
    apply(&mut s, &ev(json!({ "sid": "z", "aid": "main", "type": "stop", "ts": 0 })), 777.0);
    assert_eq!(sess(&s, "z").last_at.0, 777.0);
    assert_eq!(s.last_feed.as_ref().unwrap().ts.0, 777.0);
}
