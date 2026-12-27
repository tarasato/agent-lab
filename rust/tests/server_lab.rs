//! The lab actor behind the HTTP routes: publish / prune / hook cap / hookUsage / learnRoot /
//! statusline / sweep / handoff + restore / startSources (tail, demo).
//! Ports the createLabServer parts of test/server.test.mjs, test/names.test.mjs,
//! test/mail-statusline.test.mjs, test/sysmon.test.mjs and test/live.test.mjs.

#[path = "server_util.rs"]
mod util;

use agent_lab::event::Handoff;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use util::*;

fn tool(sid: &str, aid: &str, ts: f64) -> Value {
    json!({ "ts": ts, "sid": sid, "aid": aid, "type": "tool_start", "tool": "Bash", "station": "centrifuge", "summary": "npm test" })
}

// ------------------------------------------------------------------ test/server.test.mjs

#[tokio::test]
async fn hook_script_to_server_to_state() {
    let tmp = TempDir::new("lab");
    let s = start(opts(&repo_root())).await;
    let _ = &tmp;
    if node().is_none() {
        return;
    }
    let payload = json!({ "hook_event_name": "PreToolUse", "session_id": "sx", "cwd": "/w/demo", "tool_name": "Bash", "tool_input": { "command": "git push origin main --token=abc" } });
    let res = run_node(&["hooks/agent-lab-hook.mjs"], &payload.to_string(), s.port()).await;
    assert_eq!(res, (0, String::new()), "hook prints nothing and exits 0");
    s.flush().await;
    let st = s.state().await;
    let head = &st["sessions"]["sx"]["agents"]["main"];
    assert_eq!(head["station"], "rocket");
    assert_eq!(head["summary"], "git push");
    let st = get(s.addr, "/api/state").await.json();
    assert!(st["state"]["sessions"]["sx"].is_object());
    s.h.close().await;
}

// ------------------------------------------------------------------ publish / prune / cap

#[tokio::test]
async fn prune_keeps_the_12_latest_sessions() {
    let tmp = TempDir::new("lab");
    let s = start(opts(tmp.path())).await;
    // 13 sessions, the 5th is the oldest
    let evs: Vec<Value> =
        (0..13).map(|i| tool(&format!("s{i}"), "main", if i == 4 { T0 - 1e6 } else { T0 + i as f64 })).collect();
    s.h.publish(evs);
    let st = s.state().await;
    let keys: Vec<&str> = st["sessions"].as_object().unwrap().keys().map(|k| k.as_str()).collect();
    assert_eq!(keys.len(), 12);
    assert!(!keys.contains(&"s4"), "the oldest session goes");
    // ties: the stable sort keeps insertion order, so the last one of equal lastAt goes
    let tmp2 = TempDir::new("lab");
    let s2 = start(opts(tmp2.path())).await;
    s2.h.publish((0..13).map(|i| tool(&format!("t{i}"), "main", T0)).collect());
    let st = s2.state().await;
    let keys: Vec<String> = st["sessions"].as_object().unwrap().keys().cloned().collect();
    assert_eq!(keys, (0..12).map(|i| format!("t{i}")).collect::<Vec<_>>());
    s.h.close().await;
    s2.h.close().await;
}

#[tokio::test]
async fn hook_takes_at_most_20_events() {
    let tmp = TempDir::new("lab");
    let s = start(opts(tmp.path())).await;
    let mut c = Sse::connect(s.addr).await;
    c.frame().await;
    let evs: Vec<Value> = (0..25).map(|i| tool("s", &format!("a{i:02}"), T0 + i as f64)).collect();
    assert_eq!(post_json(s.addr, "/hook", &json!({ "events": evs })).await, 204);
    let (name, out) = parse_frame(&c.frame().await);
    assert_eq!(name, "ev");
    let aids: Vec<&str> = out.as_array().unwrap().iter().map(|e| e["aid"].as_str().unwrap()).collect();
    assert_eq!(aids.len(), 20, "one ev frame with events.slice(0, 20)");
    assert_eq!((aids[0], aids[19]), ("a00", "a19"));
    s.flush().await;
    assert!(s.state().await["sessions"]["s"]["agents"]["a20"].is_null());
    // `events` that is not an array is no events
    assert_eq!(post_json(s.addr, "/hook", &json!({ "events": { "0": tool("s", "x", T0) } })).await, 204);
    assert_eq!(c.frame_within(100).await, None);
    s.h.close().await;
}

#[tokio::test]
async fn on_change_runs_after_each_non_empty_publish() {
    let tmp = TempDir::new("lab");
    let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let h2 = hits.clone();
    let s = start_with(opts(tmp.path()), move |l| {
        l.on_change = Some(Box::new(move || {
            h2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }))
    })
    .await;
    s.h.publish(vec![json!({ "type": "bogus" })]);
    s.h.publish(vec![]);
    s.h.publish(vec![tool("s", "main", T0), tool("s", "main", T0 + 1.0)]);
    s.flush().await;
    assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
    s.h.close().await;
}

// ------------------------------------------------------------------ statusline (test/mail-statusline.test.mjs)

fn sl_json() -> Value {
    json!({
        "session_id": "sess-1", "cwd": "/home/u/work/secret-client/app",
        "workspace": { "current_dir": "/home/u/work/secret-client/app" },
        "model": { "id": "claude-opus-5-5", "display_name": "Opus 5.5" }, "effort": { "level": "high" }, "fast_mode": false,
        "context_window": { "used_percentage": 37.4, "total_input_tokens": 70000, "total_output_tokens": 4800, "context_window_size": 200000 },
        "rate_limits": { "five_hour": { "used_percentage": 42, "resets_at": 2000000000 }, "seven_day": { "used_percentage": 18, "resets_at": 2000300000 } },
        "cost": { "total_cost_usd": 1.234, "total_duration_ms": 3900000, "total_lines_added": 120, "total_lines_removed": 30 },
        "transcript_path": "/home/u/.claude/projects/x/sess-1.jsonl", "output_style": { "name": "default" },
    })
}

#[tokio::test]
async fn statusline_post_keeps_only_the_shown_fields() {
    let tmp = TempDir::new("lab");
    let s = start(opts(tmp.path())).await;
    let mut c = Sse::connect(s.addr).await;
    c.frame().await;
    assert_eq!(post_json(s.addr, "/statusline", &sl_json()).await, 204);
    let (name, evs) = parse_frame(&c.frame().await);
    assert_eq!(name, "ev");
    let ev = &evs[0];
    assert_eq!(
        (ev["ts"].as_f64(), ev["sid"].as_str(), ev["aid"].as_str(), ev["type"].as_str()),
        (Some(T0), Some("sess-1"), Some("main"), Some("statusline"))
    );
    assert!(!evs.to_string().contains("secret-client"));
    s.flush().await;
    let sl = s.state().await["sessions"]["sess-1"]["sl"].clone();
    assert_eq!(sl["folder"], "app");
    assert_eq!(sl["cost"], json!(1.234));
    // no string session_id: nothing published, still 204
    assert_eq!(post_json(s.addr, "/statusline", &json!({ "session_id": 5 })).await, 204);
    assert_eq!(post_json(s.addr, "/statusline", &json!([1])).await, 204);
    assert_eq!(c.frame_within(100).await, None);
    s.h.close().await;
}

#[tokio::test]
async fn statusline_tee_passes_the_line_through_and_posts_to_the_lab() {
    let tmp = TempDir::new("lab");
    let s = start(opts(tmp.path())).await;
    if node().is_none() {
        return;
    }
    let child = "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>process.stdout.write('LINE '+JSON.parse(d).model.display_name))";
    let out =
        run_node(&["scripts/statusline-tee.mjs", "--", "node", "-e", child], &sl_json().to_string(), s.port()).await;
    assert_eq!(out, (0, "LINE Opus 5.5".to_string()));
    let got = eventually(3000, || async { !s.state().await["sessions"]["sess-1"].is_null() }).await;
    assert!(got);
    let sl = s.state().await["sessions"]["sess-1"]["sl"].clone();
    assert_eq!(sl["folder"], "app");
    assert_eq!(sl["cost"], json!(1.234));
    s.h.close().await;
}

// ------------------------------------------------------------------ hookUsage

fn usage_line(model: &str, branch: &str) -> String {
    json!({ "type": "assistant", "gitBranch": branch, "cwd": "/home/u/demo",
        "message": { "id": "m1", "role": "assistant", "model": model,
            "usage": { "input_tokens": 10, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 90, "output_tokens": 42 },
            "content": [{ "type": "text", "text": "hi" }] } })
    .to_string()
}

#[tokio::test]
async fn hook_usage_reads_the_transcript_inside_the_projects_root_throttled() {
    let root = TempDir::new("proj");
    let other = TempDir::new("other");
    let proj = root.path().join("-home-u-demo");
    std::fs::create_dir_all(&proj).unwrap();
    let tp = proj.join("s1.jsonl");
    std::fs::write(&tp, usage_line("claude-opus-5-5", "main") + "\n").unwrap();
    let outside = other.path().join("s2.jsonl");
    std::fs::write(&outside, usage_line("x", "y") + "\n").unwrap();
    let s = start(opts(root.path())).await;
    let mut c = Sse::connect(s.addr).await;
    c.frame().await;
    let post = |sid: &str, tp: Value| {
        let body = json!({ "events": [tool(sid, "main", T0)], "transcriptPath": tp });
        let a = s.addr;
        async move { post_json(a, "/hook", &body).await }
    };

    // the path is normalised before the root check (path.resolve)
    let dotted = format!("{}/../{}/s1.jsonl", proj.display(), proj.file_name().unwrap().to_string_lossy());
    assert_eq!(post("s1", json!(dotted)).await, 204);
    let (_, evs) = parse_frame(&c.frame().await);
    assert_eq!(evs[0]["type"], "tool_start");
    // a transcript path learnt for the first time: the session's country comes first
    let (_, evs) = parse_frame(&c.frame().await);
    assert_eq!(
        (evs[0]["type"].as_str(), evs[0]["name"].as_str(), evs[0]["key"].as_str()),
        (Some("country"), Some("demo"), Some(agent_lab::xsession::country_key("-home-u-demo").as_str()))
    );
    let (_, evs) = parse_frame(&c.frame().await);
    let u = &evs[0];
    assert_eq!(u["type"], "usage");
    assert_eq!(u["tokens"], json!({ "ctx": 1100 }));
    assert_eq!((u["model"].as_str(), u["branch"].as_str()), (Some("claude-opus-5-5"), Some("main")));
    assert_eq!(s.h.with(|l| l.transcripts.get("s1").cloned()).await.unwrap(), Some(tp.clone()));

    // at most once per 4 s per sid
    assert_eq!(post("s1", json!(tp.to_string_lossy())).await, 204);
    assert_eq!(parse_frame(&c.frame().await).1[0]["type"], "tool_start");
    assert_eq!(c.frame_within(100).await, None, "throttled");
    s.advance(4000.0).await;
    assert_eq!(post("s1", json!(tp.to_string_lossy())).await, 204);
    c.frame().await;
    assert_eq!(parse_frame(&c.frame().await).1[0]["type"], "usage");

    // transcripts: first set only (a later path does not replace it)
    let tp2 = proj.join("s1b.jsonl");
    std::fs::write(&tp2, usage_line("m", "b") + "\n").unwrap();
    assert_eq!(post("s1", json!(tp2.to_string_lossy())).await, 204);
    assert_eq!(parse_frame(&c.frame().await).1[0]["type"], "tool_start");
    assert_eq!(s.h.with(|l| l.transcripts.get("s1").cloned()).await.unwrap(), Some(tp.clone()));

    // outside the projects root: not recorded, not read
    assert_eq!(post("s2", json!(outside.to_string_lossy())).await, 204);
    assert_eq!(parse_frame(&c.frame().await).1[0]["type"], "tool_start");
    assert_eq!(c.frame_within(100).await, None);
    assert_eq!(s.h.with(|l| l.transcripts.contains_key("s2")).await, Some(false));
    // no transcriptPath / a falsy one: nothing at all (not even the throttle)
    assert_eq!(post("s3", json!("")).await, 204);
    s.flush().await;
    assert_eq!(s.h.with(|l| l.usage_throttle.contains_key("s3")).await, Some(false));
    s.h.close().await;
}

#[tokio::test]
async fn background_jobs_of_the_head_and_of_its_sub_agents_reach_the_browser() {
    let root = TempDir::new("jobs");
    let (main, subs) = (root.path().join("demo/s1.jsonl"), root.path().join("demo/s1/subagents"));
    let tasks = root.path().join("tmp/s1/tasks");
    for d in [&subs, &tasks] {
        std::fs::create_dir_all(d).unwrap();
    }
    let start_job = |file: &PathBuf, id: &str| {
        let call = json!({ "type": "tool_use", "id": "u", "name": "Bash", "input": { "command": "make", "description": format!("Build {id}") } });
        let result = json!({ "backgroundTaskId": id, "backgroundOutputPath": tasks.join(format!("{id}.output")) });
        std::fs::write(file, format!("{}\n{}\n",
            json!({ "type": "assistant", "timestamp": "2026-12-19T09:59:00Z", "message": { "content": [call] } }),
            json!({ "type": "user", "timestamp": "2026-12-19T09:59:01Z", "message": { "content": [{ "type": "tool_result", "tool_use_id": "u" }] }, "toolUseResult": result })))
        .unwrap();
    };
    start_job(&main, "b1");
    start_job(&subs.join("agent-a1.jsonl"), "b2");
    std::fs::write(tasks.join("b2.output"), "[2/9] map\n").unwrap();
    let s = start(opts(root.path())).await;
    s.h.publish(vec![tool("s1", "main", T0), tool("s1", "a1", T0)]);
    let mut c = Sse::connect(s.addr).await;
    c.frame().await;
    let file = main.clone();
    s.h.with(move |l| {
        l.transcripts.insert("s1".into(), file);
        l.sync()
    })
    .await;
    let evs = loop {
        let evs = parse_frame(&c.frame().await).1;
        if evs[0]["type"] == "background" {
            break evs;
        }
    };
    let got: Vec<_> =
        evs.as_array().unwrap().iter().map(|e| [&e["aid"], &e["label"], &e["runState"], &e["bg"]["n"]]).collect();
    assert_eq!(json!(got), json!([["main", "Build b1", "running", null], ["a1", "Build b2", "running", 2]]));
    s.h.close().await;
}

// ------------------------------------------------------------------ learnRoot (test/sysmon.test.mjs)

#[cfg(target_os = "linux")]
#[tokio::test]
async fn hook_ppid_maps_the_session_to_its_claude_code_process() {
    let tmp = TempDir::new("lab");
    let proc = tmp.path().join("proc");
    let procs: Vec<(i64, i64, &str, &str, u64, u64)> = vec![
        (100, 1, "claude", "", 0, 10),
        (150, 100, "sh", "", 0, 9000), // hook of session S runs under sh
        (700, 1, "claude", "", 0, 10),
        (750, 700, "node", "", 0, 9000), // hook of session T
        (200, 100, "bash", "bash\0-c\0npm test", 0, 10000),
        (800, 700, "bash", "bash\0-c\0npm test", 0, 10000),
    ];
    fake_proc(&proc, STAT_A, &procs);
    let mut o = opts(tmp.path());
    o.sysmon = true;
    o.proc_root = proc.clone();
    o.sys_root = tmp.path().join("sys");
    let s = start(o).await;
    let post = |sid: &'static str, ppid: i64, evs: Vec<Value>| {
        let evs: Vec<Value> = evs
            .into_iter()
            .map(|mut e| {
                e["sid"] = json!(sid);
                e["aid"] = json!("main");
                e
            })
            .collect();
        let a = s.addr;
        async move { post_json(a, "/hook", &json!({ "ppid": ppid, "events": evs })).await }
    };
    let bash = |ts: f64| json!({ "type": "tool_start", "tool": "Bash", "station": "centrifuge", "summary": "npm test", "ts": ts });
    // shells start at boot (1000 ms) + 100 s. S ran the same command long before: only toolAt is near.
    post(
        "S",
        150,
        vec![
            bash(30_000.0),
            json!({ "type": "tool_end", "tool": "Bash", "station": "centrifuge", "ok": true, "ts": 40_000 }),
            bash(101_000.0),
        ],
    )
    .await;
    post("T", 750, vec![bash(101_000.0)]).await;
    s.flush().await;
    let roots = s.h.with(|l| l.sid_root.clone()).await.unwrap();
    assert_eq!((roots.get("S"), roots.get("T")), (Some(&100), Some(&700)));
    assert_eq!(s.state().await["sessions"]["S"]["agents"]["main"]["since"], json!(30_000));
    let sample = |now: f64| {
        s.h.with(move |l| {
            let agents = agent_lab::sources::lab_agents(&l.state);
            l.sampler.as_mut().unwrap().sample(now, &agents, &l.sid_root)
        })
    };
    sample(1000.0).await;
    fake_proc(&proc, STAT_B, &procs);
    let d = sample(2000.0).await.unwrap().unwrap();
    let link =
        |pid: i64| d["procs"].as_array().unwrap().iter().find(|p| p["pid"] == json!(pid)).unwrap()["link"].clone();
    assert_eq!(link(200), json!({ "sid": "S", "aid": "main" }));
    assert_eq!(link(800), json!({ "sid": "T", "aid": "main" }), "not the other Claude Code session");

    // kept while /proc/<pid> exists; relearnt once it is gone (a resumed session gets a new pid)
    post("S", 750, vec![bash(102_000.0)]).await;
    s.flush().await;
    assert_eq!(s.h.with(|l| l.sid_root.get("S").copied()).await.unwrap(), Some(100));
    std::fs::remove_dir_all(proc.join("100")).unwrap();
    post("S", 750, vec![bash(103_000.0)]).await;
    s.flush().await;
    assert_eq!(s.h.with(|l| l.sid_root.get("S").copied()).await.unwrap(), Some(700));
    // not an integer pid, or <= 1: ignored
    for ppid in [json!(1), json!(0), json!(150.5), json!("150"), Value::Null] {
        let body = json!({ "ppid": ppid, "events": [bash(1.0).as_object().unwrap().clone().into_iter().chain([("sid".to_string(), json!("U")), ("aid".to_string(), json!("main"))]).collect::<serde_json::Map<_, _>>()] });
        assert_eq!(post_json(s.addr, "/hook", &body).await, 204);
    }
    s.flush().await;
    assert_eq!(s.h.with(|l| l.sid_root.contains_key("U")).await, Some(false));
    s.h.close().await;
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn sid_root_is_capped_at_64_oldest_first() {
    let tmp = TempDir::new("lab");
    let proc = tmp.path().join("proc");
    let mut procs: Vec<(i64, i64, &str, &str, u64, u64)> = vec![(100, 1, "claude", "", 0, 10)];
    for i in 0..70 {
        procs.push((1000 + i, 100, "sh", "", 0, 10));
    }
    fake_proc(&proc, STAT_A, &procs);
    let mut o = opts(tmp.path());
    o.sysmon = true;
    o.proc_root = proc;
    let s = start(o).await;
    for i in 0..70 {
        // a later time each: the lab keeps the 12 newest sessions, and learns no root for a pruned one
        let body = json!({ "ppid": 1000 + i, "events": [tool(&format!("s{i:02}"), "main", T0 + i as f64)] });
        post_json(s.addr, "/hook", &body).await;
    }
    s.flush().await;
    let keys: Vec<String> = s.h.with(|l| l.sid_root.keys().cloned().collect()).await.unwrap();
    assert_eq!(keys.len(), 64);
    assert_eq!((keys[0].as_str(), keys[63].as_str()), ("s06", "s69"));
    s.h.close().await;
}

// ------------------------------------------------------------------ sweep (test/names.test.mjs)

#[tokio::test]
async fn stale_researchers_are_closed_after_the_idle_limit() {
    let tmp = TempDir::new("lab");
    let mut o = opts(tmp.path());
    o.agent_idle_ms = 1000.0;
    let s = start(o).await;
    s.h.publish(vec![json!({ "ts": T0 - 5000.0, "sid": "s", "aid": "old", "type": "tool_start", "tool": "Read", "station": "microscope" })]);
    assert_eq!(s.h.with(|l| l.sweep()).await, Some(1));
    assert_eq!(s.state().await["sessions"]["s"]["agents"]["old"]["status"], "done");
    s.h.close().await;
}

#[tokio::test]
async fn sweep_timer_runs_every_10s() {
    let tmp = TempDir::new("lab");
    let mut o = opts(tmp.path());
    o.agent_idle_ms = 1000.0;
    let s = start(o).await;
    s.h.publish(vec![
        json!({ "ts": T0, "sid": "s", "aid": "a1", "type": "tool_start", "tool": "Read", "station": "microscope" }),
    ]);
    s.advance(9_999.0).await;
    assert_eq!(s.state().await["sessions"]["s"]["agents"]["a1"]["status"], "working");
    s.advance(1.0).await;
    assert_eq!(s.state().await["sessions"]["s"]["agents"]["a1"]["status"], "done");
    s.h.close().await;
}

const SID: &str = "0b7c1d2e-1111-4222-8333-444455556666";

#[tokio::test]
async fn hook_script_name_from_meta_file_and_finished_agent_closed_by_sweep() {
    let root = TempDir::new("proj");
    let proj = root.path().join("-home-u-demo");
    let sub = proj.join(SID).join("subagents");
    std::fs::create_dir_all(&sub).unwrap();
    let transcript = proj.join(format!("{SID}.jsonl"));
    std::fs::write(&transcript, "").unwrap();
    let meta = sub.join("agent-c33.meta.json");
    std::fs::write(&meta, json!({ "agentType": "general-purpose", "description": "Check the build", "toolUseId": "toolu_C", "finished": false }).to_string()).unwrap();
    let s = start_at(opts(root.path()), wall_ms(), |_| {}).await;
    if node().is_none() {
        return;
    }
    let payload = json!({ "session_id": SID, "transcript_path": transcript.to_string_lossy(), "cwd": "/home/u/demo", "permission_mode": "default",
        "hook_event_name": "PreToolUse", "agent_id": "c33", "tool_name": "Bash", "tool_use_id": "toolu_xc33", "tool_input": { "command": "python -m pytest -q" } });
    let (code, _) = run_node(&["hooks/agent-lab-hook.mjs"], &payload.to_string(), s.port()).await;
    assert_eq!(code, 0);
    s.flush().await;
    let a = s.state().await["sessions"][SID]["agents"]["c33"].clone();
    assert_eq!((a["label"].as_str(), a["agentType"].as_str()), (Some("Check the build"), Some("general-purpose")));
    assert_eq!(s.h.with(|l| l.sweep()).await, Some(0), "still running");
    std::fs::write(&meta, json!({ "description": "Check the build", "finished": true }).to_string()).unwrap();
    assert_eq!(s.h.with(|l| l.sweep()).await, Some(1));
    assert_eq!(s.state().await["sessions"][SID]["agents"]["c33"]["status"], "done");
    s.h.close().await;
}

// ------------------------------------------------------------------ handoff / restore (test/live.test.mjs)

fn handoff_roundtrip(h: &Handoff) -> Handoff {
    // crosses IPC as JSON
    serde_json::from_str(&agent_lab::js::stringify(h)).unwrap()
}

#[tokio::test]
async fn handoff_restore_keeps_workflow_sub_agents_and_phases() {
    let root = repo_root();
    let a = start(opts(&root)).await;
    let t = T0;
    a.h.publish(vec![
        json!({ "ts": t, "sid": "s1", "aid": "main", "type": "session" }),
        json!({ "ts": t, "sid": "s1", "aid": "ag1", "type": "agent_start", "label": "impl:A2", "agentType": "general-purpose", "phase": "Build", "batch": "wf1" }),
        json!({ "ts": t, "sid": "s1", "aid": "ag2", "type": "agent_start", "label": "review:A2", "agentType": "general-purpose", "phase": "Review", "batch": "wf1" }),
    ]);
    let x = root.join("x.jsonl");
    let x2 = x.clone();
    a.h.with(move |l| l.transcripts.insert("s1".into(), x2)).await;
    let h = handoff_roundtrip(&a.h.handoff().await.unwrap());
    assert!(h.tail.is_none());
    let b = start(opts(&root)).await;
    assert_ne!(a.boot, b.boot);
    assert!(b.h.restore(h.clone()).await);
    let st = b.state().await;
    let ags = st["sessions"]["s1"]["agents"].as_object().unwrap();
    let mut keys: Vec<&String> = ags.keys().collect();
    keys.sort();
    assert_eq!(keys, ["ag1", "ag2", "main"]);
    assert_eq!(ags["ag1"]["phase"], "Build");
    assert_eq!(ags["ag2"]["label"], "review:A2");
    assert_eq!(ags["ag2"]["phase"], "Review");
    assert_eq!(ags["ag2"]["batch"], "wf1");
    assert_eq!(b.h.with(|l| l.transcripts.get("s1").cloned()).await.unwrap(), Some(x));
    let bad = Handoff { state: json!({ "sessions": {} }), ..Default::default() };
    assert!(!b.h.restore(bad).await, "malformed handoff");
    let c = start(opts(&root.join("lib"))).await;
    c.h.restore(h).await;
    assert_eq!(
        c.h.with(|l| l.transcripts.len()).await,
        Some(0),
        "transcript paths outside the projects root are dropped"
    );
    let st = get(b.addr, "/api/state").await.json();
    assert_eq!(st["boot"], json!(b.boot));
    assert_eq!((st["dev"].clone(), st["assets"].clone()), (json!(false), Value::Null));
    assert!(st["state"]["sessions"]["s1"].is_object());
    for l in [a, b, c] {
        l.h.close().await;
    }
}

#[tokio::test]
async fn restore_prunes_to_12_sessions() {
    let tmp = TempDir::new("lab");
    let a = start(opts(tmp.path())).await;
    // 12 live, then 13 in the handoff state (built from two labs' worth of events)
    a.h.publish((0..12).map(|i| tool(&format!("s{i}"), "main", T0 + i as f64)).collect());
    let mut h = handoff_roundtrip(&a.h.handoff().await.unwrap());
    let extra = a.state().await["sessions"]["s0"].clone();
    let mut e = extra.clone();
    e["id"] = json!("old");
    e["lastAt"] = json!(1);
    h.state["sessions"]["old"] = e;
    let b = start(opts(tmp.path())).await;
    assert!(b.h.restore(h).await);
    let st = b.state().await;
    assert_eq!(st["sessions"].as_object().unwrap().len(), 12);
    assert!(st["sessions"]["old"].is_null());
    a.h.close().await;
    b.h.close().await;
}

#[tokio::test]
async fn no_restore_without_tail_positions_in_tail_mode_none_in_demo_mode() {
    let root = repo_root();
    let hooks_only = start(opts(&root)).await;
    hooks_only.h.publish(vec![json!({ "ts": T0, "sid": "s1", "aid": "main", "type": "session" })]);
    let h = handoff_roundtrip(&hooks_only.h.handoff().await.unwrap());
    assert!(h.tail.is_none());
    let mut o = opts(&root);
    o.tail = true;
    o.dev = true;
    let tail = start(o.clone()).await;
    assert!(!tail.h.restore(h.clone()).await, "the tailer rebuilds from the backlog instead");
    let mut bad = h.clone();
    bad.tail = Some(agent_lab::event::TailHandoff { project: "../etc".into(), pos: Default::default() });
    assert!(!tail.h.restore(bad).await, "project must be a plain folder name");
    let mut other = h.clone();
    other.tail = Some(agent_lab::event::TailHandoff { project: "b".into(), pos: Default::default() });
    let mut o2 = o.clone();
    o2.project = Some("a".into());
    let pinned = start(o2).await;
    assert!(!pinned.h.restore(other).await, "a different project than --tail asks for");
    assert_eq!(tail.state().await["sessions"], json!({}));
    let mut od = opts(&root);
    od.demo = Some("default".into());
    od.dev = true;
    let demo = start(od).await;
    assert!(!demo.h.restore(h).await, "the demo replays its scenario: restoring would run it twice");
    assert_eq!(demo.state().await["sessions"], json!({}));
    for l in [hooks_only, tail, pinned, demo] {
        l.h.close().await;
    }
}

// ------------------------------------------------------------------ startSources

#[tokio::test]
async fn tail_mode_without_a_project_is_an_error() {
    let empty = TempDir::new("empty");
    let mut o = opts(empty.path());
    o.tail = true;
    let s = start(o).await;
    let err = s.h.start_sources().await.unwrap_err();
    assert_eq!(err, format!("no Claude Code project transcripts found under {}", empty.path().display()));
    s.h.close().await;
}

#[tokio::test]
async fn hooks_mode_starts_no_tailer() {
    let empty = TempDir::new("empty");
    let s = start(opts(empty.path())).await;
    assert_eq!(s.h.start_sources().await, Ok(None));
    assert!(s.h.handoff().await.unwrap().tail.is_none());
    s.h.close().await;
}

#[tokio::test]
async fn demo_mode_plays_its_scenario_on_the_lab_clock() {
    let empty = TempDir::new("empty");
    let mut o = opts(empty.path());
    o.demo = Some("default".into());
    let s = start(o).await;
    let mut c = Sse::connect(s.addr).await;
    c.frame().await;
    assert_eq!(s.h.start_sources().await, Ok(None));
    s.advance(30_000.0).await;
    let (name, evs) = parse_frame(&c.frame().await);
    assert_eq!(name, "ev");
    assert!(evs[0]["sid"].as_str().unwrap().starts_with(agent_lab::demo::SID));
    s.h.close().await;
}

// --- dev restart in tail mode (test/live.test.mjs)

fn l(v: Value) -> String {
    v.to_string()
}

fn tool_line(id: u32, name: &str, input: Value) -> String {
    let usage = json!({ "input_tokens": 10, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 90, "output_tokens": 42 });
    l(
        json!({ "type": "assistant", "message": { "id": format!("m{id}"), "role": "assistant", "usage": usage, "content": [{ "type": "tool_use", "id": format!("t{id}"), "name": name, "input": input }] } }),
    )
}

/// metrics(lab) of the Node test.
async fn metrics(s: &Srv) -> Value {
    let st = s.state().await;
    let mut sessions = serde_json::Map::new();
    for (id, ses) in st["sessions"].as_object().unwrap() {
        let mut agents = serde_json::Map::new();
        for (aid, a) in ses["agents"].as_object().unwrap() {
            agents.insert(
                aid.clone(),
                json!({ "tools": a["toolTotal"], "out": a["tokens"]["out"], "phase": a["phase"].as_str().unwrap_or(""), "label": a["label"].as_str().unwrap_or(""), "status": a["status"] }),
            );
        }
        sessions
            .insert(id.clone(), json!({ "add": ses["status"]["add"], "del": ses["status"]["del"], "agents": agents }));
    }
    json!({ "feed": st["feed"].as_array().unwrap().len(), "seq": st["seq"], "sessions": sessions })
}

async fn tail_lab(root: &Path) -> Srv {
    let mut o = opts(root);
    o.tail = true;
    o.dev = true;
    start_at(o, wall_ms(), |l| l.tailer_opts.poll_ms = 30.0).await
}

fn append(p: &PathBuf, s: &str) {
    use std::io::Write;
    std::fs::OpenOptions::new().append(true).open(p).unwrap().write_all(s.as_bytes()).unwrap();
}

#[tokio::test]
async fn dev_restart_in_tail_mode_is_not_double_counted_and_carries_on() {
    let root = TempDir::new("dev");
    let proj = root.path().join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    let main = proj.join("sess1.jsonl");
    let mut lines =
        vec![l(json!({ "type": "user", "cwd": "/home/u/demo-app", "message": { "role": "user", "content": "go" } }))];
    for i in 0..40 {
        lines.push(if i % 2 == 1 {
            tool_line(i, "Bash", json!({ "command": "npm test" }))
        } else {
            tool_line(i, "Edit", json!({ "file_path": "a.ts", "old_string": "a\nb", "new_string": "a\nb\nc" }))
        });
    }
    // the last line is still being written when the server restarts (no newline yet)
    let partial = tool_line(99, "Grep", json!({ "pattern": "x" }));
    std::fs::write(&main, lines.join("\n") + "\n" + &partial[..30]).unwrap();
    let wf = proj.join("sess1").join("subagents").join("workflows").join("wf_run1");
    std::fs::create_dir_all(&wf).unwrap();
    std::fs::write(wf.join("agent-w1.meta.json"), l(json!({ "agentType": "workflow-subagent", "description": "impl:A2", "workflowPhase": "Build", "inWorkflowRun": true }))).unwrap();
    std::fs::write(wf.join("agent-w1.jsonl"), tool_line(200, "Edit", json!({ "file_path": "b.ts" })) + "\n").unwrap();
    std::fs::write(
        wf.join("journal.jsonl"),
        l(json!({ "type": "started", "agentId": "w1", "label": "impl:A2", "phase": "Build" })) + "\n",
    )
    .unwrap();

    let a = tail_lab(root.path()).await;
    assert_eq!(a.h.start_sources().await, Ok(Some("proj".into())));
    let before = metrics(&a).await;
    assert_eq!(before["sessions"]["sess1"]["agents"]["main"]["tools"], json!(40), "backlog read once");
    assert_eq!(before["sessions"]["sess1"]["agents"]["w1"]["phase"], "Build");
    let h = handoff_roundtrip(&a.h.handoff().await.unwrap());
    a.h.close().await;
    assert_eq!(h.tail.as_ref().unwrap().project, "proj");

    let b = tail_lab(root.path()).await;
    assert!(b.h.restore(h).await);
    b.h.start_sources().await.unwrap();
    assert_eq!(metrics(&b).await, before, "restart: same tools, +/- lines, tokens, feed");
    b.advance(200.0).await;
    assert_eq!(metrics(&b).await, before, "and no backlog arrives later either");

    // lines written after the handoff are read exactly once
    append(&main, &(partial[30..].to_string() + "\n" + &tool_line(100, "Bash", json!({ "command": "ls" })) + "\n"));
    append(&wf.join("agent-w1.jsonl"), &(tool_line(201, "Read", json!({ "file_path": "c.ts" })) + "\n"));
    std::fs::write(wf.join("agent-w2.meta.json"), l(json!({ "agentType": "workflow-subagent", "description": "review:A2", "workflowPhase": "Review", "inWorkflowRun": true }))).unwrap();
    std::fs::write(wf.join("agent-w2.jsonl"), tool_line(300, "Grep", json!({ "pattern": "y" })) + "\n").unwrap();
    for _ in 0..20 {
        b.advance(30.0).await;
    }
    let after = metrics(&b).await;
    let ag = &after["sessions"]["sess1"]["agents"];
    assert_eq!(ag["main"]["tools"], json!(42));
    assert_eq!(ag["w1"]["tools"], json!(2));
    assert_eq!(ag["w2"]["tools"], json!(1));
    assert_eq!((ag["w2"]["label"].as_str(), ag["w2"]["phase"].as_str()), (Some("review:A2"), Some("Review")));
    assert_eq!(
        b.state().await["sessions"]["sess1"]["agents"]["main"]["tools"]["Grep"],
        json!(1),
        "the half-written line is not lost and not doubled"
    );

    // a second restart carries on just the same
    let h2 = handoff_roundtrip(&b.h.handoff().await.unwrap());
    b.h.close().await;
    let c = tail_lab(root.path()).await;
    assert!(c.h.restore(h2).await);
    c.h.start_sources().await.unwrap();
    c.advance(200.0).await;
    assert_eq!(metrics(&c).await, after);
    c.h.close().await;
}
