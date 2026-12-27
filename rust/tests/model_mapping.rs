//! Port of test/mapping.test.mjs plus the mapping parts of test/legend-talk.test.mjs,
//! test/mail-statusline.test.mjs, test/names.test.mjs and test/demo.test.mjs (owner: model).

use agent_lab::js::stringify;
use agent_lab::mapping::*;
use agent_lab::meta::AgentMeta;
use serde_json::{json, Value};

fn one(p: Value) -> Value {
    let mut base = json!({ "session_id": "s1", "cwd": "/home/u/my-app", "transcript_path": "/t.jsonl" });
    for (k, v) in p.as_object().unwrap() {
        base[k] = v.clone();
    }
    normalize_hook_at(&base, None, 1.0).into_iter().next().unwrap_or(Value::Null)
}

#[test]
fn tools_map_to_lab_stations() {
    let cases = [
        ("Read", "microscope"),
        ("Grep", "microscope"),
        ("Glob", "microscope"),
        ("Edit", "computer"),
        ("Write", "computer"),
        ("MultiEdit", "computer"),
        ("NotebookEdit", "computer"),
        ("WebSearch", "antenna"),
        ("WebFetch", "antenna"),
        ("Agent", "summon"),
        ("Task", "summon"),
        ("mcp__github__search_code", "tube"),
        ("mcp__figma__get_screenshot", "tube"),
        ("TodoWrite", "console"),
        ("SomethingNew", "console"),
    ];
    for (tool, st) in cases {
        assert_eq!(station_for(tool, &json!({})), st, "{tool}");
    }
}

#[test]
fn bash_commands_flask_centrifuge_rocket() {
    let cases = [
        ("ls -la", "flask"),
        ("cat DEPLOY-NOTES.md", "flask"),
        ("echo deploy notes", "flask"),
        ("npm test", "centrifuge"),
        ("npm run build", "centrifuge"),
        ("node --test test/", "centrifuge"),
        ("npx vitest run", "centrifuge"),
        ("pytest -q", "centrifuge"),
        ("cargo test", "centrifuge"),
        ("cd app && ./gradlew assembleRelease", "centrifuge"),
        ("git push origin main", "rocket"),
        ("cd repo && git push", "rocket"),
        ("git -C repo push", "rocket"),
        ("npx supabase functions deploy fn --use-docker", "rocket"),
        ("firebase deploy", "rocket"),
        ("npm publish", "rocket"),
        ("bash scripts/deploy.sh", "rocket"),
    ];
    for (cmd, st) in cases {
        assert_eq!(bash_station(cmd), st, "{cmd}");
    }
    assert_eq!(station_for("Bash", &json!({ "command": "npm test" })), "centrifuge");
    assert_eq!(station_for("PowerShell", &json!({ "command": "git push" })), "rocket");
}

#[test]
fn not_viewer_lookahead_by_hand() {
    // NOT_VIEWER: a viewer command never launches the rocket, with or without the npx prefix
    assert_eq!(bash_station("mytool deploy"), "rocket");
    assert_eq!(bash_station("npx mytool deploy --prod"), "rocket");
    assert_eq!(bash_station("cat deploy"), "flask");
    assert_eq!(bash_station("head x deploy"), "flask");
    assert_eq!(bash_station("npx echo deploy"), "flask");
    assert_eq!(bash_station("ECHO deploy"), "flask");
    assert_eq!(bash_station("echoer deploy"), "rocket");
    assert_eq!(bash_station("pnpm exec foo deploy"), "rocket");
}

#[test]
fn every_trigger_example_triggers_it() {
    for t in ROCKET_TRIGGERS {
        assert_eq!(bash_station(t.example), "rocket", "{}", t.example);
    }
    for t in TEST_TRIGGERS {
        assert_eq!(bash_station(t.example), "centrifuge", "{}", t.example);
    }
    for cmd in [
        "gh pr merge 12 --squash",
        "npx supabase functions deploy fn",
        "npx wrangler deploy",
        "netlify deploy --prod",
        "supabase db push",
    ] {
        assert_eq!(bash_station(cmd), "rocket", "{cmd}");
    }
    for cmd in ["gh pr view 12", "git pull", "git status", "cat deploy.md"] {
        assert_ne!(bash_station(cmd), "rocket", "{cmd}");
    }
}

#[test]
fn stations_table() {
    assert_eq!(STATIONS.len(), 13);
    assert_eq!(STATIONS[0], "microscope");
    assert_eq!(STATIONS[12], "recycle");
    assert_eq!(PROMPT_SOURCES, &["telegram", "terminal", "channel", "task", "watch"]);
    assert_eq!(segments("a && b || c; d | e\nf ((g; ((h"), vec!["a", "b", "c", "d", "e", "f ((g", "h"]);
}

#[test]
fn summaries_never_contain_arguments_that_could_hold_data() {
    assert_eq!(summarize("Read", &json!({ "file_path": "C:\\work\\proj\\src\\index.ts" })), "index.ts");
    assert_eq!(summarize("Write", &json!({ "file_path": "/home/u/app/.env", "content": "API_KEY=zzz" })), ".env");
    assert_eq!(summarize("Bash", &json!({ "command": "curl -H \"Authorization: Bearer abc\" https://x" })), "curl");
    assert_eq!(summarize("Bash", &json!({ "command": "cd /x && git push origin main" })), "git push");
    assert_eq!(summarize("Bash", &json!({ "command": "TOKEN=abc npm run build" })), "npm run build");
    assert_eq!(
        summarize("Bash", &json!({ "command": "npx supabase functions deploy x" })),
        "supabase functions deploy"
    );
    assert_eq!(
        summarize("WebFetch", &json!({ "url": "https://user:pw@docs.example.com/path?q=1" })),
        "docs.example.com"
    );
    assert_eq!(summarize("mcp__github__search_code", &json!({ "q": "x" })), "github:search_code");
    assert_eq!(
        summarize("Agent", &json!({ "description": "Write unit tests", "prompt": "long prompt ..." })),
        "Write unit tests"
    );
    let q = format!("what is ghp_{}", "A".repeat(36));
    assert!(!summarize("WebSearch", &json!({ "query": q })).contains("ghp_"));
    assert_eq!(command_head("\"C:/Program Files/nodejs/node.exe\" secret-script.js --key=1"), "node");
    assert_eq!(command_head("$(evil) x"), "shell");
    assert_eq!(command_head(""), "shell");
    // extra coverage
    assert_eq!(command_head("git -C repo push origin"), "git push");
    assert_eq!(command_head("npx supabase db push"), "supabase db push");
    assert_eq!(summarize("mcp__claude_ai_Gmail__send_message", &json!({})), "Gmail:send_message");
    assert_eq!(summarize("Read", &json!({})), "Read");
    assert_eq!(summarize("Grep", &json!({ "pattern": "foo" })), "/foo/");
    assert_eq!(summarize("WebFetch", &json!({ "url": 5 })), "web");
    assert_eq!(summarize("Skill", &Value::Null), "skill");
}

#[test]
fn normalize_hook_every_event() {
    assert_eq!(one(json!({ "hook_event_name": "SessionStart", "source": "startup" }))["type"], "session");
    assert_eq!(one(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "my private prompt" }))["summary"], "");
    let pre =
        one(json!({ "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": { "command": "npm test" } }));
    assert_eq!(
        [&pre["type"], &pre["station"], &pre["summary"], &pre["aid"], &pre["cwd"]],
        [&json!("tool_start"), &json!("centrifuge"), &json!("npm test"), &json!("main"), &json!("my-app")]
    );
    let post = one(
        json!({ "hook_event_name": "PostToolUse", "tool_name": "Read", "tool_input": { "file_path": "/a/b.md" }, "tool_response": {} }),
    );
    assert_eq!([&post["type"], &post["ok"], &post["summary"]], [&json!("tool_end"), &json!(true), &json!("b.md")]);
    assert_eq!(
        one(
            json!({ "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_input": { "command": "npm test" } })
        )["ok"],
        false
    );
    assert_eq!(
        one(
            json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": {}, "tool_response": { "interrupted": true } })
        )["ok"],
        false
    );
    assert_eq!(
        one(json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_response": { "exit_code": 2 } }))
            ["ok"],
        false
    );
    let end = |command: &str, response: Value| {
        let call = json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": { "command": command }, "tool_response": response });
        one(call)["ok"].clone()
    };
    let (push, went) = ("git push 2>&1 | tail -1", "   1a2b3c4..5d6e7f8  main -> main");
    let refused = "hint: See the 'Note about fast-forwards' in 'git push --help' for details.";
    assert_eq!(end(push, json!({ "stdout": refused })), false, "a pipe hides the exit code of git, not its words");
    assert_eq!(end(push, json!({ "stdout": format!("{refused}\n{went}") })), true, "the second try got through");
    assert_eq!(end("npm test", json!({ "stdout": "", "backgroundTaskId": "b1" })), Value::Null, "it goes on");
    let launch = json!({ "session_id": "s1", "hook_event_name": "PostToolUse", "tool_name": "Workflow",
        "tool_response": { "status": "async_launched", "runId": "wf_1", "workflowName": "release-notes" } });
    let evs = normalize_hook_at(&launch, None, 1.0);
    assert_eq!(evs.len(), 2);
    assert_eq!(
        evs[1],
        json!({ "ts": 1, "sid": "s1", "aid": "main", "type": "workflow", "batch": "wf_1", "label": "release-notes" })
    );
    assert_eq!(
        one(
            json!({ "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": { "command": "rm -rf x" } })
        )["type"],
        "wait"
    );
    assert_eq!(
        one(
            json!({ "hook_event_name": "Notification", "message": "Claude needs your permission to use Bash", "notification_type": "permission_prompt" })
        )["type"],
        "wait"
    );
    assert_eq!(
        one(
            json!({ "hook_event_name": "Notification", "message": "Claude is waiting for your input", "notification_type": "idle_prompt" })
        )["type"],
        "stop"
    );
    let spawn = one(
        json!({ "hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_input": { "description": "Map routes", "prompt": "p" } }),
    );
    assert_eq!(spawn["spawnLabel"], "Map routes");
    let rm = |_: &str, _: &Value| Some(AgentMeta { description: "Map routes".into(), ..Default::default() });
    let p = json!({ "session_id": "s1", "cwd": "/home/u/my-app", "hook_event_name": "SubagentStart", "agent_id": "a9", "agent_type": "Explore" });
    let sa = &normalize_hook(&p, Some(&rm))[0];
    assert_eq!(
        [&sa["type"], &sa["aid"], &sa["label"], &sa["agentType"]],
        [&json!("agent_start"), &json!("a9"), &json!("Map routes"), &json!("Explore")]
    );
    assert_eq!(one(json!({ "hook_event_name": "SubagentStop", "agent_id": "a9" }))["type"], "agent_stop");
    assert_eq!(
        one(
            json!({ "hook_event_name": "PreToolUse", "agent_id": "a9", "tool_name": "Grep", "tool_input": { "pattern": "x" } })
        )["aid"],
        "a9"
    );
    assert_eq!(one(json!({ "hook_event_name": "Stop" }))["type"], "stop");
    assert_eq!(one(json!({ "hook_event_name": "PreCompact", "trigger": "auto" }))["type"], "compact");
    assert_eq!(one(json!({ "hook_event_name": "SessionEnd", "reason": "exit" }))["type"], "session_end");
    assert!(normalize_hook_at(&json!({ "hook_event_name": "Unknown" }), None, 1.0).is_empty());
    assert!(normalize_hook(&Value::Null, None).is_empty());
}

#[test]
fn normalize_hook_key_order_and_undefined() {
    // undefined keys keep their literal position (dropped from the output like JSON.stringify)
    let ev = normalize_hook_at(
        &json!({ "hook_event_name": "PreToolUse", "session_id": "s", "tool_name": "Read", "tool_input": { "file_path": "/x/y.ts" }, "tool_use_id": "t1" }),
        None,
        7.0,
    );
    assert_eq!(
        stringify(&ev),
        r#"[{"ts":7,"sid":"s","aid":"main","type":"tool_start","tool":"Read","station":"microscope","summary":"y.ts","toolUseId":"t1"}]"#
    );
    let rm = |_: &str, _: &Value| {
        Some(AgentMeta { description: "Job".into(), agent_type: "Explore".into(), ..Default::default() })
    };
    let ev = normalize_hook_at(
        &json!({ "hook_event_name": "SubagentStart", "session_id": "s", "agent_id": "a1", "cwd": "/p/q" }),
        Some(&rm),
        1.0,
    );
    assert_eq!(
        stringify(&ev),
        r#"[{"ts":1,"sid":"s","aid":"a1","cwd":"q","type":"agent_start","label":"Job","agentType":"Explore"}]"#
    );
    let rm2 = |_: &str, _: &Value| {
        Some(AgentMeta { description: "Job".into(), tool_use_id: Some("tu".into()), ..Default::default() })
    };
    let ev = normalize_hook_at(
        &json!({ "hook_event_name": "SubagentStop", "session_id": "s", "agent_id": "a1" }),
        Some(&rm2),
        1.0,
    );
    assert_eq!(
        stringify(&ev),
        r#"[{"ts":1,"sid":"s","aid":"a1","type":"agent_stop","label":"Job","parentToolUseId":"tu"}]"#
    );
}

#[test]
fn sanitize_drops_unknown_types_and_re_redacts() {
    assert!(sanitize(&json!({ "type": "evil" }), 1.0).is_none());
    assert!(sanitize(&json!([1]), 1.0).is_none());
    let ev = sanitize(&json!({ "type": "tool_start", "sid": "s", "aid": "main", "tool": "Bash", "station": "nope", "summary": "password=abc", "ts": 5 }), 1.0).unwrap();
    assert_eq!(ev.summary.as_deref(), Some("password=***"));
    assert_eq!(ev.station, None);
    assert_eq!(ev.ts.0, 5.0);
    // non-numeric ts falls back to now
    assert_eq!(sanitize(&json!({ "type": "stop", "ts": "5" }), 9.0).unwrap().ts.0, 9.0);
    // field order = sanitizeEvent
    let ev = sanitize(
        &json!({ "tokens": { "ctx": 1.6, "out": -1 }, "toolUseId": "t", "lines": { "add": 2e7, "del": "x" }, "branch": "main", "model": "claude-opus-5-5[1m]",
                 "source": "telegram", "ok": true, "cwd": "c", "talkTo": "", "summary": null, "type": "tool_start", "ts": 3 }),
        0.0,
    )
    .unwrap();
    assert_eq!(
        stringify(&ev),
        r#"{"ts":3,"sid":"session","aid":"main","type":"tool_start","summary":"","talkTo":"","cwd":"c","ok":true,"source":"telegram","model":"claude-opus-5-5[1m]","branch":"main","lines":{"add":1000000,"del":0},"toolUseId":"t","tokens":{"ctx":2}}"#
    );
    assert_eq!(sanitize(&json!({ "type": "usage", "model": "bad/model" }), 0.0).unwrap().model, None);
}

#[test]
fn workflow_phase_batch() {
    let ev = sanitize(
        &json!({ "type": "agent_start", "sid": "s", "aid": "a1", "phase": "Implement", "batch": "wf_abc" }),
        0.0,
    )
    .unwrap();
    assert_eq!((ev.phase.as_deref(), ev.batch.as_deref()), (Some("Implement"), Some("wf_abc")));
    let long = sanitize(
        &json!({ "type": "agent_start", "sid": "s", "aid": "a1", "phase": "password=hunter2hunter2 and a lot more words", "batch": "x".repeat(80) }),
        0.0,
    )
    .unwrap();
    let ph = long.phase.unwrap();
    assert!(ph.encode_utf16().count() <= 24 && !ph.contains("hunter2"), "{ph}");
    assert!(long.batch.unwrap().encode_utf16().count() <= 24);
    let rm = |_: &str, _: &Value| {
        Some(AgentMeta {
            description: "impl:A2".into(),
            agent_type: "workflow-subagent".into(),
            phase: "Implement".into(),
            batch: "wf_1".into(),
            ..Default::default()
        })
    };
    let evs = normalize_hook(
        &json!({ "hook_event_name": "PreToolUse", "session_id": "s", "agent_id": "a1", "tool_name": "Read", "tool_input": { "file_path": "/x/y.ts" } }),
        Some(&rm),
    );
    assert_eq!(
        [&evs[0]["label"], &evs[0]["phase"], &evs[0]["batch"]],
        [&json!("impl:A2"), &json!("Implement"), &json!("wf_1")]
    );
    let st =
        normalize_hook(&json!({ "hook_event_name": "SubagentStart", "session_id": "s", "agent_id": "a1" }), Some(&rm));
    assert_eq!(
        [&st[0]["type"], &st[0]["phase"], &st[0]["batch"]],
        [&json!("agent_start"), &json!("Implement"), &json!("wf_1")]
    );
    let rm2 = |_: &str, _: &Value| Some(AgentMeta { description: "x".into(), ..Default::default() });
    let plain =
        normalize_hook(&json!({ "hook_event_name": "SubagentStart", "session_id": "s", "agent_id": "a2" }), Some(&rm2));
    assert!(plain[0].get("phase").is_none());
}

#[test]
fn send_message_and_handback_become_talk_events() {
    assert_eq!(station_for("SendMessage", &json!({})), "talk");
    assert_eq!(
        talk_info("SendMessage", &json!({ "to": "a2", "message": "secret plan" }), "main"),
        Some(json!({ "talkTo": "a2", "talkKind": "task" }))
    );
    assert_eq!(
        talk_info("SubagentHandback", &json!({ "message": "report text" }), "a2"),
        Some(json!({ "talkTo": "main", "talkKind": "report" }))
    );
    assert_eq!(talk_info("Read", &json!({}), "main"), None);
    let ev = normalize_hook(
        &json!({ "hook_event_name": "PreToolUse", "session_id": "s", "tool_name": "SendMessage", "tool_input": { "to": "a2", "message": "password=hunter2 do X" } }),
        None,
    )
    .remove(0);
    assert_eq!(
        [&ev["station"], &ev["talkTo"], &ev["talkKind"], &ev["summary"]],
        [&json!("talk"), &json!("a2"), &json!("task"), &json!("")]
    );
    assert!(!stringify(&sanitize(&ev, 0.0)).contains("hunter2"));
}

#[test]
fn mcp_tools_go_to_the_tube() {
    assert_eq!(station_for("mcp__github__create_issue", &json!({})), "tube");
    let ev = normalize_hook(
        &json!({ "hook_event_name": "PostToolUseFailure", "session_id": "s", "tool_name": "mcp__docs__fetch", "tool_input": { "url": "https://x" } }),
        None,
    )
    .remove(0);
    assert_eq!([&ev["type"], &ev["station"], &ev["ok"]], [&json!("tool_end"), &json!("tube"), &json!(false)]);
}

const TG: &str = r#"<channel source="plugin:telegram:telegram" chat_id="1" message_id="2" user="someone">please do the thing</channel>"#;

#[test]
fn prompt_source_telegram_vs_terminal() {
    assert_eq!(prompt_source(TG), "telegram");
    assert_eq!(prompt_source(r#"<channel source="plugin:slack:slack">hi</channel>"#), "channel");
    assert_eq!(prompt_source("fix the bug please"), "terminal");
    let watch = |event: &str| {
        format!("<task-notification>\n<summary>Monitor event: \"the log\"</summary>\n<event>{event}</event>\n</task-notification>")
    };
    assert_eq!(prompt_source(&watch("[Monitor expired after 30m with no events delivered.]")), "watch");
    assert_eq!(prompt_source(&watch(TG)), "task");
    let ev = normalize_hook(&json!({ "hook_event_name": "UserPromptSubmit", "session_id": "s", "prompt": TG }), None)
        .remove(0);
    assert_eq!([&ev["type"], &ev["source"], &ev["summary"]], [&json!("prompt"), &json!("telegram"), &json!("")]);
    assert!(!stringify(&sanitize(&ev, 0.0)).contains("please do the thing"));
    assert_eq!(sanitize(&json!({ "type": "prompt", "sid": "s", "source": "evil" }), 0.0).unwrap().source, None);
}

#[test]
fn line_deltas_for_edits() {
    assert_eq!(
        line_delta("Edit", &json!({ "old_string": "a\nb", "new_string": "a\nb\nc" })),
        Some(json!({ "add": 3, "del": 2 }))
    );
    assert_eq!(line_delta("Write", &json!({ "content": "x\ny" })), Some(json!({ "add": 2, "del": 0 })));
    assert_eq!(
        line_delta("MultiEdit", &json!({ "edits": [{ "old_string": "a", "new_string": "b\nc" }] })),
        Some(json!({ "add": 2, "del": 1 }))
    );
    assert_eq!(line_delta("Read", &json!({})), None);
    let ev = normalize_hook(
        &json!({ "hook_event_name": "PreToolUse", "session_id": "s", "tool_name": "Edit", "tool_input": { "file_path": "/a/b.ts", "old_string": "x", "new_string": "y\nz" } }),
        None,
    )
    .remove(0);
    assert_eq!(stringify(&sanitize(&ev, 0.0).unwrap().lines), r#"{"add":2,"del":1}"#);
}

fn sl_json() -> Value {
    json!({
        "session_id": "sess-1", "cwd": "/home/u/work/secret-client/app",
        "workspace": { "current_dir": "/home/u/work/secret-client/app" },
        "model": { "id": "claude-opus-5-5", "display_name": "Opus 5.5" }, "effort": { "level": "high" }, "fast_mode": false,
        "context_window": { "used_percentage": 37.4, "total_input_tokens": 70000, "total_output_tokens": 4800, "context_window_size": 200000 },
        "rate_limits": { "five_hour": { "used_percentage": 42, "resets_at": 2000000000u64 }, "seven_day": { "used_percentage": 18, "resets_at": 2000300000u64 } },
        "cost": { "total_cost_usd": 1.234, "total_duration_ms": 3900000, "total_lines_added": 120, "total_lines_removed": 30 },
        "transcript_path": "/home/u/.claude/projects/x/sess-1.jsonl", "output_style": { "name": "default" }
    })
}

#[test]
fn statusline_json_is_reduced_to_the_shown_fields() {
    let f = statusline_fields(&sl_json());
    assert_eq!(
        stringify(&f),
        r#"{"folder":"app","model":"Opus 5.5","effort":"high","ctxPct":37.4,"ctxUsed":74800,"ctxSize":200000,"five":{"pct":42,"resets":2000000000},"seven":{"pct":18,"resets":2000300000},"cost":1.234,"durationMs":3900000,"added":120,"removed":30}"#
    );
    assert!(!stringify(&f).contains("secret-client"));
    assert_eq!(stringify(&statusline_fields(&f)), stringify(&f), "idempotent");
}

#[test]
fn statusline_js_coercions() {
    assert_eq!(stringify(&statusline_fields(&json!("x"))), "{}");
    assert_eq!(stringify(&statusline_fields(&json!([1, 2]))), "{}");
    // `+`: bools become numbers, strings / objects make the sum a string (field omitted)
    let cw = |a: Value, b: Value| {
        statusline_fields(&json!({ "context_window": { "total_input_tokens": a, "total_output_tokens": b } }))
    };
    assert_eq!(stringify(&cw(json!(true), json!(4))), r#"{"ctxUsed":5}"#);
    assert_eq!(stringify(&cw(json!(null), json!(4))), r#"{"ctxUsed":4}"#);
    assert_eq!(stringify(&cw(json!("1"), json!(4))), "{}");
    assert_eq!(stringify(&cw(json!({}), json!(4))), "{}");
    assert_eq!(stringify(&cw(json!(0), json!(0))), "{}");
    // `d.five && …` keeps a falsy d.five as it is
    assert_eq!(
        stringify(&statusline_fields(&json!({ "five": null, "seven": 0, "fast": true }))),
        r#"{"fast":true,"five":null,"seven":0}"#
    );
    assert_eq!(stringify(&statusline_fields(&json!({ "five": { "pct": 3 } }))), r#"{"five":{"pct":3}}"#);
    assert_eq!(stringify(&statusline_fields(&json!({ "five": { "pct": "3" } }))), "{}");
    assert_eq!(
        stringify(&statusline_fields(&json!({ "model": { "x": 1 }, "effort": "", "vim": "INSERT" }))),
        r#"{"vim":"INSERT"}"#
    );
}

#[test]
fn sanitize_keeps_sl_reduced() {
    let ev = sanitize(&json!({ "type": "statusline", "sid": "sess-1", "sl": sl_json(), "ts": 1 }), 0.0).unwrap();
    assert_eq!(ev.sl.as_ref().unwrap()["folder"], "app");
    assert_eq!(ev.sl.as_ref().unwrap()["cost"], 1.234);
}

#[test]
fn demo_swarm_start_sanitized() {
    let ev = sanitize(&json!({ "type": "agent_start", "sid": "demo", "phase": "Implement", "batch": "wf_demo1", "label": "impl:1", "aid": "w1" }), 0.0).unwrap();
    assert_eq!((ev.phase.as_deref(), ev.batch.as_deref()), (Some("Implement"), Some("wf_demo1")));
}

// ---- repos.test.mjs / world.test.mjs: repo, country, xmsg sanitize; _xto from the hook ----

#[test]
fn sanitize_repo_keeps_key_name_branch_kind_only() {
    let r = sanitize(
        &json!({ "type": "repo", "sid": "s", "aid": "main", "ts": 1,
            "repo": { "key": "abc123def456", "name": "x".repeat(80), "branch": "b".repeat(90), "kind": "worktree", "root": "/secret/root" },
            "home": true, "paths": ["/secret"], "_paths": ["/secret"] }),
        0.0,
    )
    .unwrap();
    let rr = r.repo.as_ref().unwrap();
    assert_eq!(rr.key, "abc123def456");
    assert!(rr.name.chars().count() <= 40 && rr.branch.chars().count() <= 60);
    assert_eq!(rr.kind, "worktree");
    assert_eq!(r.home, Some(true));
    let text = stringify(&r);
    assert!(!text.contains("/secret"), "{text}");
    assert!(text.contains(r#""type":"repo","repo":{"key":"abc123def456","name":""#), "{text}");
    assert!(text.ends_with(r#""kind":"worktree"},"home":true}"#), "{text}");
    for bad in [
        json!({ "type": "repo", "sid": "s", "repo": { "key": "../x", "name": "n", "kind": "repo" } }),
        json!({ "type": "repo", "sid": "s", "repo": { "key": "k", "name": "n", "kind": "evil" } }),
        json!({ "type": "repo", "sid": "s" }),
        json!({ "type": "repo", "sid": "s", "repo": { "key": "k".repeat(65), "kind": "repo" } }),
    ] {
        assert!(sanitize(&bad, 0.0).is_none(), "{bad}");
    }
    // home only when === true; name / branch String(x || '')
    let r = sanitize(
        &json!({ "type": "repo", "ts": 1, "repo": { "key": "k", "name": 7, "kind": "repo" }, "home": 1 }),
        0.0,
    )
    .unwrap();
    assert_eq!(
        stringify(&r),
        r#"{"ts":1,"sid":"session","aid":"main","type":"repo","repo":{"key":"k","name":"7","branch":"","kind":"repo"}}"#
    );
    // a non-repo event never carries repo / paths
    let t = sanitize(
        &json!({ "type": "tool_start", "sid": "s", "tool": "Read", "paths": ["/secret/a"], "_paths": ["/secret/a"], "repo": { "key": "k", "name": "n", "kind": "repo" } }),
        0.0,
    )
    .unwrap();
    let text = stringify(&t);
    assert!(!text.contains("paths") && !text.contains("repo"), "{text}");
}

#[test]
fn sanitize_country_and_xmsg_whitelists() {
    assert!(sanitize(&json!({ "type": "country", "sid": "s", "name": "x", "key": "/home/me" }), 0.0).is_none());
    let c = sanitize(
        &json!({ "type": "country", "ts": 1, "sid": "s", "name": "Long name ".repeat(6), "key": "p0123", "cwd": "/home/me/app", "message": "hi" }),
        0.0,
    )
    .unwrap();
    assert_eq!(c.name.as_deref().unwrap().chars().count(), 32);
    assert_eq!(c.cwd, None);
    let text = stringify(&c);
    assert!(
        text.starts_with(r#"{"ts":1,"sid":"s","aid":"main","type":"country","key":"p0123","name":"Long"#),
        "{text}"
    );
    assert!(!text.contains("message"));

    for bad in [
        json!({ "type": "xmsg", "sid": "s", "k": "k1", "toSid": "t", "kind": "telepathy" }),
        json!({ "type": "xmsg", "sid": "s", "k": "k1", "toSid": "../x", "kind": "xsession" }),
        json!({ "type": "xmsg", "sid": "s", "k": "x".repeat(81), "toSid": "t", "kind": "xsession" }),
        json!({ "type": "xmsg", "sid": "s", "k": "a b", "toSid": "t", "kind": "xsession" }),
        json!({ "type": "xmsg", "sid": "s", "toSid": "t", "kind": "xsession" }),
    ] {
        assert!(sanitize(&bad, 0.0).is_none(), "{bad}");
    }
    let x = sanitize(
        &json!({ "type": "xmsg", "ts": 5, "sid": "s", "k": "toolu_1", "toSid": "t", "toAid": "bad aid!", "kind": "xsession",
            "body": "secret", "summary": "x", "_xto": "y", "tool": "SendMessage", "station": "talk", "cwd": "/a/b",
            "label": "L", "talkTo": "main", "talkKind": "task" }),
        0.0,
    )
    .unwrap();
    assert_eq!(
        stringify(&x),
        r#"{"ts":5,"sid":"s","aid":"main","type":"xmsg","k":"toolu_1","toSid":"t","kind":"xsession","toAid":"main"}"#
    );
    let x = sanitize(
        &json!({ "type": "xmsg", "ts": 5, "k": "in:u1.x", "toSid": "t", "toAid": "a-1", "kind": "handback" }),
        0.0,
    )
    .unwrap();
    assert_eq!(x.to_aid.as_deref(), Some("a-1"));
    assert_eq!(x.k.as_deref(), Some("in:u1.x"));
}

#[test]
fn hook_sub_agent_send_message_target_is_xto_and_sanitize_drops_it() {
    let sub = |input: Value| {
        one(
            json!({ "hook_event_name": "PreToolUse", "agent_id": "a9", "tool_name": "SendMessage", "tool_input": input }),
        )
    };
    let e = sub(json!({ "to": "bbbbbbbb-2222", "message": "hi" }));
    assert_eq!(e["_xto"], "bbbbbbbb-2222");
    assert_eq!(e["talkTo"], "main");
    assert_eq!(e["talkKind"], "report");
    assert!(stringify(&e).ends_with(r#""talkTo":"main","talkKind":"report","_xto":"bbbbbbbb-2222"}"#), "{e}");
    assert_eq!(sub(json!({ "recipient": "Brimstone" }))["_xto"], "Brimstone");
    assert_eq!(sub(json!({ "to": "", "recipient": "R" }))["_xto"], "R");
    assert!(sub(json!({ "to": "main" })).get("_xto").is_none());
    assert!(sub(json!({ "to": 5 })).get("_xto").is_none());
    assert!(sub(json!({})).get("_xto").is_none());
    assert_eq!(sub(json!({ "to": "ab cd ".repeat(30) }))["_xto"], format!("{}…", &"ab cd ".repeat(11)[..63]));
    // the head's SendMessage: talkTo carries the target, no _xto
    let h =
        one(json!({ "hook_event_name": "PreToolUse", "tool_name": "SendMessage", "tool_input": { "to": "other" } }));
    assert!(h.get("_xto").is_none());
    assert_eq!(h["talkTo"], "other");
    // not a talk tool
    let r = one(
        json!({ "hook_event_name": "PreToolUse", "agent_id": "a9", "tool_name": "Read", "tool_input": { "to": "x" } }),
    );
    assert!(r.get("_xto").is_none());
    // sanitize never passes it (nor _xin / _paths)
    let mut raw = sub(json!({ "to": "peer" }));
    raw["_xin"] = json!({ "refs": ["x"], "handback": true });
    raw["_paths"] = json!(["/home/u/a"]);
    let text = stringify(&sanitize(&raw, 0.0).unwrap());
    assert!(!text.contains("_x") && !text.contains("_paths") && !text.contains("peer"), "{text}");
}

#[test]
fn hook_events_never_carry_paths() {
    let h = one(
        json!({ "hook_event_name": "PreToolUse", "tool_name": "Read", "tool_input": { "file_path": "/home/u/proj/a.js" } }),
    );
    assert!(h.get("_paths").is_none() && h.get("paths").is_none());
}

#[test]
fn statusline_agent_lab_modes() {
    // `agent_lab` is added by scripts/statusline-tee.mjs (ultracode / permission mode / workflow size)
    let f = statusline_fields(
        &json!({ "model": { "display_name": "Opus 5.5" }, "agent_lab": { "ultracode": true, "permission_mode": "auto", "workflow_size": "unrestricted" } }),
    );
    assert_eq!(stringify(&f), r#"{"model":"Opus 5.5","ultra":true,"perm":"auto","wfSize":"unrestricted"}"#);
    assert_eq!(stringify(&statusline_fields(&f)), stringify(&f), "idempotent");
    assert_eq!(
        stringify(&statusline_fields(
            &json!({ "agent_lab": { "ultracode": "yes", "permission_mode": "a b", "workflow_size": "ünï" } })
        )),
        "{}"
    );
    assert_eq!(stringify(&statusline_fields(&json!({ "agent_lab": { "permission_mode": 5 }, "perm": "plan" }))), "{}");
    assert_eq!(
        stringify(&statusline_fields(&json!({ "agent_lab": { "permission_mode": null }, "perm": "plan" }))),
        r#"{"perm":"plan"}"#
    );
}

/// Port of test/permmode.test.mjs: every permission mode reaches the session status.
#[test]
fn permission_mode_from_hooks_and_sanitize() {
    use agent_lab::mapping::perm_mode;
    for m in ["default", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk", "someFutureMode"] {
        assert_eq!(perm_mode(Some(&serde_json::json!(m))).as_deref(), Some(m));
        let p = serde_json::json!({"hook_event_name": "PreToolUse", "session_id": "S", "cwd": "/w/app", "permission_mode": m,
            "tool_name": "Bash", "tool_input": {"command": "ls"}});
        let evs = agent_lab::mapping::normalize_hook_at(&p, None, 1000.0);
        assert_eq!(evs[0]["perm"], m);
        let ev = agent_lab::mapping::sanitize(&evs[0], 1000.0).unwrap();
        assert_eq!(ev.perm.as_deref(), Some(m));
        let mut st = agent_lab::state::State::new();
        agent_lab::state::apply(&mut st, &ev, 1000.0);
        assert_eq!(st.sessions.get("S").unwrap().status.perm.as_deref(), Some(m));
    }
    for x in [
        serde_json::json!(""),
        serde_json::json!("a b"),
        serde_json::json!("x".repeat(25)),
        serde_json::json!(5),
        serde_json::json!("-x"),
    ] {
        assert_eq!(perm_mode(Some(&x)), None, "{x}");
    }
    let stop = agent_lab::mapping::normalize_hook_at(
        &serde_json::json!({"hook_event_name": "Stop", "session_id": "S"}),
        None,
        1.0,
    );
    assert!(stop[0].get("perm").is_none());
}
