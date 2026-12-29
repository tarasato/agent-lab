//! Helpers for the server_* integration tests (included with `#[path]`; owner: server).
//! A lab on a VirtualClock behind a real socket on port 0, a raw HTTP/1.1 client (so odd
//! request targets reach the server untouched) and an SSE frame reader.
#![allow(dead_code)]

use agent_lab::clock::{SharedClock, VirtualClock};
use agent_lab::server::{http, lab};
use serde_json::Value;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub const T0: f64 = 1_700_000_000_000.0;

pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

/// A fresh temp dir (removed on drop).
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        let mut b = [0u8; 6];
        let _ = getrandom::fill(&mut b);
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("agentlab-rs-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// createLabServer({port: 0, projectsRoot}) defaults for tests: hooks mode, no sampler.
pub fn opts(projects_root: &Path) -> lab::LabOpts {
    lab::LabOpts {
        root: repo_root(),
        projects_root: projects_root.to_path_buf(),
        demo: None,
        tail: false,
        project: None,
        dev: false,
        lan: false,
        sync_ms: lab::SYNC_MS,
        agent_idle_ms: agent_lab::sources::AGENT_IDLE_MS,
        proc_root: "/nonexistent-proc".into(),
        sys_root: "/nonexistent-sys".into(),
        sysmon: false,
        repos: true,
        agents: None,
    }
}

pub struct Srv {
    pub h: lab::LabHandle,
    pub addr: SocketAddr,
    pub clock: Arc<VirtualClock>,
    pub boot: String,
}

/// Spawn a lab (after `tweak`) and serve it on 127.0.0.1:0 (0.0.0.0:0 with lan).
pub async fn start_with(o: lab::LabOpts, tweak: impl FnOnce(&mut lab::Lab)) -> Srv {
    start_at(o, T0, tweak).await
}

/// [`start_with`] on a virtual clock reading `now`.
pub async fn start_at(o: lab::LabOpts, now: f64, tweak: impl FnOnce(&mut lab::Lab)) -> Srv {
    let http_opts = http_opts(&o);
    serve(o, http_opts, now, tweak).await
}

/// The HTTP side of these options. The sounds are those of the fixture, never the user's own.
pub fn http_opts(o: &lab::LabOpts) -> http::HttpOpts {
    let sounds = o.projects_root.join("sounds");
    http::HttpOpts { root: o.root.clone(), sounds, lan: o.lan, lan_output: false, lan_all: false, login: None, port: 0 }
}

/// [`start_at`] with the options of the HTTP side.
pub async fn serve(o: lab::LabOpts, http_opts: http::HttpOpts, now: f64, tweak: impl FnOnce(&mut lab::Lab)) -> Srv {
    let clock = VirtualClock::at(now);
    let shared: SharedClock = clock.clone();
    let mut l = lab::Lab::new(o, shared);
    tweak(&mut l);
    let boot = l.boot.clone();
    let h = l.spawn();
    let addr = http::serve(h.clone(), http_opts).await.unwrap();
    Srv { h, addr, clock, boot }
}

pub async fn start(o: lab::LabOpts) -> Srv {
    start_with(o, |_| {}).await
}

impl Srv {
    /// Wait until the actor has handled everything sent so far.
    pub async fn flush(&self) {
        self.h.with(|_| ()).await;
    }
    /// Move the virtual clock (timers fire in order), then let the actor settle.
    pub async fn advance(&self, ms: f64) {
        self.clock.run_for(ms).await;
        for _ in 0..3 {
            self.flush().await;
            tokio::task::yield_now().await;
        }
    }
    /// `lab.state` as JSON (snapshot).
    pub async fn state(&self) -> Value {
        self.h.hello(true).await.unwrap().state
    }
    pub fn port(&self) -> u16 {
        self.addr.port()
    }
}

#[derive(Debug, Clone)]
pub struct Resp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Resp {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}

fn find(h: &[u8], needle: &[u8]) -> Option<usize> {
    h.windows(needle.len()).position(|w| w == needle)
}

fn parse_head(head: &[u8]) -> (u16, Vec<(String, String)>) {
    let text = String::from_utf8_lossy(head);
    let mut lines = text.split("\r\n");
    let status = lines.next().unwrap_or("").split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    let headers = lines
        .filter(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':').map(|(k, v)| (k.trim().to_string(), v.trim().to_string())))
        .collect();
    (status, headers)
}

/// Decode a chunked body (complete chunks only); returns (decoded, consumed bytes, saw last chunk).
fn dechunk(raw: &[u8]) -> (Vec<u8>, usize, bool) {
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let Some(nl) = find(&raw[i..], b"\r\n") else { return (out, i, false) };
        let size_txt = String::from_utf8_lossy(&raw[i..i + nl]).trim().to_string();
        let size = usize::from_str_radix(size_txt.split(';').next().unwrap_or(""), 16).unwrap_or(0);
        let start = i + nl + 2;
        if raw.len() < start + size + 2 {
            return (out, i, false);
        }
        if size == 0 {
            return (out, start + 2, true);
        }
        out.extend_from_slice(&raw[start..start + size]);
        i = start + size + 2;
    }
}

/// Send raw request bytes; read until the server closes. None = closed without a single byte
/// (Node's `req.destroy()`), including a reset.
pub async fn raw(addr: SocketAddr, req: &[u8]) -> Option<Resp> {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let _ = s.write_all(req).await;
    let mut buf = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(10), async {
        let mut chunk = [0u8; 8192];
        loop {
            match s.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
        }
    })
    .await;
    if buf.is_empty() {
        return None;
    }
    let end = find(&buf, b"\r\n\r\n").expect("response head");
    let (status, headers) = parse_head(&buf[..end]);
    let rest = &buf[end + 4..];
    let chunked = headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"));
    let body = if chunked { dechunk(rest).0 } else { rest.to_vec() };
    Some(Resp { status, headers, body })
}

pub async fn request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    host: Option<&str>,
    extra: &[(&str, &str)],
    body: &[u8],
) -> Option<Resp> {
    let mut r = format!("{method} {path} HTTP/1.1\r\n");
    if let Some(h) = host {
        r.push_str(&format!("Host: {h}\r\n"));
    }
    for (k, v) in extra {
        r.push_str(&format!("{k}: {v}\r\n"));
    }
    if !body.is_empty() || method == "POST" {
        r.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    r.push_str("Connection: close\r\n\r\n");
    let mut bytes = r.into_bytes();
    bytes.extend_from_slice(body);
    raw(addr, &bytes).await
}

pub async fn get(addr: SocketAddr, path: &str) -> Resp {
    request(addr, "GET", path, Some("localhost"), &[], b"").await.expect("response")
}

/// POST JSON the way the hook script does; returns the status.
pub async fn post_json(addr: SocketAddr, path: &str, v: &Value) -> u16 {
    let body = serde_json::to_vec(v).unwrap();
    request(addr, "POST", path, Some("127.0.0.1"), &[("Content-Type", "application/json")], &body)
        .await
        .expect("response")
        .status
}

/// An open `/stream`: frames come out one at a time.
pub struct Sse {
    pub head: Resp,
    stream: TcpStream,
    raw: Vec<u8>,
    data: Vec<u8>,
    pub ended: bool,
}

impl Sse {
    pub async fn connect(addr: SocketAddr) -> Sse {
        Sse::connect_as(addr, "localhost").await
    }
    /// The same by another name of the server (`Host`).
    pub async fn connect_as(addr: SocketAddr, host: &str) -> Sse {
        let mut s = TcpStream::connect(addr).await.unwrap();
        s.write_all(format!("GET /stream HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes()).await.unwrap();
        let mut raw = Vec::new();
        let mut chunk = [0u8; 8192];
        let end = loop {
            if let Some(e) = find(&raw, b"\r\n\r\n") {
                break e;
            }
            let n = tokio::time::timeout(Duration::from_secs(10), s.read(&mut chunk)).await.unwrap().unwrap();
            assert!(n > 0, "stream closed before its head");
            raw.extend_from_slice(&chunk[..n]);
        };
        let (status, headers) = parse_head(&raw[..end]);
        let rest = raw[end + 4..].to_vec();
        let mut me = Sse {
            head: Resp { status, headers, body: Vec::new() },
            stream: s,
            raw: rest,
            data: Vec::new(),
            ended: false,
        };
        me.decode();
        me
    }
    fn decode(&mut self) {
        let (d, used, last) = dechunk(&self.raw);
        self.data.extend_from_slice(&d);
        self.raw.drain(..used);
        if last {
            self.ended = true;
        }
    }
    /// Next complete frame (`...\n\n`), waiting at most `ms` of real time.
    pub async fn frame_within(&mut self, ms: u64) -> Option<String> {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(ms);
        loop {
            if let Some(i) = find(&self.data, b"\n\n") {
                let f: Vec<u8> = self.data.drain(..i + 2).collect();
                return Some(String::from_utf8(f).unwrap());
            }
            if self.ended {
                return None;
            }
            let mut chunk = [0u8; 8192];
            match tokio::time::timeout_at(deadline, self.stream.read(&mut chunk)).await {
                Err(_) => return None,
                Ok(Ok(0)) | Ok(Err(_)) => {
                    self.ended = true;
                    return None;
                }
                Ok(Ok(n)) => {
                    self.raw.extend_from_slice(&chunk[..n]);
                    self.decode();
                }
            }
        }
    }
    pub async fn frame(&mut self) -> String {
        self.frame_within(5000).await.expect("an SSE frame")
    }
    /// Wait until the server ends the stream.
    pub async fn wait_end(&mut self, ms: u64) -> bool {
        while self.frame_within(ms).await.is_some() {}
        self.ended
    }
}

/// `event: <name>\ndata: <json>\n\n` → (name, json).
pub fn parse_frame(f: &str) -> (String, Value) {
    let mut name = String::new();
    let mut data = Value::Null;
    for l in f.lines() {
        if let Some(n) = l.strip_prefix("event: ") {
            name = n.to_string();
        } else if let Some(d) = l.strip_prefix("data: ") {
            data = serde_json::from_str(d).unwrap();
        }
    }
    (name, data)
}

/// Wall clock ms (for files whose mtime must look recent to the lab).
pub fn wall_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as f64
}

/// `node` on PATH (the hook / statusline scripts are run with it), else None (test skipped).
pub fn node() -> Option<&'static str> {
    let ok = std::process::Command::new("node").arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    if !ok {
        eprintln!("node not found: skipping the script part");
    }
    ok.then_some("node")
}

/// Run a script of the repo with `node`, `stdin` piped in, AGENT_LAB_PORT set. Returns (code, stdout).
pub async fn run_node(args: &[&str], stdin: &str, port: u16) -> (i32, String) {
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let stdin = stdin.to_string();
    // tokio's `process` feature is not enabled in the crate: run it on a blocking thread
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new("node")
            .args(&args)
            .current_dir(repo_root())
            .env("AGENT_LAB_PORT", port.to_string())
            .env_remove("AGENT_LAB_URL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("node");
        child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        (out.status.code().unwrap_or(-1), String::from_utf8_lossy(&out.stdout).into_owned())
    })
    .await
    .unwrap()
}

/// Poll `f` (real time) until it is true or `ms` passed.
pub async fn eventually<F: std::future::Future<Output = bool>>(ms: u64, mut f: impl FnMut() -> F) -> bool {
    let t0 = std::time::Instant::now();
    loop {
        if f().await {
            return true;
        }
        if t0.elapsed() > Duration::from_millis(ms) {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// fakeProc() from test/sysmon.test.mjs.
pub fn fake_proc(dir: &Path, stat: &str, procs: &[(i64, i64, &str, &str, u64, u64)]) {
    std::fs::create_dir_all(dir.join("net")).unwrap();
    std::fs::write(dir.join("stat"), stat).unwrap();
    std::fs::write(dir.join("meminfo"), "MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n")
        .unwrap();
    std::fs::write(dir.join("loadavg"), "1.00 0.50 0.25 1/100 9\n").unwrap();
    std::fs::write(dir.join("uptime"), "1.00 0.50\n").unwrap();
    std::fs::write(dir.join("net").join("dev"), "h\nh\neth0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n").unwrap();
    std::fs::write(dir.join("diskstats"), "8 0 sda 0 0 0 0 0 0 0 0 0 0 0\n").unwrap();
    for (pid, ppid, comm, cmdline, ticks, start) in procs {
        let d = dir.join(pid.to_string());
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            d.join("stat"),
            format!("{pid} ({comm}) S {ppid} 1 1 0 -1 0 0 0 0 0 {ticks} 0 0 0 20 0 1 0 {start} 0 0"),
        )
        .unwrap();
        std::fs::write(d.join("cmdline"), if cmdline.is_empty() { comm } else { cmdline }).unwrap();
    }
}

pub const STAT_A: &str = "cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\nintr 12345\nbtime 1700000000\nprocesses 999\n";
pub const STAT_B: &str =
    "cpu  250 0 150 900 0 0 0 0 0 0\ncpu0 150 0 100 450 0 0 0 0 0 0\ncpu1 100 0 50 450 0 0 0 0 0 0\nbtime 1700000000\n";
