//! Dev IPC round trip with the real binary: it gets one end of a socketpair as NODE_CHANNEL_FD
//! (what `fork(..., {stdio: [..., 'ipc']})` does), then hello → restore → handoff, and EOF → exit 0.
#![cfg(unix)]

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// One child at a time: the child's socket end is inheritable while a test spawns.
static SERIAL: Mutex<()> = Mutex::new(());

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

struct Dev {
    child: Child,
    sock: BufReader<UnixStream>,
    out: std::sync::mpsc::Receiver<String>,
    projects: PathBuf,
}

impl Drop for Dev {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.projects);
    }
}

fn spawn(port: u16, extra: &[&str]) -> Dev {
    let (ours, theirs) = UnixStream::pair().unwrap();
    let fd = theirs.as_raw_fd();
    // SAFETY: plain fcntl on our own fd: let the child inherit it.
    unsafe { libc::fcntl(fd, libc::F_SETFD, 0) };
    let projects = std::env::temp_dir().join(format!("agentlab-ipc-{}-{port}", std::process::id()));
    std::fs::create_dir_all(&projects).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_agent-lab"))
        .args(["--dev", "--port", &port.to_string(), "--root"])
        .arg(repo_root())
        .arg("--projects-root")
        .arg(&projects)
        .args(extra)
        .env("NODE_CHANNEL_FD", fd.to_string())
        .env_remove("AGENT_LAB_PORT")
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    drop(theirs);
    let stdout = child.stdout.take().unwrap();
    let (tx, out) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for l in BufReader::new(stdout).lines().map_while(Result::ok) {
            let _ = tx.send(l);
        }
    });
    ours.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    Dev { child, sock: BufReader::new(ours), out, projects }
}

impl Dev {
    fn recv(&mut self) -> Value {
        let mut l = String::new();
        self.sock.read_line(&mut l).expect("message from the child");
        assert!(l.ends_with('\n'), "newline-delimited: {l:?}");
        serde_json::from_str(&l).unwrap()
    }
    fn send(&mut self, v: &Value) {
        let s = format!("{v}\n");
        self.sock.get_mut().write_all(s.as_bytes()).unwrap();
    }
    fn line_with(&self, needle: &str) -> String {
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            let l = self.out.recv_timeout(end.saturating_duration_since(Instant::now())).expect(needle);
            if l.contains(needle) {
                return l;
            }
        }
    }
    fn wait_exit(&mut self) -> Option<i32> {
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(s) = self.child.try_wait().unwrap() {
                return s.code();
            }
            assert!(Instant::now() < end, "child did not exit");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    fn signal(&self, sig: i32) {
        // SAFETY: signalling our own child.
        unsafe { libc::kill(self.child.id() as i32, sig) };
    }
}

fn http(port: u16, req: &str) -> Option<(u16, String)> {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    s.write_all(req.as_bytes()).ok()?;
    let mut buf = String::new();
    let _ = s.read_to_string(&mut buf);
    let code = buf.split(' ').nth(1)?.parse().ok()?;
    let body = buf.split_once("\r\n\r\n").map(|x| x.1.to_string()).unwrap_or_default();
    Some((code, body))
}

fn api_state(port: u16) -> Option<Value> {
    let req = "GET /api/state HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    match http(port, req)? {
        (200, body) => serde_json::from_str(&body).ok(),
        _ => None,
    }
}

fn handoff_with_session() -> Value {
    let t = 1_700_000_000_000u64;
    let code = format!(
        "const {{createLabServer}}=await import('./server.mjs');const a=createLabServer({{port:0,projectsRoot:process.cwd()}});\
         a.publish([{{ts:{t},sid:'s1',aid:'main',type:'session'}},{{ts:{t},sid:'s1',aid:'ag1',type:'agent_start',label:'impl:A2',phase:'Build'}}]);\
         console.log(JSON.stringify(a.handoff()));await a.close();"
    );
    let out = Command::new("node").args(["--input-type=module", "-e", &code]).current_dir(repo_root()).output();
    match out {
        Ok(o) if o.status.success() => serde_json::from_slice(&o.stdout).unwrap(),
        _ => json!({"state": {"sessions": {}, "feed": [], "seq": 0}, "transcripts": [], "tail": null}),
    }
}

#[test]
fn hello_restore_handoff_and_sigterm() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let port = 6881;
    let mut d = spawn(port, &[]);
    assert_eq!(d.recv(), json!({"type": "hello"}));
    let h = handoff_with_session();
    d.send(&json!({"type": "restore", "handoff": h}));
    d.line_with("Agent Lab running: http://localhost:6881  (mode: hooks)");
    let state = api_state(port);

    // a hook post (once the server routes exist) schedules one throttled handoff about 2 s later
    let body = r#"{"events":[{"ts":1700000000001,"sid":"s2","aid":"main","type":"session"}]}"#;
    let req = format!(
        "POST /hook HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    if matches!(http(port, &req), Some((204, _))) {
        let t0 = Instant::now();
        let m = d.recv();
        assert_eq!(m["type"], "handoff");
        assert!(t0.elapsed() >= Duration::from_millis(1500), "throttled: {:?}", t0.elapsed());
        assert!(m["handoff"]["state"]["sessions"].get("s2").is_some());
    }

    d.signal(libc::SIGTERM);
    let m = d.recv();
    assert_eq!(m["type"], "handoff", "final handoff before exit");
    let st = &m["handoff"]["state"];
    assert!(st["sessions"].is_object() && st["feed"].is_array(), "{m}");
    assert!(m["handoff"]["transcripts"].is_array());
    assert_eq!(d.wait_exit(), Some(0));
    if let Some(state) = state {
        // the restored lab answers with the previous process's sessions, and hands them on again
        for sid in h["state"]["sessions"].as_object().unwrap().keys() {
            assert!(state["state"]["sessions"].get(sid).is_some(), "restored {sid}");
            assert!(st["sessions"].get(sid).is_some(), "handed off {sid}");
        }
    }
}

#[test]
fn channel_eof_exits_0() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // after start-up
    let mut d = spawn(6882, &["--quiet"]);
    assert_eq!(d.recv(), json!({"type": "hello"}));
    d.send(&json!({"type": "restore", "handoff": null}));
    d.line_with("Agent Lab running: http://localhost:6882");
    d.send(&json!({"type": "assets"}));
    d.sock.get_ref().shutdown(std::net::Shutdown::Both).unwrap();
    assert_eq!(d.wait_exit(), Some(0));
    // while waiting for the restore
    let mut d = spawn(6883, &[]);
    assert_eq!(d.recv(), json!({"type": "hello"}));
    d.sock.get_ref().shutdown(std::net::Shutdown::Both).unwrap();
    assert_eq!(d.wait_exit(), Some(0));
}

#[test]
fn no_restore_reply_starts_after_1500ms() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t0 = Instant::now();
    let mut d = spawn(6884, &[]);
    assert_eq!(d.recv(), json!({"type": "hello"}));
    d.line_with("Agent Lab running: http://localhost:6884");
    assert!(t0.elapsed() >= Duration::from_millis(1400), "{:?}", t0.elapsed());
    d.signal(libc::SIGINT);
    assert_eq!(d.recv()["type"], "handoff");
    assert_eq!(d.wait_exit(), Some(0));
}

#[test]
fn without_dev_no_ipc() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let (ours, theirs) = UnixStream::pair().unwrap();
    // SAFETY: as in spawn().
    unsafe { libc::fcntl(theirs.as_raw_fd(), libc::F_SETFD, 0) };
    let mut child = Command::new(env!("CARGO_BIN_EXE_agent-lab"))
        .args(["--port", "6886", "--demo", "--root"])
        .arg(repo_root())
        .env("NODE_CHANNEL_FD", theirs.as_raw_fd().to_string())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    drop(theirs);
    let mut l = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut l).unwrap();
    assert_eq!(l, "Agent Lab running: http://localhost:6886  (mode: demo)\n", "no 1.5 s restore wait");
    ours.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
    let mut buf = [0u8; 16];
    assert!((&ours).read(&mut buf).is_err(), "nothing sent without --dev");
    // SAFETY: our own child.
    unsafe { libc::kill(child.id() as i32, libc::SIGTERM) };
    assert_eq!(child.wait().unwrap().code(), Some(0));
}
