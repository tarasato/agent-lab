//! GET /api/agent/:sid/:aid/thoughts (server part of test/thoughts.test.mjs): loopback socket AND
//! loopback Host (also with --lan) else 403 {local:false}, ≤ 5 requests per second per
//! connection, 404 for bad / unknown ids and path escapes, 400 for bad cursors, no-store,
//! nosniff, no CORS, peer names, tail mode.

#[path = "server_util.rs"]
mod util;

use agent_lab::server::http::{by_address, on_this_machine, query_param, safe_id, thoughts_local, thoughts_path};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use util::*;

const T: f64 = 1_797_674_400_000.0; // 2026-12-19T10:00:00Z
const SB: &str = "bbbbbbbb-2222-4222-8222-000000000002";
const SC: &str = "cccccccc-3333-4333-8333-000000000003";

fn ts(i: u32) -> String {
    format!("2026-12-19T10:00:{i:02}.000Z")
}
fn asst(i: u32, content: Value) -> Value {
    json!({ "type": "assistant", "timestamp": ts(i), "message": { "role": "assistant", "content": content } })
}
fn user(i: u32, content: Value) -> Value {
    json!({ "type": "user", "timestamp": ts(i), "message": { "role": "user", "content": content } })
}
fn write(file: &Path, recs: &[Value]) -> PathBuf {
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let txt: String = recs.iter().map(|r| r.to_string() + "\n").collect();
    std::fs::write(file, txt).unwrap();
    file.to_path_buf()
}

/// root/proj/sid1.jsonl + a sub-agent a1 + agent-evil.jsonl, a symlink to a file outside the root.
struct Setup {
    root: TempDir,
    _outside: TempDir,
    main: PathBuf,
}

fn files() -> Setup {
    let root = TempDir::new("thoughts");
    let outside = TempDir::new("thoughts-out");
    let pd = root.path().join("proj");
    let main = write(
        &pd.join("sid1.jsonl"),
        &[user(1, json!("hello")), asst(2, json!([{ "type": "text", "text": "hi from main" }]))],
    );
    write(
        &pd.join("sid1/subagents/agent-a1.jsonl"),
        &[user(1, json!("sub prompt")), asst(2, json!([{ "type": "text", "text": "sub says" }]))],
    );
    let leak = write(&outside.path().join("leak.jsonl"), &[asst(1, json!([{ "type": "text", "text": "leaked" }]))]);
    #[cfg(unix)]
    #[cfg(unix)]
    std::os::unix::fs::symlink(leak, pd.join("sid1/subagents/agent-evil.jsonl")).unwrap();
    #[cfg(not(unix))]
    let _ = leak; // symlinks need Developer Mode on Windows
    #[cfg(not(unix))]
    let _ = leak;
    Setup { root, _outside: outside, main }
}

async fn setup(lan: bool) -> (Setup, Srv) {
    let f = files();
    let mut o = opts(f.root.path());
    o.lan = lan;
    o.repos = false;
    let s = start(o).await;
    let main = f.main.clone();
    s.h.with(move |l| {
        l.transcripts.insert("sid1".into(), main);
    })
    .await;
    (f, s)
}

async fn get_host(addr: SocketAddr, path: &str, host: &str) -> Resp {
    request(addr, "GET", path, Some(host), &[], b"").await.expect("response")
}

fn assert_json_headers(r: &Resp) {
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(r.header("cache-control"), Some("no-store"));
    assert_eq!(r.header("x-content-type-options"), Some("nosniff"));
    assert!(!r.headers.iter().any(|(k, _)| k.to_ascii_lowercase().starts_with("access-control")), "no CORS");
}

fn kinds(v: &Value) -> Vec<String> {
    v["entries"].as_array().unwrap().iter().map(|e| e["kind"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn thoughts_for_loopback_no_store_no_cors_user_prompts_only_for_the_head() {
    let (_f, s) = setup(false).await;
    let r = get(s.addr, "/api/agent/sid1/main/thoughts?limit=10").await;
    assert_eq!(r.status, 200);
    assert_json_headers(&r);
    let j = r.json();
    assert_eq!(kinds(&j), ["text", "user"]);
    let sub = get(s.addr, "/api/agent/sid1/a1/thoughts").await.json();
    let got: Vec<(String, String)> = sub["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| (e["kind"].as_str().unwrap().into(), e["text"].as_str().unwrap().into()))
        .collect();
    assert_eq!(got, [("text".to_string(), "sub says".to_string())]);
    // empty cursors count as absent
    assert_eq!(get(s.addr, "/api/agent/sid1/main/thoughts?before=&after=&limit=").await.status, 200);
    // other hosts the plain host check lets in
    assert_eq!(get_host(s.addr, "/api/agent/sid1/main/thoughts", "127.0.0.1:1").await.status, 200);
    assert_eq!(get_host(s.addr, "/api/agent/sid1/main/thoughts", "[::1]").await.status, 200);
    // thought text never reaches the state / snapshot
    assert!(!s.state().await.to_string().contains("hi from main"));
    // only GET: anything else is 405 before the route
    let r = request(s.addr, "POST", "/api/agent/sid1/main/thoughts", Some("localhost"), &[], b"").await.unwrap();
    assert_eq!(r.status, 405);
    s.h.close().await;
}

#[tokio::test]
async fn bad_cursors_are_400() {
    let (_f, s) = setup(false).await;
    for q in ["before=abc", "after=-1", "limit=1.5", "before=1234567890123456", "after=%2B1", "limit=+1"] {
        let r = get(s.addr, &format!("/api/agent/sid1/main/thoughts?{q}")).await;
        assert_eq!(r.status, 400, "{q}");
        assert_eq!(r.json(), json!({ "error": "bad cursor" }));
        assert_json_headers(&r);
    }
    for q in ["before=123456789012345", "after=0", "limit=%32", "before=999&before=abc"] {
        assert_eq!(get(s.addr, &format!("/api/agent/sid1/main/thoughts?{q}")).await.status, 200, "{q}");
    }
    // after reads forward from an offset: past the end nothing is left
    let size = std::fs::metadata(&_f.main).unwrap().len();
    let j = get(s.addr, &format!("/api/agent/sid1/main/thoughts?after={size}")).await.json();
    assert_eq!(kinds(&j), Vec::<String>::new());
    s.h.close().await;
}

#[tokio::test]
async fn forbidden_for_a_lan_host_even_from_this_machine() {
    // plain mode: a foreign Host is refused by the host check first
    let (_f, s) = setup(false).await;
    let r = get_host(s.addr, "/api/agent/sid1/main/thoughts", "192.168.1.5:6900").await;
    assert_eq!(r.status, 403);
    assert_eq!(r.text(), "forbidden host");
    s.h.close().await;

    let (_f, lan) = setup(true).await;
    let addr: SocketAddr = format!("127.0.0.1:{}", lan.port()).parse().unwrap();
    // through the LAN host name (DNS rebinding / LAN URL): refused
    for host in ["192.168.1.5:6900", "evil.com", "localhost.evil", "127.0.0.1.nip.io", ""] {
        let r = get_host(addr, "/api/agent/sid1/main/thoughts", host).await;
        assert_eq!(r.status, 403, "{host}");
        assert_eq!(r.json(), json!({ "local": false }));
        assert_json_headers(&r);
    }
    let r = request(addr, "GET", "/api/agent/sid1/main/thoughts", None, &[], b"").await.unwrap();
    assert_eq!((r.status, r.json()), (403, json!({ "local": false })), "no Host header");
    // other routes still answer any host with --lan
    assert_eq!(get_host(addr, "/api/state", "192.168.1.5:6900").await.status, 200);
    let ok = get_host(addr, "/api/agent/sid1/main/thoughts", &format!("localhost:{}", lan.port())).await;
    assert_eq!(ok.status, 200, "localhost still works in --lan mode");
    assert_eq!(get_host(addr, "/api/agent/sid1/main/thoughts", "127.0.0.9").await.status, 200);
    lan.h.close().await;
}

#[test]
fn local_only_needs_a_loopback_socket_and_a_loopback_host() {
    let ip = |s: &str| s.parse().unwrap();
    for peer in ["127.0.0.1", "127.3.4.5", "::1", "::ffff:127.0.0.1", "::ffff:127.9.9.9"] {
        assert!(thoughts_local(ip(peer), Some("localhost")), "{peer}");
    }
    for peer in ["192.168.7.20", "10.0.0.1", "::ffff:192.168.7.20", "fe80::1", "::2"] {
        assert!(!thoughts_local(ip(peer), Some("localhost")), "{peer}");
    }
    for host in ["localhost", "LOCALHOST:6767", "[::1]", "[::1]:80", "127.0.0.1", "127.1.2.3:9"] {
        assert!(thoughts_local(ip("127.0.0.1"), Some(host)), "{host}");
    }
    for host in ["", "::1", "127.0.0", "127.0.0.1.", "127.a.0.1", "localhost:", "localhost:x", "example.com", "0.0.0.0"]
    {
        assert!(!thoughts_local(ip("127.0.0.1"), Some(host)), "{host}");
    }
    assert!(!thoughts_local(ip("127.0.0.1"), None));
}

#[test]
fn lan_all_needs_the_address_of_this_machine() {
    let ok = |local: &str, host: &str| by_address(Some(local.parse().unwrap()), Some(host));
    assert!(ok("192.168.7.2", "192.168.7.2:6767") && ok("::ffff:192.168.7.2", "192.168.7.2"));
    for host in ["evil.example", "evil.example:6767", "192.168.7.20", "", "localhost"] {
        assert!(!ok("192.168.7.2", host), "{host}");
    }
    assert!(!by_address(None, Some("192.168.7.2")) && !by_address(Some("192.168.7.2".parse().unwrap()), None));
}

#[test]
fn the_output_of_jobs_and_changes_of_sounds_need_a_browser_on_this_machine() {
    let sees = |peer: &str, local: &str, host: &str| {
        on_this_machine(peer.parse().unwrap(), Some(local.parse().unwrap()), Some(host))
    };
    let (here, phone) = ("192.168.7.2", "192.168.7.20");
    assert!(sees("127.0.0.1", "127.0.0.1", "localhost:6767") && sees("::1", "::1", "[::1]"));
    assert!(sees(here, here, "192.168.7.2:6767"), "the machine itself, by its LAN address");
    assert!(!sees(phone, here, "192.168.7.2:6767"), "a phone");
    assert!(!sees(phone, here, phone) && !sees(phone, here, "localhost"));
    assert!(!sees("127.0.0.1", "127.0.0.1", "192.168.7.2:6767"), "a tunnel");
    assert!(
        !sees("127.0.0.1", "127.0.0.1", "evil.example") && !sees(here, here, "evil.example"),
        "a page that got a name for it"
    );
    assert!(!on_this_machine(here.parse().unwrap(), None, Some(here)));
}

#[test]
fn route_and_id_patterns() {
    assert_eq!(thoughts_path("/api/agent/s/a/thoughts"), Some(("s", "a")));
    assert_eq!(thoughts_path("/api/agent/s/a/b/thoughts"), None);
    assert_eq!(thoughts_path("/api/agent//a/thoughts"), None);
    assert_eq!(thoughts_path("/api/agent/s/a/thoughts/"), None);
    assert_eq!(thoughts_path("/api/agent/s/thoughts"), None);
    assert!(safe_id("abc_DEF-123") && safe_id(&"a".repeat(64)));
    assert!(!safe_id("") && !safe_id(&"a".repeat(65)) && !safe_id("a.b") && !safe_id("..%2F") && !safe_id("é"));
    assert_eq!(query_param(Some("a=1&b=x+y%21&a=2"), "a").as_deref(), Some("1"));
    assert_eq!(query_param(Some("a=1&b=x+y%21"), "b").as_deref(), Some("x y!"));
    assert_eq!(query_param(Some("b&c=%zz"), "b").as_deref(), Some(""));
    assert_eq!(query_param(Some("c=%zz"), "c").as_deref(), Some("%zz"));
    assert_eq!(query_param(Some("%62=1"), "b").as_deref(), Some("1"));
    assert_eq!(query_param(None, "b"), None);
}

#[tokio::test]
async fn not_found_for_a_bad_aid_an_unknown_session_or_a_path_escape() {
    let (_f, s) = setup(false).await;
    let long = format!("/api/agent/sid1/{}/thoughts", "a".repeat(65));
    for url in [
        "/api/agent/sid1/..%2F..%2Fetc/thoughts",
        "/api/agent/sid1/a.b/thoughts",
        long.as_str(),
        "/api/agent/nosuch/main/thoughts",
        "/api/agent/sid1/nosuch/thoughts",
        "/api/agent/sid1/evil/thoughts",
    ] {
        let r = get(s.addr, url).await;
        assert_eq!(r.status, 404, "{url}");
        assert_eq!(r.json(), json!({ "error": "not found" }));
        assert!(!r.text().contains("leaked"));
        assert_json_headers(&r);
    }
    s.h.close().await;
}

/// Send `n` keep-alive GETs on one connection, one after the other; statuses in order.
async fn statuses_on_one_socket(addr: SocketAddr, path: &str, n: usize) -> Vec<u16> {
    let mut sock = TcpStream::connect(addr).await.unwrap();
    let mut out = Vec::new();
    let mut buf: Vec<u8> = Vec::new();
    for _ in 0..n {
        sock.write_all(format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes()).await.unwrap();
        // read one response (head + content-length body)
        loop {
            if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..end]).to_string();
                let len: usize = head
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap())
                    })
                    .expect("content-length");
                if buf.len() >= end + 4 + len {
                    out.push(head.split(' ').nth(1).unwrap().parse().unwrap());
                    buf.drain(..end + 4 + len);
                    break;
                }
            }
            let mut chunk = [0u8; 8192];
            let k = tokio::time::timeout(Duration::from_secs(5), sock.read(&mut chunk)).await.unwrap().unwrap();
            assert!(k > 0, "connection closed");
            buf.extend_from_slice(&chunk[..k]);
        }
    }
    out
}

#[tokio::test]
async fn at_most_5_thought_requests_per_second_per_socket() {
    let (_f, s) = setup(false).await;
    let codes = statuses_on_one_socket(s.addr, "/api/agent/sid1/main/thoughts", 7).await;
    assert_eq!(codes, [200, 200, 200, 200, 200, 429, 429]);
    assert_eq!(get(s.addr, "/api/agent/sid1/main/thoughts").await.status, 200, "another socket is not affected");
    // the 429 body + headers
    let mut sock = TcpStream::connect(s.addr).await.unwrap();
    let mut req = String::new();
    for i in 0..6 {
        let close = if i == 5 { "Connection: close\r\n" } else { "" };
        req.push_str(&format!("GET /api/agent/sid1/main/thoughts HTTP/1.1\r\nHost: localhost\r\n{close}\r\n"));
    }
    sock.write_all(req.as_bytes()).await.unwrap();
    let mut all = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), sock.read_to_end(&mut all)).await;
    let text = String::from_utf8_lossy(&all);
    let last = text.rsplit("HTTP/1.1 ").next().unwrap();
    assert!(last.starts_with("429"), "{last}");
    assert!(last.ends_with(r#"{"error":"slow down"}"#), "{last}");
    assert!(last.to_ascii_lowercase().contains("cache-control: no-store"));
    // non-thought routes on a limited socket are not counted / limited
    s.h.close().await;
}

#[tokio::test]
async fn peer_names_for_messages_to_other_sessions() {
    let f = files();
    let pd = f.root.path().join("proj");
    let send = |i: u32, id: &str, to: &str| {
        asst(
            i,
            json!([{ "type": "tool_use", "id": id, "name": "SendMessage", "input": { "to": to, "message": "BODY" } }]),
        )
    };
    let main = write(
        &pd.join("sid2.jsonl"),
        &[
            user(1, json!("go")),
            send(2, "t1", SB),
            send(3, "t2", &SC[..8]),
            send(4, "t3", "a1b2c3d4e5f6a7b8c"), // own sub-agent: no peer
            send(5, "t4", "sid2"),
        ],
    );
    let mut o = opts(f.root.path());
    o.repos = false;
    let s = start(o).await;
    let m = main.clone();
    s.h.with(move |l| {
        l.transcripts.insert("sid2".into(), m);
        l.publish(vec![
            json!({ "ts": T, "sid": "sid2", "aid": "main", "type": "session" }),
            json!({ "ts": T, "sid": "sid2", "aid": "a1b2c3d4e5f6a7b8c", "type": "agent_start" }),
            json!({ "ts": T, "sid": SB, "aid": "main", "type": "session" }),
            json!({ "ts": T, "sid": SB, "aid": "main", "type": "country", "name": "Brimstone", "key": "p0123456789ab" }),
            json!({ "ts": T, "sid": SC, "aid": "main", "type": "session" }),
        ]);
    })
    .await;
    let j = get(s.addr, "/api/agent/sid2/main/thoughts").await.json();
    let x: Vec<Value> = j["entries"].as_array().unwrap().iter().filter(|e| e["kind"] == "xmsg").cloned().collect();
    let peers: Vec<&str> = x.iter().map(|e| e["peer"].as_str().unwrap()).collect();
    assert_eq!(peers, ["cccccccc", "Brimstone"], "{j}");
    assert!(x.iter().all(|e| e["dir"] == "out"));
    assert!(!j.to_string().contains("BODY"));
    s.h.close().await;
}

#[tokio::test]
async fn tail_mode_serves_thoughts_for_the_tailed_project() {
    let root = TempDir::new("thoughts-tail");
    let pd = root.path().join("proj");
    write(
        &pd.join("sid1.jsonl"),
        &[user(1, json!("hello")), asst(2, json!([{ "type": "text", "text": "hi from main" }]))],
    );
    write(
        &pd.join("sid1/subagents/agent-a1.jsonl"),
        &[user(1, json!("sub prompt")), asst(2, json!([{ "type": "text", "text": "sub says" }]))],
    );
    let mut o = opts(root.path());
    o.tail = true;
    o.project = Some("proj".into());
    o.repos = false;
    let s = start_with(o, |l| {
        l.backfill_on_start = false;
        l.tailer_opts.poll_ms = 30.0;
    })
    .await;
    s.h.start_sources().await.unwrap();
    assert!(!s.h.with(|l| l.transcripts.contains_key("sid1")).await.unwrap());
    let m = get(s.addr, "/api/agent/sid1/main/thoughts").await;
    assert_eq!(m.status, 200);
    assert!(m.json()["entries"].as_array().unwrap().iter().any(|e| e["text"] == "hi from main"));
    let a = get(s.addr, "/api/agent/sid1/a1/thoughts").await.json();
    let texts: Vec<&str> = a["entries"].as_array().unwrap().iter().map(|e| e["text"].as_str().unwrap()).collect();
    assert_eq!(texts, ["sub says"]);
    assert_eq!(get(s.addr, "/api/agent/nosuch/main/thoughts").await.status, 404);
    s.h.close().await;
}
