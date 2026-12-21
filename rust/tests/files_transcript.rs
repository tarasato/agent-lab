//! Port of test/transcript.test.mjs, plus the parseJsonl parts of test/mail-statusline.test.mjs and
//! test/legend-talk.test.mjs, and Follower / readTailObjects / readLatestUsage / latestProject checks.

#[path = "fixtures/files/common.rs"]
mod common;

use agent_lab::transcript::{latest_project, parse_jsonl, read_latest_usage, read_tail_objects, Follower, Usage};
use common::*;
use serde_json::{json, Value};

fn usage_big() -> Value {
    json!({ "input_tokens": 10, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 90, "output_tokens": 42 })
}

/// Synthetic transcript lines in the Claude Code JSONL shape (no real data).
fn main_text() -> String {
    let u = usage_big();
    [
        l(json!({ "type": "user", "cwd": "/home/u/demo-app", "timestamp": "2026-01-01T00:00:00Z", "message": { "role": "user", "content": "please fix the bug" } })),
        l(json!({ "type": "assistant", "timestamp": "2026-01-01T00:00:01Z", "message": { "id": "m1", "role": "assistant", "stop_reason": "tool_use", "usage": u, "content": [{ "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": "npm test" } }] } })),
        l(json!({ "type": "assistant", "timestamp": "2026-01-01T00:00:01Z", "message": { "id": "m1", "role": "assistant", "usage": u, "content": [{ "type": "tool_use", "id": "t2", "name": "Agent", "input": { "description": "Look around", "prompt": "x" } }] } })),
        l(json!({ "type": "user", "timestamp": "2026-01-01T00:00:05Z", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "t1", "is_error": true, "content": "boom" }] } })),
        l(json!({ "type": "system", "subtype": "compact_boundary", "timestamp": "2026-01-01T00:00:06Z" })),
        l(json!({ "type": "assistant", "timestamp": "2026-01-01T00:00:07Z", "message": { "id": "m2", "role": "assistant", "stop_reason": "end_turn", "usage": u, "content": [{ "type": "text", "text": "done" }] } })),
        "not json".to_string(),
    ]
    .join("\n")
}

fn types(evs: &[Value]) -> Vec<String> {
    evs.iter().map(|e| s(e, "type")).collect()
}

#[test]
fn transcript_lines_become_lab_events() {
    let (_vc, clock) = clock();
    let evs = parse_jsonl(&main_text(), "s", "main", clock);
    assert_eq!(
        types(&evs),
        ["prompt", "tool_start", "usage", "tool_start", "tool_end", "compact", "think", "usage", "stop"]
    );
    assert_eq!(s(&evs[0], "cwd"), "demo-app");
    assert_eq!(s(&evs[1], "station"), "centrifuge");
    assert_eq!(s(&evs[3], "spawnLabel"), "Look around");
    assert_eq!(
        (evs[4]["ok"].clone(), s(&evs[4], "station"), s(&evs[4], "summary")),
        (json!(false), "centrifuge".into(), "npm test".into())
    );
    assert_eq!(l(evs[2]["tokens"].clone()), r#"{"ctx":1100,"outDelta":42}"#);
    assert_eq!(evs.iter().filter(|e| s(e, "type") == "usage").count(), 2, "usage de-duplicated per message id");
}

#[test]
fn event_key_order_and_timestamps() {
    let (_vc, clock) = clock();
    let evs = parse_jsonl(&main_text(), "s", "main", clock);
    assert_eq!(
        l(evs[4].clone()),
        r#"{"ts":1767225605000,"sid":"s","aid":"main","type":"tool_end","tool":"Bash","station":"centrifuge","summary":"npm test","ok":false,"toolUseId":"t1"}"#
    );
    // no / bad timestamp: the clock's now
    let (_vc, c2) = common::clock();
    let e = parse_jsonl(
        &l(json!({ "type": "system", "subtype": "compact_boundary", "timestamp": "nope" })),
        "s",
        "main",
        c2,
    );
    assert_eq!(e[0]["ts"].as_f64(), Some(NOW));
}

#[test]
fn sub_agent_first_user_message_is_not_a_prompt() {
    let (_vc, clock) = clock();
    let evs =
        parse_jsonl(&l(json!({ "type": "user", "message": { "role": "user", "content": "task" } })), "s", "a1", clock);
    assert_eq!(types(&evs), ["think"]);
}

#[test]
fn sidechain_meta_and_turn_duration() {
    let (_vc, clock) = clock();
    let text = [
        l(json!({ "type": "user", "isSidechain": true, "message": { "content": "x" } })),
        l(json!({ "type": "user", "isMeta": true, "message": { "content": "x" } })),
        l(json!({ "type": "system", "subtype": "turn_duration" })),
        l(json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "zz" }] } })),
    ]
    .join("\r\n");
    let evs = parse_jsonl(&text, "s", "main", clock.clone());
    assert_eq!(types(&evs), ["stop", "tool_end"]);
    assert_eq!(
        l(evs[1].clone()),
        format!(
            r#"{{"ts":{NOW},"sid":"s","aid":"main","type":"tool_end","tool":"","summary":"","ok":true,"toolUseId":"zz"}}"#
        )
    );
    // sub-agents: sidechain records count, turn_duration is not a stop
    let evs = parse_jsonl(&text, "s", "a1", clock);
    assert_eq!(types(&evs), ["think", "tool_end"]);
}

#[test]
fn telegram_prompt_source_from_transcript() {
    // test/mail-statusline.test.mjs
    let tg = r#"<channel source="plugin:telegram:telegram" chat_id="1" message_id="2" user="someone">please do the thing</channel>"#;
    let (_vc, clock) = clock();
    let evs = parse_jsonl(
        &l(json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "text", "text": tg }] } })),
        "s",
        "main",
        clock,
    );
    assert_eq!((s(&evs[0], "type"), s(&evs[0], "source")), ("prompt".into(), "telegram".into()));
    assert!(!l(Value::Array(evs)).contains("please do the thing"));
}

#[test]
fn send_message_is_a_talk_event() {
    // test/legend-talk.test.mjs
    let (_vc, clock) = clock();
    let evs = parse_jsonl(
        &l(
            json!({ "type": "assistant", "message": { "id": "m", "content": [{ "type": "tool_use", "id": "t", "name": "SendMessage", "input": { "to": "abc", "message": "x" } }] } }),
        ),
        "s",
        "main",
        clock,
    );
    assert_eq!(s(&evs[0], "talkKind"), "task");
}

#[test]
fn tailer_reads_backlog_live_appends_and_sub_agents() {
    let tmp = TempDir::new("agentlab-");
    let dir = tmp.path();
    let main = dir.join("sess1.jsonl");
    write(&main, &(main_text() + "\n"));
    let sub = dir.join("sess1/subagents");
    write(
        &sub.join("agent-abc.meta.json"),
        &l(json!({ "description": "Look around", "agentType": "Explore", "finished": false })),
    );
    write(
        &sub.join("agent-abc.jsonl"),
        &(l(
            json!({ "type": "assistant", "message": { "id": "x", "usage": usage_big(), "content": [{ "type": "tool_use", "id": "g", "name": "Grep", "input": { "pattern": "x" } }] } }),
        ) + "\n"),
    );
    let (_vc, clock) = clock();
    let (mut t, got) = tailer(dir, clock);
    t.start(None);
    {
        let g = got.lock().unwrap();
        assert!(g
            .iter()
            .any(|e| s(e, "type") == "agent_start" && s(e, "aid") == "abc" && s(e, "label") == "Look around"));
        assert!(g
            .iter()
            .any(|e| s(e, "aid") == "abc" && s(e, "type") == "tool_start" && s(e, "station") == "microscope"));
        // backlog is sorted by ts
        let ts: Vec<f64> = g.iter().map(|e| e["ts"].as_f64().unwrap()).collect();
        assert!(ts.windows(2).all(|w| w[0] <= w[1]), "{ts:?}");
    }
    append(
        &main,
        &(l(
            json!({ "type": "assistant", "message": { "id": "m3", "content": [{ "type": "tool_use", "id": "t9", "name": "WebFetch", "input": { "url": "https://example.com/a" } }] } }),
        ) + "\n"),
    );
    write(&sub.join("agent-abc.meta.json"), &l(json!({ "description": "Look around", "finished": true })));
    rounds(&mut t, 2);
    t.stop();
    let g = got.lock().unwrap();
    assert!(g
        .iter()
        .any(|e| s(e, "type") == "tool_start" && s(e, "station") == "antenna" && s(e, "summary") == "example.com"));
    assert!(g.iter().any(|e| s(e, "type") == "agent_stop" && s(e, "aid") == "abc"));
    assert_eq!(read_latest_usage(&main), Some(Usage { ctx: 1100.0, ..Default::default() }));
}

#[test]
fn tailer_picks_up_workflow_sub_agents_with_their_phase() {
    let tmp = TempDir::new("agentlab-wf-");
    let dir = tmp.path();
    write(&dir.join("sess2.jsonl"), &(main_text() + "\n"));
    let wf = dir.join("sess2/subagents/workflows/wf_run1");
    write(
        &wf.join("agent-w1.meta.json"),
        &l(
            json!({ "agentType": "workflow-subagent", "description": "impl:A2", "workflowPhase": "Implement", "inWorkflowRun": true }),
        ),
    );
    write(
        &wf.join("agent-w1.jsonl"),
        &(l(
            json!({ "type": "assistant", "message": { "id": "y", "usage": usage_big(), "content": [{ "type": "tool_use", "id": "e", "name": "Edit", "input": { "file_path": "a.ts" } }] } }),
        ) + "\n"),
    );
    write(
        &wf.join("journal.jsonl"),
        &(l(json!({ "type": "started", "agentId": "w1", "label": "impl:A2", "phase": "Implement" })) + "\n"),
    );
    let (_vc, clock) = clock();
    let (mut t, got) = tailer(dir, clock);
    t.start(None);
    t.stop();
    let g = got.lock().unwrap();
    let st = g.iter().find(|e| s(e, "type") == "agent_start" && s(e, "aid") == "w1").expect("workflow agent found");
    assert_eq!(
        [s(st, "label"), s(st, "agentType"), s(st, "phase"), s(st, "batch")],
        ["impl:A2", "workflow-subagent", "Implement", "wf_run1"]
    );
    assert!(g.iter().any(|e| s(e, "aid") == "w1" && s(e, "type") == "tool_start" && s(e, "station") == "computer"));
}

#[test]
fn tailer_skips_old_sessions_and_resumes_mains_without_replay() {
    let tmp = TempDir::new("agentlab-res-");
    let dir = tmp.path();
    write(&dir.join("old.jsonl"), &(main_text() + "\n"));
    set_mtime(&dir.join("old.jsonl"), NOW - 31.0 * 60e3);
    let main = dir.join("s1.jsonl");
    write(&main, &(main_text() + "\n"));
    let (_vc, clock) = clock();
    let (mut t1, got) = tailer(dir, clock.clone());
    t1.start(None);
    assert!(
        got.lock().unwrap().iter().all(|e| s(e, "sid") == "s1"),
        "sessions outside the active window are not tailed"
    );
    let n = got.lock().unwrap().len();
    let pos = t1.position();
    assert_eq!(
        l(serde_json::to_value(&pos.mains).unwrap()),
        format!(r#"{{"s1":{{"pos":{},"skip":false}}}}"#, main_text().len() + 1)
    );
    t1.stop();
    let (mut t2, got2) = tailer(dir, clock);
    t2.start(Some(&pos));
    assert!(got2.lock().unwrap().is_empty(), "no backlog replay on resume");
    append(&main, &(l(json!({ "type": "system", "subtype": "compact_boundary" })) + "\n"));
    t2.poll_all();
    assert_eq!(types(&got2.lock().unwrap()), ["compact"]);
    assert!(n > 0);
}

#[test]
fn follower_offsets_partial_lines_and_truncation() {
    let tmp = TempDir::new("agentlab-fol-");
    let f = tmp.path().join("t.jsonl");
    std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":").unwrap();
    let mut got = Vec::new();
    // offset > 0 skips the (maybe partial) first line
    let mut fol = Follower::new(f.clone(), 3, 1.0);
    fol.poll(2.0, &mut |j| got.push(j));
    assert_eq!(got, [json!({ "b": 2 })]);
    assert_eq!((fol.committed().pos, fol.committed().skip, fol.last_grow), (16.0, false, 2.0));
    let mut a = std::fs::OpenOptions::new().append(true).open(&f).unwrap();
    std::io::Write::write_all(&mut a, b"3}\n").unwrap();
    fol.poll(3.0, &mut |j| got.push(j));
    assert_eq!(got.last(), Some(&json!({ "c": 3 })));
    assert_eq!(fol.committed().pos, 24.0);
    // nothing new: last_grow stays
    fol.poll(4.0, &mut |j| got.push(j));
    assert_eq!(fol.last_grow, 3.0);
    // truncated: read again from 0
    std::fs::write(&f, "{\"d\":4}\n").unwrap();
    fol.poll(5.0, &mut |j| got.push(j));
    assert_eq!(got.last(), Some(&json!({ "d": 4 })));
    // an offset at the end with no complete line yet still drops the skip flag (as JS)
    let mut f2 = Follower::new(f.clone(), 1, 0.0);
    std::fs::write(&f, "{\"d\":4}").unwrap();
    f2.poll(1.0, &mut |_| ());
    assert!(!f2.skip_first);
}

#[test]
fn read_tail_objects_and_latest_usage() {
    let tmp = TempDir::new("agentlab-tail-");
    let f = tmp.path().join("s.jsonl");
    let rec = |i: u32| {
        l(
            json!({ "type": "assistant", "cwd": "/w/my-proj", "gitBranch": "main", "message": { "model": "claude-x", "usage": { "input_tokens": i } } }),
        )
    };
    write(&f, &[rec(1), rec(2), rec(3)].join("\n"));
    let (objs, size) = read_tail_objects(&f, 1 << 20);
    assert_eq!((objs.len() as u64, size), (3, std::fs::metadata(&f).unwrap().len()));
    let (objs, _) = read_tail_objects(&f, rec(3).len() as u64 + 3);
    assert_eq!(objs.len(), 1, "the cut first line is dropped");
    assert_eq!(
        read_latest_usage(&f),
        Some(Usage {
            ctx: 3.0,
            model: Some("claude-x".into()),
            branch: Some("main".into()),
            cwd: Some("my-proj".into()),
            perm: None
        })
    );
    let txt = tmp.path().join("s.txt");
    write(&txt, &rec(1));
    assert_eq!(read_latest_usage(&txt), None, "only .jsonl paths");
    assert_eq!(read_latest_usage(&tmp.path().join("missing.jsonl")), None);
}

#[test]
fn latest_project_by_newest_transcript() {
    let tmp = TempDir::new("agentlab-lp-");
    let r = tmp.path();
    for (d, age) in [("a", 10.0), ("b", 20.0)] {
        write(&r.join(d).join("x.jsonl"), "{}");
        set_mtime(&r.join(d).join("x.jsonl"), NOW - age);
        set_mtime(&r.join(d), NOW - 100.0);
    }
    write(&r.join("file.jsonl"), "");
    assert_eq!(latest_project(r).as_deref(), Some("a"));
    set_mtime(&r.join("b"), NOW);
    assert_eq!(latest_project(r).as_deref(), Some("b"));
    assert_eq!(latest_project(&r.join("none")), None);
}

/// test/repos.test.mjs: 'parser attaches _paths to tool_start (and the head prompt); sanitize drops them'.
#[test]
fn parser_attaches_paths_that_sanitize_drops() {
    let (_vc, clock) = clock();
    let lines = [
        l(json!({ "type": "user", "cwd": "/home/u/proj", "message": { "role": "user", "content": "hi" } })),
        l(json!({ "type": "assistant", "cwd": "/home/u/proj", "message": { "id": "m1", "content": [{ "type": "tool_use", "id": "t1", "name": "Edit", "input": { "file_path": "/home/u/other/a.js", "old_string": "a", "new_string": "b" } }] } })),
        // a relative cwd: no _paths on the prompt
        l(json!({ "type": "user", "cwd": "rel/proj", "message": { "role": "user", "content": "again" } })),
    ]
    .join("\n");
    let evs = parse_jsonl(&lines, "s", "main", clock.clone());
    let p = evs.iter().find(|e| s(e, "type") == "prompt").unwrap();
    let ts = evs.iter().find(|e| s(e, "type") == "tool_start").unwrap();
    assert_eq!(p["_paths"], json!(["/home/u/proj"]));
    assert_eq!(ts["_paths"], json!(["/home/u/other/a.js", "/home/u/proj"]));
    // key order: _paths after the talk fields / after source
    assert!(l(p.clone()).ends_with(r#""source":"terminal","_paths":["/home/u/proj"]}"#), "{}", l(p.clone()));
    let prompts: Vec<&Value> = evs.iter().filter(|e| s(e, "type") == "prompt").collect();
    assert!(prompts[1].get("_paths").is_none());
    let clean = agent_lab::mapping::sanitize(ts, 0.0).unwrap();
    let txt = serde_json::to_string(&clean).unwrap();
    assert!(!txt.contains("/home/u"), "{txt}");
    assert_eq!(clean.cwd.as_deref(), Some("proj"));
    // a sub-agent's prompt is a think: no _paths
    let sub = parse_jsonl(&lines, "s", "a1", clock);
    assert!(sub.iter().filter(|e| s(e, "type") == "think").all(|e| e.get("_paths").is_none()));
}

/// test/xsession.test.mjs: the parser emits unresolved xmsg markers (SendMessage tool calls,
/// inbound peer origins / tags), never message bodies.
#[test]
fn parser_emits_xmsg_markers() {
    let (_vc, clock) = clock();
    let lines = [
        l(json!({ "type": "assistant", "timestamp": "2026-01-01T00:00:00Z", "message": { "id": "m1", "content": [{ "type": "tool_use", "id": "toolu_x", "name": "SendMessage", "input": { "to": "bbbbbbbb-2222", "message": "SECRET" } }] } })),
        l(json!({ "type": "user", "uuid": "u-5", "timestamp": "2026-01-01T00:00:01Z", "origin": { "kind": "peer", "from": "a1b2c3d4e5f6a7b8c", "handback": true, "body": "SECRET" }, "message": { "role": "user", "content": "SECRET" } })),
        l(json!({ "type": "user", "uuid": "u-6", "isMeta": true, "timestamp": "2026-01-01T00:00:02Z", "message": { "role": "user", "content": "<cross-session-message session=\"bbbbbbbb-2222\" name=\"B\">SECRET</cross-session-message>" } })),
        // text only, no tool: no marker
        l(json!({ "type": "assistant", "timestamp": "2026-01-01T00:00:03Z", "message": { "id": "m2", "content": [{ "type": "text", "text": "SECRET" }] } })),
    ]
    .join("\n");
    let evs = parse_jsonl(&lines, "S", "main", clock);
    assert_eq!(types(&evs), ["tool_start", "xmsg", "xmsg", "prompt", "xmsg", "think"]);
    let x: Vec<&Value> = evs.iter().filter(|e| s(e, "type") == "xmsg").collect();
    assert_eq!(x[0]["_xto"], json!("bbbbbbbb-2222"));
    assert_eq!(x[0]["k"], json!("toolu_x"));
    assert_eq!(x[0]["ts"], json!(1767225600000i64));
    assert_eq!(x[1]["_xin"], json!({ "refs": ["a1b2c3d4e5f6a7b8c"], "handback": true }));
    assert_eq!(x[1]["k"], json!("in:u-5"));
    assert_eq!(x[2]["_xin"]["refs"], json!(["bbbbbbbb-2222", "B"]));
    assert!(!l(Value::Array(evs.clone())).contains("SECRET"));
}
