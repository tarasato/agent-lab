//! HTTP contract of server.mjs (design §1): reject matrix, host check, LAN bypass, static files,
//! the browser module graph, /api/state. Ports test/server.test.mjs + test/live.test.mjs (server parts).

#[path = "server_util.rs"]
mod util;

use serde_json::{json, Value};
use util::*;

fn hook_body() -> Value {
    json!({ "events": [{ "ts": T0, "sid": "sx", "aid": "main", "type": "tool_start", "tool": "Bash", "station": "rocket", "summary": "git push" }] })
}

#[tokio::test]
async fn reject_matrix_for_hook_posts() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    let a = s.addr;
    let body = serde_json::to_vec(&hook_body()).unwrap();
    let post = |ct: Option<&'static str>, extra: Vec<(&'static str, &'static str)>, b: Vec<u8>| async move {
        let mut h = extra.clone();
        if let Some(ct) = ct {
            h.push(("Content-Type", ct));
        }
        request(a, "POST", "/hook", Some("127.0.0.1"), &h, &b).await
    };

    // browser-style posts are refused: Origin, text/plain, no content type
    let r = post(Some("application/json"), vec![("Origin", "http://evil.example")], body.clone()).await.unwrap();
    assert_eq!((r.status, r.body.len()), (403, 0));
    let r = post(Some("text/plain"), vec![], body.clone()).await.unwrap();
    assert_eq!((r.status, r.body.len()), (403, 0));
    let r = post(None, vec![], body.clone()).await.unwrap();
    assert_eq!(r.status, 403);
    // the content-type check is a case-insensitive substring match; an empty Origin is no Origin
    let r = post(Some("Application/JSON; charset=utf-8"), vec![("Origin", "")], b"{}".to_vec()).await.unwrap();
    assert_eq!((r.status, r.body.len()), (204, 0));
    let r =
        request(a, "POST", "/statusline", Some("127.0.0.1"), &[("Content-Type", "text/plain")], b"{}").await.unwrap();
    assert_eq!(r.status, 403);

    // bad JSON → 400, empty body
    let r = post(Some("application/json"), vec![], b"{nope".to_vec()).await.unwrap();
    assert_eq!((r.status, r.body.len()), (400, 0));
    let r = request(a, "POST", "/statusline", Some("127.0.0.1"), &[("Content-Type", "application/json")], b"")
        .await
        .unwrap();
    assert_eq!(r.status, 400, "an empty body is not JSON");

    // 64 KiB exactly is still read (then fails to parse); one unit more drops the socket, no response
    let r = post(Some("application/json"), vec![], vec![b'a'; 64 * 1024]).await.unwrap();
    assert_eq!(r.status, 400);
    assert!(post(Some("application/json"), vec![], vec![b'a'; 64 * 1024 + 1]).await.is_none(), "destroyed");
    // the limit counts UTF-16 units of the decoded text, not bytes
    let e_acute = "é".repeat(40_000); // 80 000 bytes, 40 000 units
    let r = post(Some("application/json"), vec![], e_acute.into_bytes()).await.unwrap();
    assert_eq!(r.status, 400);
    let emoji = "😀".repeat(32_769); // 65 538 units
    assert!(post(Some("application/json"), vec![], emoji.into_bytes()).await.is_none());

    // a JSON body that is not an object (Node: j.events undefined → nothing) and `null` (Node crashes;
    // the port answers 204) both leave the lab alone
    for b in [&b"[1,2]"[..], b"42", b"null", b"\"x\""] {
        let r = post(Some("application/json"), vec![], b.to_vec()).await.unwrap();
        assert_eq!(r.status, 204);
    }
    let r = request(a, "POST", "/statusline", Some("127.0.0.1"), &[("Content-Type", "application/json")], b"null")
        .await
        .unwrap();
    assert_eq!(r.status, 204);
    s.flush().await;
    let st = s.state().await;
    assert_eq!(st["sessions"], json!({}));

    // the good post lands in the state (the request path is normalised first, as new URL() does)
    let r = request(a, "POST", "/x/../hook?y=1", Some("localhost:1"), &[("Content-Type", "application/json")], &body)
        .await
        .unwrap();
    assert_eq!(r.status, 204);
    s.flush().await;
    let st = get(a, "/api/state").await.json();
    assert_eq!(st["state"]["sessions"]["sx"]["agents"]["main"]["summary"], "git push");
    s.h.close().await;
}

#[tokio::test]
async fn methods_other_than_get_are_405_even_head() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    for (m, p) in [
        ("HEAD", "/"),
        ("PUT", "/"),
        ("DELETE", "/hook"),
        ("POST", "/"),
        ("POST", "/api/state"),
        ("OPTIONS", "/stream"),
        ("PATCH", "/statusline"),
    ] {
        let r = request(s.addr, m, p, Some("localhost"), &[], b"").await.unwrap();
        assert_eq!((m, p, r.status), (m, p, 405));
        assert!(r.body.is_empty());
    }
    // GET on the post routes falls through to static files
    assert_eq!(get(s.addr, "/hook").await.status, 404);
    s.h.close().await;
}

#[tokio::test]
async fn host_check_runs_first() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    for bad in [Some("evil.com"), Some("evil.com:6767"), Some("localhost:"), Some("127.0.0.2"), None] {
        let r = request(s.addr, "GET", "/api/state", bad, &[], b"").await.unwrap();
        assert_eq!((bad, r.status, r.text().as_str()), (bad, 403, "forbidden host"));
        // before the method check and before the hook checks
        let r = request(s.addr, "PUT", "/", bad, &[], b"").await.unwrap();
        assert_eq!(r.text(), "forbidden host");
        let r = request(s.addr, "POST", "/hook", bad, &[("Content-Type", "application/json")], b"{}").await.unwrap();
        assert_eq!(r.text(), "forbidden host");
    }
    for ok in ["localhost", "LocalHost:6767", "127.0.0.1:80", "[::1]", "[::1]:6767"] {
        let r = request(s.addr, "GET", "/api/state", Some(ok), &[], b"").await.unwrap();
        assert_eq!((ok, r.status), (ok, 200));
    }
    s.h.close().await;
}

#[tokio::test]
async fn lan_mode_skips_the_host_check_but_not_the_hook_checks() {
    let tmp = TempDir::new("http");
    let mut o = opts(tmp.path());
    o.lan = true;
    let s = start(o).await;
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], s.port()));
    let r = request(addr, "GET", "/api/state", Some("192.168.1.9:6767"), &[], b"").await.unwrap();
    assert_eq!(r.status, 200);
    let r = request(
        addr,
        "POST",
        "/hook",
        Some("evil"),
        &[("Content-Type", "application/json"), ("Origin", "http://x")],
        b"{}",
    )
    .await
    .unwrap();
    assert_eq!(r.status, 403, "Origin still refused");
    let r = request(addr, "POST", "/hook", Some("evil"), &[("Content-Type", "application/json")], b"{}").await.unwrap();
    assert_eq!(r.status, 204, "local post from any Host");
    s.h.close().await;
}

#[tokio::test]
async fn api_state_is_the_hello_json() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    let r = get(s.addr, "/api/state").await;
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("application/json"));
    let j = r.json();
    let keys: Vec<&str> = j.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    assert_eq!(keys, ["state", "serverNow", "modes", "boot", "dev", "assets"]);
    assert_eq!(j["state"], json!({ "sessions": {}, "feed": [], "seq": 0, "links": [] }));
    assert_eq!(j["serverNow"], json!(T0 as i64));
    assert_eq!(j["modes"], json!(["hooks"]));
    assert_eq!(j["boot"], json!(s.boot));
    assert!(s.boot.len() == 12 && s.boot.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!((j["dev"].clone(), j["assets"].clone()), (json!(false), Value::Null));
    // raw text: integers print as integers (JSON.stringify)
    assert!(r.text().contains(&format!("\"serverNow\":{}", T0 as i64)));
    // query strings are ignored
    assert_eq!(get(s.addr, "/api/state?x=1").await.status, 200);
    s.h.close().await;
}

#[tokio::test]
async fn modes_and_boot_per_process() {
    let tmp = TempDir::new("http");
    let mut o = opts(tmp.path());
    o.demo = Some("default".into());
    o.tail = true;
    let a = start(o).await;
    let b = start(opts(tmp.path())).await;
    assert_ne!(a.boot, b.boot);
    assert_eq!(a.h.hello(true).await.unwrap().modes, ["demo", "tail"]);
    a.h.close().await;
    b.h.close().await;
}

/// A throwaway repo root: public/ with a sub-folder and odd files, lib/ with the SHARED files.
fn fake_root() -> TempDir {
    let t = TempDir::new("root");
    let p = t.path();
    std::fs::create_dir_all(p.join("public/sub")).unwrap();
    std::fs::create_dir_all(p.join("lib")).unwrap();
    std::fs::write(p.join("public/index.html"), "<h1>lab</h1>").unwrap();
    std::fs::create_dir_all(p.join("public/sounds")).unwrap();
    for sound in ["success", "failed"] {
        std::fs::write(p.join(format!("public/sounds/{sound}.mp3")), "audio").unwrap();
    }
    std::fs::write(p.join("public/app.js"), "export {}").unwrap();
    std::fs::write(p.join("public/style.css"), "a{}").unwrap();
    std::fs::write(p.join("public/data.bin"), [0u8, 1, 2]).unwrap();
    std::fs::write(p.join("public/UP.HTML"), "x").unwrap();
    std::fs::write(p.join("public/sub/x.svg"), "<svg/>").unwrap();
    std::fs::write(p.join("public/a b.png"), "png").unwrap();
    std::fs::write(p.join("public/%2e%2e"), "literal").unwrap();
    std::fs::write(p.join("lib/state.mjs"), "export const s = 1;").unwrap();
    std::fs::write(p.join("lib/other.mjs"), "secret").unwrap();
    std::fs::write(p.join("server.mjs"), "secret").unwrap();
    t
}

#[tokio::test]
async fn static_files() {
    let root = fake_root();
    let tmp = TempDir::new("http");
    let mut o = opts(tmp.path());
    o.root = root.path().to_path_buf();
    let s = start(o).await;
    let a = s.addr;

    let r = get(a, "/").await;
    assert_eq!((r.status, r.text().as_str()), (200, "<h1>lab</h1>"));
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(r.header("cache-control"), Some("no-cache"));
    let ok = |p: &'static str, ctype: &'static str, body: &'static str| async move {
        let r = get(a, p).await;
        assert_eq!(
            (p, r.status, r.header("content-type").map(str::to_string), r.text()),
            (p, 200, Some(ctype.to_string()), body.to_string())
        );
    };
    ok("/index.html?v=3", "text/html; charset=utf-8", "<h1>lab</h1>").await;
    ok("/app.js", "text/javascript; charset=utf-8", "export {}").await;
    ok("/sounds/success.mp3", "audio/mpeg", "audio").await;
    ok("/sounds/failed.mp3", "audio/mpeg", "audio").await;
    ok("/style.css", "text/css; charset=utf-8", "a{}").await;
    ok("/sub/x.svg", "image/svg+xml", "<svg/>").await;
    ok("/UP.HTML", "application/octet-stream", "x").await;
    ok("/lib/state.mjs", "text/javascript; charset=utf-8", "export const s = 1;").await;
    // WHATWG normalisation happens first: '..' and '%2e%2e' segments are resolved, never escape
    ok("/..", "text/html; charset=utf-8", "<h1>lab</h1>").await;
    ok("/%2e%2e/lib/state.mjs", "text/javascript; charset=utf-8", "export const s = 1;").await;
    ok("/x/%2E%2e/app.js", "text/javascript; charset=utf-8", "export {}").await;
    ok("/sub\\..\\app.js", "text/javascript; charset=utf-8", "export {}").await;
    // a whole '%2e%2e' segment is a dot segment, so the file literally named '%2e%2e' is unreachable
    ok("/%2e%2e", "text/html; charset=utf-8", "<h1>lab</h1>").await;

    let nf = |p: &'static str| async move {
        let r = get(a, p).await;
        assert_eq!((p, r.status, r.text()), (p, 404, "not found".to_string()));
    };
    nf("/../server.mjs").await;
    nf("/%2e%2e/server.mjs").await;
    nf("/lib/other.mjs").await; // not in the SHARED whitelist → public/lib/other.mjs
    nf("/sub").await; // a directory
    nf("/sub/").await;
    nf("/index.html/").await; // ENOTDIR, as Node
    nf("/a%20b.png").await; // not decoded
    nf("/nope.js").await;
    nf("/%2e%2e%3f").await; // no percent-decoding
    s.h.close().await;
}

#[tokio::test]
async fn data_bin_and_raw_bytes() {
    let root = fake_root();
    let tmp = TempDir::new("http");
    let mut o = opts(tmp.path());
    o.root = root.path().to_path_buf();
    let s = start(o).await;
    let r = get(s.addr, "/data.bin").await;
    assert_eq!((r.status, r.body.as_slice()), (200, &[0u8, 1, 2][..]));
    assert_eq!(r.header("content-type"), Some("application/octet-stream"));
    s.h.close().await;
}

/// Walk the browser's module graph from index.html's <script src> tags (port of walkModules).
async fn walk_modules(addr: std::net::SocketAddr) -> (Vec<String>, Vec<String>) {
    let import_re = regex::Regex::new(r#"(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"]+)['"]"#).unwrap();
    let script_re = regex::Regex::new(r#"<script[^>]*\bsrc="([^"]+)""#).unwrap();
    let resolve = |p: &str, from: &str| -> String {
        if p.starts_with('/') {
            return agent_lab::server::http::whatwg_pathname(p);
        }
        let dir = &from[..from.rfind('/').unwrap() + 1];
        agent_lab::server::http::whatwg_pathname(&format!("{dir}{p}"))
    };
    let html = get(addr, "/").await.text();
    let mut todo: Vec<String> = script_re.captures_iter(&html).map(|c| resolve(&c[1], "/")).collect();
    let (mut seen, mut missing) = (Vec::<String>::new(), Vec::new());
    while let Some(p) = todo.pop() {
        if seen.contains(&p) {
            continue;
        }
        seen.push(p.clone());
        let r = get(addr, &p).await;
        if r.status != 200 {
            missing.push(p);
            continue;
        }
        let text = r.text();
        for c in import_re.captures_iter(&text) {
            let spec = &c[2];
            if spec.starts_with('/') || spec.starts_with('.') {
                todo.push(resolve(spec, &p));
            }
        }
    }
    (seen, missing)
}

#[tokio::test]
async fn every_module_the_browser_imports_is_served() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    let (seen, missing) = walk_modules(s.addr).await;
    assert_eq!(missing, Vec::<String>::new());
    for p in ["/app.js", "/art.js", "/i18n.js", "/lib/state.mjs", "/lib/ambience.mjs", "/lib/groups.mjs"] {
        assert!(seen.iter().any(|x| x == p), "{p}");
    }
    let r = get(s.addr, "/lib/live.mjs").await;
    assert_eq!(r.status, 200, "live.mjs is served to the browser");
    s.h.close().await;
}

#[tokio::test]
async fn closed_lab_stops_accepting() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    assert_eq!(get(s.addr, "/api/state").await.status, 200);
    s.h.close().await;
    let refused = eventually(2000, || async { tokio::net::TcpStream::connect(s.addr).await.is_err() }).await;
    assert!(refused, "listener closed with the lab");
}

#[tokio::test]
async fn lone_surrogate_escapes_are_accepted_like_json_parse() {
    // the hook client cuts strings in UTF-16 units (redact.short): an emoji at the cut leaves a
    // lone high surrogate, which JSON.stringify writes as `\ud83d`. Node's JSON.parse takes it.
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    let body = format!(
        r#"{{"events":[{{"ts":{T0},"sid":"s1","aid":"main","type":"tool_start","tool":"Bash","station":"rocket","summary":"hi \ud83d"}}]}}"#
    );
    let r =
        request(s.addr, "POST", "/hook", Some("127.0.0.1"), &[("Content-Type", "application/json")], body.as_bytes())
            .await
            .unwrap();
    assert_eq!(r.status, 204);
    s.flush().await;
    let st = s.state().await;
    assert_eq!(st["sessions"]["s1"]["agents"]["main"]["summary"], "hi \u{fffd}");
    s.h.close().await;
}

#[tokio::test]
async fn half_sent_headers_do_not_block_the_server() {
    let tmp = TempDir::new("http");
    let s = start(opts(tmp.path())).await;
    let mut held = Vec::new();
    for _ in 0..50 {
        let mut c = tokio::net::TcpStream::connect(s.addr).await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut c, b"GET / HTTP/1.1\r\nHost: localhost\r\n").await.unwrap();
        held.push(c);
    }
    let r = tokio::time::timeout(std::time::Duration::from_secs(5), get(s.addr, "/api/state")).await;
    assert_eq!(r.expect("server still answers").status, 200);
    drop(held);
    s.h.close().await;
}
