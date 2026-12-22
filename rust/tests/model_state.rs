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
fn empty_session_end_drops_metadata_but_keeps_real_work_at_the_same_time() {
    let mut events = vec![
        json!({ "type": "session", "cwd": "ccmcp" }),
        json!({ "type": "usage", "tokens": { "ctx": 0 } }),
        json!({ "type": "statusline", "sl": { "model": "test" } }),
        json!({ "type": "stop" }),
        json!({ "type": "session_end" }),
    ];
    assert!(run(&events).sessions.is_empty());
    events.insert(1, json!({ "type": "think" }));
    assert!(run(&events).sessions.get("s1").unwrap().ended);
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
        r#"{"sessions":{"s1":{"id":"s1","label":"app","startedAt":1000,"lastAt":1200,"ended":false,"hasActivity":true,"agents":{"main":{"id":"main","sid":"s1","kind":"head","label":"","agentType":"","phase":"","batch":"","status":"working","station":"summon","summary":"Job","tool":"Agent","since":1000,"startedAt":1000,"endedAt":null,"lastAt":1000,"tools":{"Agent":1},"toolTotal":1,"tokens":{"ctx":0,"out":0},"result":null,"repo":"","waiting":false,"toolAt":1000},"#,
        r#""a1":{"id":"a1","sid":"s1","kind":"researcher","label":"Job","agentType":"Explore","phase":"","batch":"","status":"working","station":"microscope","summary":"x","tool":"Read","since":1100,"startedAt":1100,"endedAt":null,"lastAt":1200,"tools":{"Read":1},"toolTotal":1,"tokens":{"ctx":0,"out":0},"result":{"station":"microscope","ok":true,"at":1200},"repo":"","waiting":false,"parentToolUseId":"tu1","toolAt":1100}},"#,
        r#""pendingLabels":[],"spawns":{"tu1":{"label":"Job","type":"Explore"}},"talk":null,"mail":null,"status":{"model":"","branch":"","add":0,"del":0},"sl":null,"repos":{},"homeRepo":""}},"#,
        r#""feed":[{"n":1,"ts":1000,"sid":"s1","aid":"main","label":"","type":"session","station":"coffee","summary":"","tool":""},"#,
        r#"{"n":2,"ts":1000,"sid":"s1","aid":"main","label":"","type":"tool_start","station":"summon","summary":"Job","tool":"Agent"},"#,
        r#"{"n":3,"ts":1100,"sid":"s1","aid":"a1","label":"Job","type":"tool_start","station":"microscope","summary":"x","tool":"Read"}],"seq":4,"links":[]}"#,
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

// ---- state.test.mjs / world.test.mjs / xsession.test.mjs: repos, countries, links ----

const T0: f64 = 1_700_000_000_000.0;

fn ap(st: &mut State, d: &Value, e: Value) {
    apply(st, &ev(with(d, &e)), 0.0);
}

fn keys_of(r: &[Value], k: &str) -> Vec<String> {
    r.iter().map(|x| x[k].as_str().unwrap().to_string()).collect()
}

#[test]
fn repo_event_sets_agent_repo_home_and_caps_at_8() {
    let mut s = State::new();
    let d = json!({ "sid": "s1", "aid": "main" });
    ap(&mut s, &d, json!({ "type": "session", "ts": 1 }));
    assert_eq!(agent(&s, "s1", "main").repo, "");
    assert_eq!(sess(&s, "s1").home_repo, "");
    ap(
        &mut s,
        &d,
        json!({ "type": "repo", "ts": 2, "home": true, "repo": { "key": "home0000000a", "name": "app", "branch": "main", "kind": "repo" } }),
    );
    assert_eq!(sess(&s, "s1").home_repo, "home0000000a");
    assert_eq!(agent(&s, "s1", "main").repo, "", "home does not move the agent");
    ap(
        &mut s,
        &d,
        json!({ "type": "repo", "ts": 3, "aid": "a1", "repo": { "key": "sub00000000b", "name": "lib", "branch": "v7", "kind": "submodule" } }),
    );
    assert_eq!(agent(&s, "s1", "a1").repo, "sub00000000b");
    assert_eq!(
        stringify(sess(&s, "s1").repos.get("sub00000000b").unwrap()),
        r#"{"name":"lib","branch":"v7","kind":"submodule","at":3,"first":3}"#
    );
    assert_eq!(s.feed.len(), 1, "repo events stay out of the feed");
    for i in 0..9 {
        ap(
            &mut s,
            &d,
            json!({ "type": "repo", "ts": 10 + i, "aid": "a2", "repo": { "key": format!("k{i}"), "name": format!("r{i}"), "branch": "b", "kind": "repo" } }),
        );
    }
    let keys: Vec<String> = sess(&s, "s1").repos.keys().into_iter().map(String::from).collect();
    assert_eq!(keys.len(), REPOS_MAX);
    assert!(keys.contains(&"home0000000a".to_string()));
    assert!(!keys.iter().any(|k| k == "sub00000000b" || k == "k0" || k == "k1"));
    assert_eq!(agent(&s, "s1", "a1").repo, "", "an agent in a dropped repo is cleared");
    let (list, more) = session_repos(Some(sess(&s, "s1")), 4, "recent");
    assert_eq!(keys_of(&list, "key"), ["home0000000a", "k8", "k7", "k6"]);
    assert_eq!(more, 4);
    assert_eq!(
        stringify(&list[0]),
        r#"{"key":"home0000000a","name":"app","branch":"main","kind":"repo","at":2,"first":2,"home":true}"#
    );
    assert_eq!(session_repos(None, 4, "recent"), (vec![], 0));
    // key order: repo sits between result and waiting; repos / homeRepo after sl
    let a = stringify(agent(&s, "s1", "a2"));
    assert!(a.contains(r#""result":null,"repo":"k8","waiting":false"#), "{a}");
    let se = stringify(sess(&s, "s1"));
    assert!(se.contains(r#""sl":null,"repos":{"#) && se.ends_with(r#","homeRepo":"home0000000a"}"#), "{se}");
}

#[test]
fn repo_first_seen_order_is_stable_recent_order_moves() {
    let mut st = State::new();
    let d = json!({ "sid": "s1" });
    ap(&mut st, &d, json!({ "type": "session", "ts": 1, "aid": "main" }));
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 2, "aid": "main", "home": true, "repo": { "key": "home00000000", "name": "app", "branch": "main", "kind": "repo" } }),
    );
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 3, "aid": "a1", "repo": { "key": "rA0000000000", "name": "rA", "branch": "b", "kind": "submodule" } }),
    );
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 4, "aid": "a2", "repo": { "key": "rB0000000000", "name": "rB", "branch": "b", "kind": "submodule" } }),
    );
    let names = |st: &State, order: &str| keys_of(&session_repos(Some(sess(st, "s1")), REPOS_MAX, order).0, "name");
    assert_eq!(names(&st, "first"), ["app", "rA", "rB"]);
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 6, "aid": "a1", "repo": { "key": "rA0000000000", "name": "rA", "branch": "b", "kind": "submodule" } }),
    );
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 7, "aid": "a2", "repo": { "key": "rB0000000000", "name": "rB", "branch": "b", "kind": "submodule" } }),
    );
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 8, "aid": "a1", "repo": { "key": "rA0000000000", "name": "rA", "branch": "b", "kind": "submodule" } }),
    );
    assert_eq!(names(&st, "first"), ["app", "rA", "rB"]);
    assert_eq!(names(&st, "recent"), ["app", "rA", "rB"]);
    ap(
        &mut st,
        &d,
        json!({ "type": "repo", "ts": 10, "aid": "a2", "repo": { "key": "rB0000000000", "name": "rB", "branch": "b", "kind": "submodule" } }),
    );
    assert_eq!(names(&st, "recent"), ["app", "rB", "rA"]);
    assert_eq!(names(&st, "first"), ["app", "rA", "rB"]);
    assert_eq!(sess(&st, "s1").repos.get("rA0000000000").unwrap().first.unwrap().0, 3.0);
}

#[test]
fn country_and_xmsg_never_wake_a_session() {
    let mut st = State::new();
    let d = json!({ "aid": "main", "ts": T0 });
    ap(&mut st, &d, json!({ "sid": "a", "type": "session" }));
    ap(&mut st, &d, json!({ "ts": T0 + 60_000.0, "sid": "a", "type": "country", "name": "Aurora", "key": "ka" }));
    ap(&mut st, &d, json!({ "ts": T0 + 60_000.0, "sid": "nobody", "type": "country", "name": "Ghost", "key": "kg" }));
    let c = sess(&st, "a").country.as_ref().unwrap();
    assert_eq!((c.name.as_str(), c.key.as_str()), ("Aurora", "ka"));
    assert!(stringify(sess(&st, "a")).ends_with(r#","country":{"name":"Aurora","key":"ka"}}"#));
    assert!(st.sessions.get("nobody").is_none(), "a country event never creates a session");
    ap(
        &mut st,
        &d,
        json!({ "ts": T0 + 61_000.0, "sid": "b", "type": "xmsg", "k": "m1", "toSid": "a", "kind": "xsession" }),
    );
    assert_eq!(sess(&st, "a").last_at.0, T0, "neither event wakes the session");
    assert!(st.sessions.get("b").is_none());
    assert_eq!(st.links.len(), 1);
    assert_eq!(
        stringify(&st.links[0]),
        format!(
            r#"{{"k":"m1","from":{{"sid":"b","aid":"main"}},"to":{{"sid":"a","aid":"main"}},"kind":"xsession","at":{}}}"#,
            T0 + 61_000.0
        )
    );
    let snap = snapshot(&st);
    assert_eq!(snap["links"], serde_json::to_value(&st.links).unwrap());
    let keys: Vec<&String> = snap.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["sessions", "feed", "seq", "links"]);
    assert!(st.last_feed.is_none());
}

#[test]
fn links_dedupe_cap_prune_and_same_session_handback_talk() {
    let mut st = State::new();
    let d = json!({ "aid": "main", "ts": T0 });
    ap(&mut st, &d, json!({ "sid": "a", "type": "session" }));
    ap(&mut st, &d, json!({ "sid": "a", "aid": "r1", "type": "agent_start" }));
    for i in 0..50 {
        ap(
            &mut st,
            &d,
            json!({ "ts": T0 + i as f64, "sid": "a", "type": "xmsg", "k": format!("k{}", i % 45), "toSid": "b", "kind": "xsession" }),
        );
    }
    assert_eq!(st.links.len(), LINKS_MAX);
    let uniq: std::collections::HashSet<&str> = st.links.iter().map(|l| l.k.as_str()).collect();
    assert_eq!(uniq.len(), LINKS_MAX);
    // the receiver's inbound record of the same message is not a second messenger
    ap(
        &mut st,
        &d,
        json!({ "ts": T0 + 100.0, "sid": "a", "type": "xmsg", "k": "in:u1", "toSid": "b", "kind": "xsession" }),
    );
    assert!(!st.links.iter().any(|l| l.k == "in:u1"));
    // 2 minutes later the old ones are gone
    let t3 = T0 + 3.0 * 60_000.0;
    ap(
        &mut st,
        &d,
        json!({ "ts": t3, "sid": "a", "aid": "r1", "type": "xmsg", "k": "hb", "toSid": "a", "toAid": "main", "kind": "handback" }),
    );
    assert_eq!(st.links.iter().map(|l| l.k.as_str()).collect::<Vec<_>>(), ["hb"]);
    assert_eq!(stringify(&sess(&st, "a").talk), format!(r#"{{"from":"r1","to":"main","kind":"report","at":{t3}}}"#));
    // an in-session SendMessage also leaves a link (a walk inside the country)
    ap(
        &mut st,
        &d,
        json!({ "ts": t3 + 5.0, "sid": "a", "type": "tool_start", "tool": "SendMessage", "toolUseId": "tu9", "talkTo": "r1", "talkKind": "task" }),
    );
    let last = st.links.last().unwrap();
    assert_eq!(
        (last.k.as_str(), &last.from, &last.to, last.kind.as_str(), last.at.0),
        (
            "tu9",
            &End { sid: "a".into(), aid: "main".into() },
            &End { sid: "a".into(), aid: "r1".into() },
            "send",
            t3 + 5.0
        )
    );
    // unknown kind / missing ids: nothing
    let n = st.links.len();
    ap(&mut st, &d, json!({ "ts": t3 + 6.0, "sid": "a", "type": "xmsg", "k": "z", "toSid": "b", "kind": "telepathy" }));
    ap(&mut st, &d, json!({ "ts": t3 + 6.0, "sid": "a", "type": "xmsg", "k": "z", "kind": "send" }));
    assert_eq!(st.links.len(), n);
}

#[test]
fn same_session_inbound_peer_never_overwrites_the_send_message_talk() {
    const SA: &str = "aaaaaaaa-1111-4111-8111-000000000001";
    const SUB: &str = "a1b2c3d4e5f6a7b8c";
    let world = || {
        let mut st = State::new();
        let d = json!({ "ts": T0, "aid": "main" });
        ap(&mut st, &d, json!({ "sid": SA, "type": "session" }));
        ap(&mut st, &d, json!({ "sid": SA, "aid": SUB, "type": "agent_start", "label": "Helper" }));
        st
    };
    let mut st = world();
    let d = json!({ "sid": SA, "aid": SUB });
    ap(
        &mut st,
        &d,
        json!({ "ts": T0 + 10.0, "type": "tool_start", "tool": "SendMessage", "toolUseId": "toolu_9", "talkTo": "main", "talkKind": "report" }),
    );
    let talk = sess(&st, SA).talk.clone().unwrap();
    assert_eq!(talk["kind"], "report");
    assert_eq!(st.links.len(), 1);
    assert_eq!(st.links[0].kind, "handback");
    ap(
        &mut st,
        &d,
        json!({ "ts": T0 + 2000.0, "type": "xmsg", "k": "in:u7", "toSid": SA, "toAid": "main", "kind": "send" }),
    );
    assert_eq!(sess(&st, SA).talk, Some(talk), "the duplicate keeps the SendMessage talk");
    assert_eq!(st.links.len(), 1);
    // no hook (tail mode): the peer record alone → report, not chat
    let mut w = world();
    ap(
        &mut w,
        &d,
        json!({ "ts": T0 + 3000.0, "type": "xmsg", "k": "in:u8", "toSid": SA, "toAid": "main", "kind": "send" }),
    );
    assert_eq!(sess(&w, SA).talk.as_ref().unwrap()["kind"], "report");
    // main → sub-agent = task; sub → sub = chat
    let mut w = world();
    ap(
        &mut w,
        &json!({ "sid": SA, "aid": "main" }),
        json!({ "ts": T0 + 3000.0, "type": "xmsg", "k": "x1", "toSid": SA, "toAid": SUB, "kind": "send" }),
    );
    assert_eq!(sess(&w, SA).talk.as_ref().unwrap()["kind"], "task");
    ap(
        &mut w,
        &d,
        json!({ "ts": T0 + 3000.0, "type": "xmsg", "k": "x2", "toSid": SA, "toAid": "other", "kind": "send" }),
    );
    assert_eq!(sess(&w, SA).talk.as_ref().unwrap()["kind"], "chat");
    // a sender the session does not know: link only, no talk
    let mut w = world();
    ap(
        &mut w,
        &json!({ "sid": SA, "aid": "ghost" }),
        json!({ "ts": T0 + 3000.0, "type": "xmsg", "k": "x3", "toSid": SA, "kind": "send" }),
    );
    assert!(sess(&w, SA).talk.is_none());
    assert_eq!(w.links.len(), 1);
}

#[test]
fn add_link_and_prune_links_directly() {
    let mut st = State::new();
    let l = |k: &str, at: f64| Link {
        k: k.into(),
        from: End { sid: "a".into(), aid: "main".into() },
        to: End { sid: "b".into(), aid: "main".into() },
        kind: "xsession".into(),
        at: agent_lab::js::JsNum(at),
    };
    assert!(add_link(&mut st, l("k1", 1000.0)));
    assert!(!add_link(&mut st, l("k1", 1001.0)), "same k");
    assert!(add_link(&mut st, l("k2", 1002.0)), "outbound vs outbound with the same ends is kept");
    assert!(!add_link(&mut st, l("in:k3", 1000.0 + 14_999.0)), "inbound copy within 15 s");
    assert!(add_link(&mut st, l("in:k4", 1002.0 + 15_000.0)), "15 s later it is a new message");
    assert_eq!(prune_links(&mut st, 1000.0 + LINK_KEEP_MS).len(), 3);
    assert_eq!(prune_links(&mut st, 1001.0 + LINK_KEEP_MS).len(), 2);
}

#[test]
fn restore_takes_links_from_the_handoff() {
    let mut st = State::new();
    let d = json!({ "aid": "main", "ts": T0 });
    ap(&mut st, &d, json!({ "sid": "a", "type": "session" }));
    ap(
        &mut st,
        &d,
        json!({ "sid": "a", "type": "repo", "home": true, "repo": { "key": "h", "name": "app", "branch": "main", "kind": "repo" } }),
    );
    ap(&mut st, &d, json!({ "sid": "a", "type": "country", "name": "Aurora", "key": "ka" }));
    ap(&mut st, &d, json!({ "sid": "b", "type": "xmsg", "k": "m1", "toSid": "a", "kind": "xsession" }));
    let snap = snapshot(&st);
    let mut back = State::new();
    assert!(restore(&mut back, &snap));
    assert_eq!(snapshot(&back), snap);
    // an old handoff without links / repos still restores
    let mut old = snap.clone();
    old.as_object_mut().unwrap().remove("links");
    for k in ["repos", "homeRepo", "country"] {
        old["sessions"]["a"].as_object_mut().unwrap().remove(k);
    }
    old["sessions"]["a"]["agents"]["main"].as_object_mut().unwrap().remove("repo");
    let mut back = State::new();
    back.links = st.links.clone();
    assert!(restore(&mut back, &old));
    assert!(back.links.is_empty());
    assert_eq!(sess(&back, "a").home_repo, "");
}

#[test]
fn repos_country_links_snapshot_matches_node() {
    // Node: same events through lib/state.mjs, JSON.stringify(snapshot(state)).
    let s = run(&[
        json!({ "type": "session", "cwd": "app" }),
        json!({ "type": "repo", "ts": 1001, "home": true, "repo": { "key": "h1", "name": "app", "branch": "main", "kind": "repo" } }),
        json!({ "type": "agent_start", "aid": "a1", "label": "Helper", "ts": 1002 }),
        json!({ "type": "repo", "aid": "a1", "ts": 1003, "repo": { "key": "w1", "name": "lab", "branch": "feat", "kind": "worktree" } }),
        json!({ "type": "repo", "aid": "a1", "ts": 1004, "repo": { "key": "123", "name": "num", "branch": "", "kind": "" } }),
        json!({ "type": "country", "name": "Aurora", "key": "ka", "ts": 1005 }),
        json!({ "type": "tool_start", "tool": "SendMessage", "station": "talk", "talkTo": "Helper", "talkKind": "task", "toolUseId": "tu1", "ts": 1006 }),
        json!({ "type": "xmsg", "aid": "a1", "k": "in:x", "toSid": "s1", "toAid": "main", "kind": "handback", "ts": 1007 }),
        json!({ "type": "xmsg", "sid": "s2", "k": "m2", "toSid": "s1", "kind": "xsession", "ts": 1008 }),
        json!({ "type": "tool_end", "aid": "a1", "tool": "Read", "station": "microscope", "ok": false, "ts": 1009 }),
    ]);
    let want = r#"{"sessions":{"s1":{"id":"s1","label":"app","startedAt":1000,"lastAt":1009,"ended":false,"hasActivity":true,"agents":{"main":{"id":"main","sid":"s1","kind":"head","label":"","agentType":"","phase":"","batch":"","status":"working","station":"talk","summary":"","tool":"SendMessage","since":1006,"startedAt":1000,"endedAt":null,"lastAt":1006,"tools":{"SendMessage":1},"toolTotal":1,"tokens":{"ctx":0,"out":0},"result":null,"repo":"","waiting":false,"toolAt":1006},"a1":{"id":"a1","sid":"s1","kind":"researcher","label":"Helper","agentType":"","phase":"","batch":"","status":"working","station":"console","summary":"","tool":"","since":1002,"startedAt":1002,"endedAt":null,"lastAt":1009,"tools":{},"toolTotal":0,"tokens":{"ctx":0,"out":0},"result":{"station":"microscope","ok":false,"at":1009},"repo":"123","waiting":false}},"pendingLabels":[],"spawns":{},"talk":{"from":"a1","to":"main","kind":"report","at":1007},"mail":null,"status":{"model":"","branch":"","add":0,"del":0},"sl":null,"repos":{"123":{"name":"num","branch":"","kind":"repo","at":1004,"first":1004},"h1":{"name":"app","branch":"main","kind":"repo","at":1001,"first":1001},"w1":{"name":"lab","branch":"feat","kind":"worktree","at":1003,"first":1003}},"homeRepo":"h1","country":{"name":"Aurora","key":"ka"}}},"feed":[{"n":1,"ts":1000,"sid":"s1","aid":"main","label":"","type":"session","station":"coffee","summary":"","tool":""},{"n":2,"ts":1002,"sid":"s1","aid":"a1","label":"Helper","type":"agent_start","station":"console","summary":"","tool":""},{"n":3,"ts":1006,"sid":"s1","aid":"main","label":"","type":"tool_start","station":"talk","summary":"","tool":"SendMessage"},{"n":4,"ts":1009,"sid":"s1","aid":"a1","label":"Helper","type":"tool_end","station":"microscope","summary":"","tool":"Read","ok":false}],"seq":4,"links":[{"k":"tu1","from":{"sid":"s1","aid":"main"},"to":{"sid":"s1","aid":"a1"},"kind":"send","at":1006},{"k":"in:x","from":{"sid":"s1","aid":"a1"},"to":{"sid":"s1","aid":"main"},"kind":"handback","at":1007},{"k":"m2","from":{"sid":"s2","aid":"main"},"to":{"sid":"s1","aid":"main"},"kind":"xsession","at":1008}]}"#;
    assert_eq!(stringify(&snapshot(&s)), want);
    let mut r = State::new();
    assert!(restore(&mut r, &snapshot(&s)));
    assert_eq!(stringify(&snapshot(&r)), want);
}
