//! Server-level parts of test/repos.test.mjs and test/xsession.test.mjs: hook paths → `repo`
//! events, the cwd-only rule, the hook script's `paths`, parser / scanner markers resolved in
//! publish(), hook-mode SendMessage to another session, country names in sync() / hookUsage.

#[path = "server_util.rs"]
mod util;

use agent_lab::xsession::country_key;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::path::{Path, PathBuf};
use util::*;

const SHA: &str = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const SA: &str = "aaaaaaaa-1111-4111-8111-000000000001";
const SB: &str = "bbbbbbbb-2222-4222-8222-000000000002";
const SUB: &str = "a1b2c3d4e5f6a7b8c";

fn key(p: &Path) -> String {
    let d = Sha1::digest(p.to_string_lossy().as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect::<String>()[..12].to_string()
}

/// `new Date(ms).toISOString()`.
fn iso(ms: f64) -> String {
    let ms = ms as i64;
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // civil_from_days (H. Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let (h, mi, sec, milli) = (rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{sec:02}.{milli:03}Z")
}

fn w(root: &Path, p: &str, txt: &str) {
    let f = root.join(p);
    std::fs::create_dir_all(f.parent().unwrap()).unwrap();
    std::fs::write(f, txt).unwrap();
}

/// main (plain .git dir) with a submodule, a linked worktree and a detached checkout.
fn fixture(tmp: &TempDir) -> PathBuf {
    let root = std::fs::canonicalize(tmp.path()).unwrap();
    w(&root, "main/.git/HEAD", "ref: refs/heads/feat/world\n");
    w(&root, "main/src/deep/a.js", "x");
    w(&root, "main/.git/modules/x/HEAD", "ref: refs/heads/version-7\n");
    w(&root, "main/x/.git", "gitdir: ../.git/modules/x\n");
    w(&root, "main/x/lib/b.js", "x");
    w(&root, "main/.git/worktrees/wt1/HEAD", "ref: refs/heads/fix/bug\n");
    w(&root, "wt1/.git", &format!("gitdir: {}\n", root.join("main/.git/worktrees/wt1").display()));
    w(&root, "wt1/c.js", "x");
    w(&root, "det/.git/HEAD", &format!("{SHA}\n"));
    w(&root, "plain/file.txt", "x");
    root
}

fn p(root: &Path, rel: &str) -> String {
    root.join(rel).to_string_lossy().into_owned()
}

async fn publish(s: &Srv, evs: Vec<Value>) {
    s.h.with(move |l| l.publish(evs)).await;
}

/// Every SSE frame available within a short real-time wait, concatenated.
async fn drain(sse: &mut Sse) -> String {
    let mut out = String::new();
    while let Some(f) = sse.frame_within(150).await {
        out.push_str(&f);
    }
    out
}

#[tokio::test]
async fn hook_paths_become_repo_events_throttled_per_agent_no_path_broadcast() {
    let tmp = TempDir::new("repos");
    let root = fixture(&tmp);
    let s = start(opts(&root)).await;
    let mut sse = Sse::connect(s.addr).await;
    let mut buf = drain(&mut sse).await;
    let main = root.join("main");
    let post = |body: Value| async move { post_json(s.addr, "/hook", &body).await };
    // an injected _paths inside an event is dropped: only the body's paths count
    assert_eq!(
        post(json!({ "events": [{ "ts": 1, "sid": "S1", "aid": "main", "type": "prompt", "_paths": ["/evil/injected"] }], "paths": [main] })).await,
        204
    );
    let st = s.state().await;
    let ses = &st["sessions"]["S1"];
    assert_eq!(ses["homeRepo"], json!(key(&main)));
    assert_eq!(ses["agents"]["main"]["repo"], json!(key(&main)));
    assert_eq!(
        ses["repos"][key(&main)],
        json!({ "name": "main", "branch": "feat/world", "kind": "repo", "at": 1, "first": 1 })
    );
    // the head edits a file in the submodule: agent repo changes, home stays
    s.advance(600.0).await;
    post(json!({ "events": [{ "ts": 2, "sid": "S1", "aid": "main", "type": "tool_start", "tool": "Edit" }], "paths": [p(&root, "main/x/lib/b.js"), main] })).await;
    let st = s.state().await;
    assert_eq!(st["sessions"]["S1"]["homeRepo"], json!(key(&main)));
    assert_eq!(st["sessions"]["S1"]["agents"]["main"]["repo"], json!(key(&root.join("main/x"))));
    // within 500 ms: not resolved again
    s.advance(100.0).await;
    post(json!({ "events": [{ "ts": 3, "sid": "S1", "aid": "main", "type": "tool_start", "tool": "Read" }], "paths": [p(&root, "wt1/c.js"), main] })).await;
    assert_eq!(s.state().await["sessions"]["S1"]["agents"]["main"]["repo"], json!(key(&root.join("main/x"))));
    // a sub-agent in the worktree (its own throttle)
    post(json!({ "events": [{ "ts": 4, "sid": "S1", "aid": "a1", "type": "tool_start", "tool": "Read" }], "paths": [p(&root, "wt1/c.js"), main] })).await;
    let st = s.state().await;
    assert_eq!(st["sessions"]["S1"]["agents"]["a1"]["repo"], json!(key(&root.join("wt1"))));
    assert_eq!(st["sessions"]["S1"]["repos"].as_object().unwrap().len(), 3);
    assert_eq!(st["sessions"]["S1"]["repos"][key(&root.join("main/x"))]["kind"], json!("submodule"));
    assert_eq!(st["sessions"]["S1"]["repos"][key(&root.join("wt1"))]["kind"], json!("worktree"));
    // same repo again later: no new repo event
    s.advance(600.0).await;
    buf.push_str(&drain(&mut sse).await);
    let before = buf.matches(r#""type":"repo""#).count();
    post(json!({ "events": [{ "ts": 5, "sid": "S1", "aid": "a1", "type": "tool_start", "tool": "Read" }], "paths": [p(&root, "wt1/c.js")] })).await;
    buf.push_str(&drain(&mut sse).await);
    assert_eq!(buf.matches(r#""type":"repo""#).count(), before);
    assert!(before >= 4, "{before}");
    let rs = root.to_string_lossy().into_owned();
    assert!(!buf.contains(&rs), "no absolute path on the stream");
    assert!(!buf.contains("/evil"));
    assert!(!s.state().await.to_string().contains(&rs), "no absolute path in the state");
    s.h.close().await;
}

#[tokio::test]
async fn a_call_with_no_path_of_its_own_does_not_walk_the_agent_out_of_its_repo() {
    let tmp = TempDir::new("repos");
    let root = fixture(&tmp);
    let s = start(opts(&root)).await;
    let main = p(&root, "main");
    let sub = key(&root.join("main/x"));
    let ev = |ts: i64, aid: &str, tool: &str, paths: Vec<String>| json!({ "ts": ts, "sid": "S1", "aid": aid, "type": "tool_start", "tool": tool, "toolUseId": format!("tu{ts}"), "_paths": paths });
    let repo_of = |st: &Value, aid: &str| st["sessions"]["S1"]["agents"][aid]["repo"].clone();
    publish(&s, vec![ev(1, "main", "Read", vec![main.clone()])]).await;
    // first call of a sub-agent with no path: the cwd places it
    s.advance(600.0).await;
    publish(&s, vec![ev(2, "a1", "TodoWrite", vec![main.clone()])]).await;
    assert_eq!(repo_of(&s.state().await, "a1"), json!(key(&root.join("main"))));
    s.advance(600.0).await;
    publish(&s, vec![ev(3, "a1", "Edit", vec![p(&root, "main/x/lib/b.js"), main.clone()])]).await;
    assert_eq!(repo_of(&s.state().await, "a1"), json!(sub));
    // relative Bash / TodoWrite / SendMessage: only the cwd — the agent stays in the submodule
    for (i, tool) in [(4, "Bash"), (5, "TodoWrite"), (6, "SendMessage")] {
        s.advance(600.0).await;
        publish(&s, vec![ev(i, "a1", tool, vec![main.clone()])]).await;
        assert_eq!(repo_of(&s.state().await, "a1"), json!(sub), "{tool}");
    }
    // the head too; its home stays the cwd
    s.advance(600.0).await;
    publish(&s, vec![ev(7, "main", "Edit", vec![p(&root, "main/x/lib/b.js"), main.clone()])]).await;
    s.advance(600.0).await;
    publish(&s, vec![ev(8, "main", "Bash", vec![main.clone()])]).await;
    let st = s.state().await;
    assert_eq!(repo_of(&st, "main"), json!(sub));
    assert_eq!(st["sessions"]["S1"]["homeRepo"], json!(key(&root.join("main"))));
    // an explicit path in the home repo brings it back
    s.advance(600.0).await;
    publish(&s, vec![ev(9, "a1", "Read", vec![p(&root, "main/src/deep/a.js"), main.clone()])]).await;
    assert_eq!(repo_of(&s.state().await, "a1"), json!(key(&root.join("main"))));
    // the detached checkout: branch = short sha; relative / overlong / non-string paths are ignored
    s.advance(600.0).await;
    let long = format!("/{}", "x".repeat(5000));
    publish(&s, vec![ev(10, "a2", "Read", vec![p(&root, "det/f"), "rel/path".into(), long])]).await;
    let st = s.state().await;
    assert_eq!(st["sessions"]["S1"]["repos"][key(&root.join("det"))]["branch"], json!(&SHA[..7]));
    s.h.close().await;
}

#[tokio::test]
async fn repos_false_means_no_repo_events() {
    let tmp = TempDir::new("repos");
    let root = fixture(&tmp);
    let mut o = opts(&root);
    o.repos = false;
    let s = start(o).await;
    post_json(
        s.addr,
        "/hook",
        &json!({ "events": [{ "ts": 1, "sid": "S1", "aid": "main", "type": "prompt" }], "paths": [p(&root, "main")] }),
    )
    .await;
    let st = s.state().await;
    assert_eq!(st["sessions"]["S1"]["homeRepo"], json!(""));
    assert_eq!(st["sessions"]["S1"]["repos"], json!({}));
    s.h.close().await;
}

#[tokio::test]
async fn hook_script_sends_paths_beside_the_events() {
    let Some(_) = node() else { return };
    let tmp = TempDir::new("repos");
    let root = fixture(&tmp);
    let s = start(opts(&root)).await;
    let input = json!({ "hook_event_name": "PreToolUse", "session_id": "S", "cwd": p(&root, "main"), "tool_name": "Bash", "tool_input": { "command": format!("cd {} && ls", p(&root, "wt1")) }, "tool_use_id": "t" });
    let (code, _) = run_node(&["hooks/agent-lab-hook.mjs"], &input.to_string(), s.port()).await;
    assert_eq!(code, 0);
    assert!(
        eventually(3000, || async {
            s.state().await["sessions"]["S"]["agents"]["main"]["repo"] == json!(key(&root.join("wt1")))
        })
        .await
    );
    let st = s.state().await;
    assert_eq!(st["sessions"]["S"]["homeRepo"], json!(key(&root.join("main"))));
    assert!(!st.to_string().contains(&*root.to_string_lossy()));
    s.h.close().await;
}

#[tokio::test]
async fn hook_events_cannot_inject_markers_and_non_objects_are_dropped() {
    let tmp = TempDir::new("xs");
    let mut o = opts(tmp.path());
    o.repos = false;
    let s = start(o).await;
    publish(
        &s,
        vec![
            json!({ "ts": T0, "sid": SA, "aid": "main", "type": "session" }),
            json!({ "ts": T0, "sid": SB, "aid": "main", "type": "session" }),
        ],
    )
    .await;
    let body = json!({ "events": [
        null, 5, "x",
        { "ts": T0, "sid": SA, "aid": "main", "type": "xmsg", "_xto": SB, "k": "evil1" },
        { "ts": T0, "sid": SA, "aid": "main", "type": "xmsg", "_xin": { "refs": [SB], "handback": true }, "k": "evil2" },
        // _xto on a tool_start (a sub-agent's SendMessage target) is kept
        { "ts": T0, "sid": SA, "aid": "sub-1", "type": "tool_start", "tool": "SendMessage", "toolUseId": "toolu_ok", "talkTo": "main", "talkKind": "report", "_xto": SB }
    ] });
    assert_eq!(post_json(s.addr, "/hook", &body).await, 204);
    let st = s.state().await;
    let links: Vec<(String, String, String)> = st["links"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            (
                l["k"].as_str().unwrap().into(),
                l["from"]["sid"].as_str().unwrap().into(),
                l["to"]["sid"].as_str().unwrap().into(),
            )
        })
        .collect();
    assert_eq!(links, [("toolu_ok".to_string(), SA.to_string(), SB.to_string())]);
    s.h.close().await;
}

#[tokio::test]
async fn parser_markers_resolved_by_publish_same_session_peer_is_a_talk_report() {
    let tmp = TempDir::new("xs");
    let mut o = opts(tmp.path());
    o.repos = false;
    let s = start(o).await;
    let lines = [
        json!({ "type": "assistant", "timestamp": iso(T0), "message": { "id": "m1", "content": [{ "type": "tool_use", "id": "toolu_x", "name": "SendMessage", "input": { "to": SB, "message": "SECRET" } }] } }),
        json!({ "type": "user", "uuid": "u-5", "timestamp": iso(T0 + 1.0), "origin": { "kind": "peer", "from": SUB, "handback": true, "body": "SECRET" }, "message": { "role": "user", "content": "SECRET" } }),
    ]
    .iter()
    .map(|j| j.to_string())
    .collect::<Vec<_>>()
    .join("\n");
    let evs = agent_lab::transcript::parse_jsonl(&lines, SA, "main", s.clock.clone());
    assert_eq!(evs.iter().filter(|e| e["type"] == "xmsg").count(), 2);
    publish(
        &s,
        vec![
            json!({ "ts": T0, "sid": SA, "aid": "main", "type": "session" }),
            json!({ "ts": T0, "sid": SB, "aid": "main", "type": "session" }),
            json!({ "ts": T0, "sid": SA, "aid": SUB, "type": "agent_start" }),
        ],
    )
    .await;
    publish(&s, evs.clone()).await;
    assert_eq!(s.state().await["sessions"][SA]["talk"]["kind"], json!("report"));
    publish(&s, evs).await; // replay: deduped
    let st = s.state().await;
    let links = st["links"].as_array().unwrap();
    assert!(links.iter().any(|l| l["k"] == "toolu_x" && l["kind"] == "xsession" && l["to"]["sid"] == SB));
    assert_eq!(links.iter().filter(|l| l["k"] == "toolu_x").count(), 1);
    assert_eq!(links.iter().filter(|l| l["k"] == "in:u-5").count(), 1);
    assert!(!st.to_string().contains("SECRET"));
    s.h.close().await;
}

#[tokio::test]
async fn hook_mode_send_message_naming_another_session_becomes_an_xmsg() {
    let tmp = TempDir::new("xs");
    let mut o = opts(tmp.path());
    o.repos = false;
    let s = start(o).await;
    publish(
        &s,
        vec![
            json!({ "ts": T0, "sid": SA, "aid": "main", "type": "session" }),
            json!({ "ts": T0, "sid": SB, "aid": "main", "type": "session" }),
        ],
    )
    .await;
    publish(&s, vec![json!({ "ts": T0 + 5.0, "sid": SA, "aid": "main", "type": "tool_start", "tool": "SendMessage", "station": "talk", "toolUseId": "toolu_h", "talkTo": &SB[..10], "talkKind": "task" })]).await;
    let st = s.state().await;
    let l: Vec<Value> = st["links"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| json!([l["k"], l["from"]["sid"], l["to"]["sid"], l["kind"]]))
        .collect();
    assert_eq!(l, [json!(["toolu_h", SA, SB, "xsession"])]);
    // a sub-agent's message to another session (talkTo is 'main' for it: _xto from the hook)
    publish(&s, vec![json!({ "ts": T0 + 6.0, "sid": SB, "aid": "subagent-zz", "type": "tool_start", "tool": "SendMessage", "toolUseId": "toolu_s", "talkTo": "main", "talkKind": "report", "_xto": SA })]).await;
    let st = s.state().await;
    assert!(st["links"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["k"] == "toolu_s" && l["from"]["aid"] == "subagent-zz" && l["to"]["sid"] == SA));
    s.h.close().await;
}

#[tokio::test]
async fn sync_sets_countries_and_the_scanner_finds_appended_messages() {
    let tmp = TempDir::new("xs");
    let dir = tmp.path().join("-home-me-works-aurora-app");
    std::fs::create_dir_all(&dir).unwrap();
    let (fa, fb) = (dir.join(format!("{SA}.jsonl")), dir.join(format!("{SB}.jsonl")));
    std::fs::write(&fa, json!({ "type": "agent-name", "agentName": "Aurora", "sessionId": SA }).to_string() + "\n")
        .unwrap();
    std::fs::write(&fb, json!({ "type": "agent-name", "agentName": "Brimstone", "sessionId": SB }).to_string() + "\n")
        .unwrap();
    let mut o = opts(tmp.path());
    o.repos = false;
    o.sync_ms = 1e9;
    let s = start(o).await;
    publish(
        &s,
        vec![
            json!({ "ts": T0, "sid": SA, "aid": "main", "type": "session", "cwd": "aurora-app" }),
            json!({ "ts": T0, "sid": SB, "aid": "main", "type": "session" }),
        ],
    )
    .await;
    let (a, b) = (fa.clone(), fb.clone());
    s.h.with(move |l| {
        l.transcripts.insert(SA.into(), a);
        l.transcripts.insert(SB.into(), b);
        l.sync();
    })
    .await;
    let st = s.state().await;
    assert_eq!(
        st["sessions"][SA]["country"],
        json!({ "name": "Aurora", "key": country_key("-home-me-works-aurora-app") })
    );
    assert_eq!(st["sessions"][SB]["country"]["name"], json!("Brimstone"));
    let now = iso(T0 + 1000.0);
    let append = |f: &Path, v: Value| {
        use std::io::Write;
        let mut h = std::fs::OpenOptions::new().append(true).open(f).unwrap();
        writeln!(h, "{v}").unwrap();
    };
    append(
        &fa,
        json!({ "type": "assistant", "timestamp": now, "message": { "content": [{ "type": "tool_use", "id": "toolu_scan", "name": "SendMessage", "input": { "to": "Brimstone", "message": "SECRET" } }] } }),
    );
    append(
        &fb,
        json!({ "type": "user", "uuid": "u-77", "timestamp": now, "origin": { "kind": "peer", "from": "Aurora", "handback": true, "body": "SECRET" }, "message": { "content": "SECRET" } }),
    );
    s.h.with(|l| l.sync()).await;
    let st = s.state().await;
    // the receiver's inbound record of the same message is merged into the sender's one
    let l: Vec<Value> = st["links"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| json!([l["k"], l["from"]["sid"], l["to"]["sid"], l["kind"]]))
        .collect();
    assert_eq!(l, [json!(["toolu_scan", SA, SB, "xsession"])]);
    assert!(!st.to_string().contains("SECRET"));
    assert!(!st.to_string().contains("/home/me"), "no paths in the state");
    assert!(s.h.with(|l| l.scanner.stats().parsed).await.unwrap() >= 2);
    s.h.close().await;
}

#[tokio::test]
async fn hook_usage_publishes_the_country_when_the_transcript_is_first_learnt() {
    let tmp = TempDir::new("xs");
    let dir = tmp.path().join("-home-me-proj-x");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join(format!("{SA}.jsonl"));
    std::fs::write(
        &f,
        json!({ "type": "custom-title", "customTitle": "Nice title", "sessionId": SA }).to_string() + "\n",
    )
    .unwrap();
    let mut o = opts(tmp.path());
    o.repos = false;
    let s = start(o).await;
    let body = json!({ "events": [{ "ts": T0, "sid": SA, "aid": "main", "type": "prompt" }], "transcriptPath": f });
    assert_eq!(post_json(s.addr, "/hook", &body).await, 204);
    let st = s.state().await;
    assert_eq!(st["sessions"][SA]["country"], json!({ "name": "Nice title", "key": country_key("-home-me-proj-x") }));
    s.h.close().await;
}
