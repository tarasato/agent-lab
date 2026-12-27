//! GET /stream (design §1): frame order, no gap between snapshot and live frames, heartbeat,
//! `sys` only while a browser is connected, dev `retry` / `assets`, disconnect + close.
//! Ports the stream parts of test/sysmon.test.mjs and test/live.test.mjs.

#[path = "server_util.rs"]
mod util;

use serde_json::{json, Value};
use util::*;

fn tool(sid: &str, aid: &str, ts: f64) -> Value {
    json!({ "ts": ts, "sid": sid, "aid": aid, "type": "tool_start", "tool": "Read", "station": "microscope", "summary": "a.ts" })
}

#[tokio::test]
async fn headers_and_frame_order_retry_snapshot_then_live() {
    let tmp = TempDir::new("sse");
    let mut o = opts(tmp.path());
    o.dev = true;
    let s = start(o).await;
    let mut c = Sse::connect(s.addr).await;
    assert_eq!(c.head.status, 200);
    assert_eq!(c.head.header("content-type"), Some("text/event-stream"));
    assert_eq!(c.head.header("cache-control"), Some("no-cache"));
    assert_eq!(c.head.header("connection"), Some("keep-alive"));
    assert_eq!(c.head.header("x-accel-buffering"), Some("no"));
    assert_eq!(c.frame().await, "retry: 700\n\n");
    let (name, hello) = parse_frame(&c.frame().await);
    assert_eq!(name, "snapshot");
    assert_eq!(hello["dev"], true);
    assert_eq!(hello["assets"], serde_json::to_value(agent_lab::dev::asset_versions(&repo_root())).unwrap());
    // nothing else until something happens (no sys frame: no sampler)
    assert_eq!(c.frame_within(100).await, None);
    // an all-invalid batch sends nothing; a valid one exactly one ev frame with the sanitized events
    s.h.publish(vec![json!({ "type": "nope" }), json!(42)]);
    s.h.publish(vec![tool("s1", "main", T0), json!({ "type": "bogus" }), tool("s1", "main", T0 + 1.0)]);
    let f = c.frame().await;
    assert!(
        f.starts_with(
            "event: ev\ndata: [{\"ts\":1700000000000,\"sid\":\"s1\",\"aid\":\"main\",\"type\":\"tool_start\""
        ),
        "{f}"
    );
    let (name, evs) = parse_frame(&f);
    assert_eq!(name, "ev");
    assert_eq!(evs.as_array().unwrap().len(), 2);
    s.h.close().await;
    assert!(c.wait_end(2000).await, "close() ends the stream");
}

#[tokio::test]
async fn what_a_job_wrote_last_only_for_this_machine_unless_the_option_says_so() {
    use agent_lab::server::http::HttpOpts;
    let tmp = TempDir::new("sse");
    for lan_output in [false, true] {
        let mut o = opts(tmp.path());
        o.lan = true;
        let http_opts = HttpOpts { root: o.root.clone(), lan: true, lan_output, port: 0 };
        let s = serve(o, http_opts, T0, |_| {}).await;
        let addr = format!("127.0.0.1:{}", s.port()).parse().unwrap();
        let job = |last: &str| {
            let bg = json!({ "id": "b1", "said": T0, "last": last });
            json!({ "ts": T0, "sid": "s1", "aid": "main", "type": "background", "runState": "running", "label": "App", "bg": bg })
        };
        s.h.publish(vec![tool("s1", "main", T0), job("ready on :3000")]);
        s.flush().await;
        let (mut here, mut there) = (Sse::connect(addr).await, Sse::connect_as(addr, "192.168.1.5:6767").await);
        s.h.publish(vec![job("GET /login 200"), tool("s1", "main", T0 + 1.0)]);
        for (c, host, sees) in [(&mut here, "localhost", true), (&mut there, "192.168.1.5:6767", lan_output)] {
            let state = request(addr, "GET", "/api/state", Some(host), &[], b"").await.unwrap().json();
            let (hello, evs) = (parse_frame(&c.frame().await).1, parse_frame(&c.frame().await).1);
            let row = |v: &Value| v["state"]["sessions"]["s1"]["background"][0].clone();
            assert_eq!(
                (row(&hello)["label"].as_str(), evs[0]["bg"]["said"].as_f64()),
                (Some("App"), Some(T0)),
                "all the rest"
            );
            assert_eq!(evs.as_array().unwrap().len(), 2);
            let got = [row(&state)["last"].clone(), row(&hello)["last"].clone(), evs[0]["bg"]["last"].clone()];
            let want = ["GET /login 200", "ready on :3000", "GET /login 200"];
            assert_eq!(got, want.map(|w| if sees { json!(w) } else { Value::Null }), "{host} {lan_output}");
            assert!(sees || evs[0]["bg"].get("last").is_none());
        }
        s.h.close().await;
    }
}

#[tokio::test]
async fn no_retry_frame_outside_dev() {
    let tmp = TempDir::new("sse");
    let s = start(opts(tmp.path())).await;
    let mut c = Sse::connect(s.addr).await;
    let (name, hello) = parse_frame(&c.frame().await);
    assert_eq!(name, "snapshot");
    assert_eq!((hello["dev"].clone(), hello["assets"].clone()), (json!(false), Value::Null));
    s.h.close().await;
}

#[tokio::test]
async fn snapshot_and_live_frames_have_no_gap() {
    let tmp = TempDir::new("sse");
    let s = start(opts(tmp.path())).await;
    const N: usize = 100;
    let h = s.h.clone();
    let publisher = tokio::spawn(async move {
        for i in 0..N {
            h.publish(vec![tool("s", &format!("a{i}"), T0 + i as f64)]);
            if i % 7 == 0 {
                tokio::task::yield_now().await;
            }
        }
    });
    tokio::task::yield_now().await;
    let mut c = Sse::connect(s.addr).await;
    publisher.await.unwrap();
    s.flush().await;
    let (_, hello) = parse_frame(&c.frame().await);
    let mut seen: Vec<String> = hello["state"]["sessions"]["s"]["agents"]
        .as_object()
        .map(|o| o.keys().filter(|k| *k != "main").cloned().collect())
        .unwrap_or_default();
    let in_snapshot = seen.len();
    while let Some(f) = c.frame_within(200).await {
        let (name, evs) = parse_frame(&f);
        assert_eq!(name, "ev");
        for e in evs.as_array().unwrap() {
            let aid = e["aid"].as_str().unwrap().to_string();
            assert!(!seen.contains(&aid), "{aid} twice (snapshot + live)");
            seen.push(aid);
        }
    }
    assert_eq!(seen.len(), N, "every event exactly once ({in_snapshot} from the snapshot)");
    s.h.close().await;
}

#[tokio::test]
async fn heartbeat_every_15s_of_lab_time() {
    let tmp = TempDir::new("sse");
    let s = start(opts(tmp.path())).await;
    let mut c = Sse::connect(s.addr).await;
    c.frame().await; // snapshot
    s.advance(14_999.0).await;
    assert_eq!(c.frame_within(100).await, None);
    s.advance(1.0).await;
    assert_eq!(c.frame().await, ": hb\n\n");
    s.advance(15_000.0).await;
    assert_eq!(c.frame().await, ": hb\n\n");
    s.h.close().await;
}

#[tokio::test]
async fn sys_samples_stream_only_while_a_browser_is_connected() {
    let tmp = TempDir::new("sse");
    let proc = tmp.path().join("proc");
    fake_proc(&proc, STAT_A, &[(100, 1, "claude", "", 0, 10)]);
    let mut o = opts(tmp.path());
    o.sysmon = true;
    o.proc_root = proc.clone();
    o.sys_root = tmp.path().join("sys");
    let s = start(o).await;
    assert_eq!(s.h.with(|l| l.sys_active()).await, Some(false), "no browser, no sampling");

    let mut c = Sse::connect(s.addr).await;
    let (name, _) = parse_frame(&c.frame().await);
    assert_eq!(name, "snapshot");
    assert_eq!(s.h.with(|l| l.sys_active()).await, Some(true));
    assert_eq!(c.frame_within(100).await, None, "the first sample is the baseline (null)");
    fake_proc(&proc, STAT_B, &[(100, 1, "claude", "", 0, 10)]);
    s.advance(1000.0).await;
    let f = c.frame().await;
    assert!(f.starts_with("event: sys\ndata: {"), "{f}");
    let (_, d) = parse_frame(&f);
    assert!(d["cpu"]["cores"].is_array());
    assert_eq!(d["cpu"]["total"], json!(66.7));

    // a second browser gets the cached sample right after its snapshot
    let mut c2 = Sse::connect(s.addr).await;
    assert_eq!(parse_frame(&c2.frame().await).0, "snapshot");
    assert_eq!(parse_frame(&c2.frame().await), ("sys".to_string(), d.clone()));

    drop(c);
    drop(c2);
    let stopped = eventually(2000, || async { s.h.with(|l| l.sys_active()).await == Some(false) }).await;
    assert!(stopped, "sampling stops with the last browser");
    assert_eq!(s.h.with(|l| l.clients.len()).await, Some(0));

    // the next first browser: like Node, the cached sample follows the snapshot, then sysWatch
    // resets lastSys and samples at once (the sampler is primed now, so that one is not null)
    s.advance(5000.0).await;
    let mut c3 = Sse::connect(s.addr).await;
    assert_eq!(parse_frame(&c3.frame().await).0, "snapshot");
    assert_eq!(parse_frame(&c3.frame().await), ("sys".to_string(), d.clone()));
    let (name, fresh) = parse_frame(&c3.frame().await);
    assert_eq!(name, "sys");
    assert_eq!(fresh["t"].as_f64(), Some(T0 + 6000.0));
    s.h.close().await;
}

#[tokio::test]
async fn disconnect_unsubscribes_at_once() {
    let tmp = TempDir::new("sse");
    let s = start(opts(tmp.path())).await;
    let mut c = Sse::connect(s.addr).await;
    c.frame().await;
    assert_eq!(s.h.with(|l| l.clients.len()).await, Some(1));
    drop(c);
    let gone = eventually(2000, || async { s.h.with(|l| l.clients.len()).await == Some(0) }).await;
    assert!(gone, "drop guard sent Unsubscribe without waiting for a write");
    s.h.close().await;
}

#[tokio::test]
async fn dev_assets_frame_only_when_versions_move() {
    let root = TempDir::new("root");
    std::fs::create_dir_all(root.path().join("public")).unwrap();
    std::fs::create_dir_all(root.path().join("lib")).unwrap();
    std::fs::write(root.path().join("public/index.html"), "<p>").unwrap();
    std::fs::write(root.path().join("public/style.css"), "a{}").unwrap();
    let tmp = TempDir::new("sse");
    let mut o = opts(tmp.path());
    o.root = root.path().to_path_buf();
    o.dev = true;
    let s = start(o).await;
    let v = agent_lab::dev::asset_versions(root.path());
    let st = get(s.addr, "/api/state").await.json();
    assert_eq!((st["dev"].clone(), st["assets"].clone()), (json!(true), serde_json::to_value(&v).unwrap()));
    let mut c = Sse::connect(s.addr).await;
    assert_eq!(c.frame().await, "retry: 700\n\n");
    c.frame().await;
    assert_eq!(s.h.assets_changed().await, Some(v.clone()), "unchanged files: same versions, nothing sent");
    assert_eq!(c.frame_within(100).await, None);
    std::fs::write(root.path().join("public/style.css"), "b{}").unwrap();
    let next = s.h.assets_changed().await.unwrap();
    assert_ne!(next.css, v.css);
    assert_eq!(next.js, v.js);
    let f = c.frame().await;
    assert_eq!(f, format!("event: assets\ndata: {{\"css\":\"{}\",\"js\":\"{}\"}}\n\n", next.css, next.js));
    // the fire-and-forget command (cli-dev's IPC path) does the same
    std::fs::write(root.path().join("public/index.html"), "<p>2").unwrap();
    s.h.send(agent_lab::server::lab::Cmd::AssetsChanged);
    assert_eq!(parse_frame(&c.frame().await).0, "assets");
    s.h.close().await;
}

#[tokio::test]
async fn no_assets_outside_dev() {
    let tmp = TempDir::new("sse");
    let s = start(opts(tmp.path())).await;
    assert_eq!(s.h.assets_changed().await, None, "no asset events outside dev mode");
    s.h.close().await;
}
