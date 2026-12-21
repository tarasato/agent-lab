//! Dev mode (owner: cli-dev): asset versions and the child side of scripts/dev.mjs's IPC.
//!
//! IPC: Node's `fork(..., {stdio: [..., 'ipc']})` passes the channel fd in NODE_CHANNEL_FD;
//! messages are newline-delimited JSON (serialization 'json'). Protocol:
//! child → `{type:'hello'}`; parent → `{type:'restore', handoff}` (wait at most 1.5 s);
//! child → `{type:'handoff', handoff}` at most once per 2 s after changes and once on exit;
//! parent → `{type:'assets'}` → assetsChanged(); channel EOF → exit 0.

use crate::event::{Assets, Handoff, TailHandoff};
use serde::Serialize;
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::path::{Path, PathBuf};

pub const RESTORE_WAIT_MS: u64 = 1500;
pub const HANDOFF_THROTTLE_MS: u64 = 2000;

/// `assetVersions(root)`: sha1 over (relative path, "\0", bytes) of public/** (dotfiles skipped)
/// + the SHARED lib files, sorted by full path; css and the rest hashed separately; first 12 hex.
pub fn asset_versions(root: &Path) -> Assets {
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let name = e.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            let p = e.path();
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                walk(&p, out);
            } else {
                out.push(p);
            }
        }
    }
    let mut files = Vec::new();
    walk(&root.join("public"), &mut files);
    for s in crate::server::SHARED {
        // path.join: the platform separator throughout (Windows: lib\state.mjs)
        files.push(s.trim_start_matches('/').split('/').fold(root.to_path_buf(), |p, c| p.join(c)));
    }
    // JS sorts by UTF-16 code units; full paths share the root prefix.
    files.sort_by(|a, b| a.to_string_lossy().encode_utf16().cmp(b.to_string_lossy().encode_utf16()));
    let (mut css, mut js) = (Sha1::new(), Sha1::new());
    for f in &files {
        let Ok(buf) = std::fs::read(f) else { continue };
        let is_css = f.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("css"));
        let h = if is_css { &mut css } else { &mut js };
        let rel = f.strip_prefix(root).unwrap_or(f);
        h.update(rel.to_string_lossy().as_bytes());
        h.update(b"\0");
        h.update(&buf);
    }
    let hex = |d: &[u8]| d.iter().take(6).map(|x| format!("{x:02x}")).collect::<String>();
    Assets { css: hex(&css.finalize()), js: hex(&js.finalize()) }
}

/// Read a `{type:'restore', handoff}` payload the way `lab.restore(h)` takes it: None for anything
/// that is not an object (null, the first run); transcript pairs that are not two strings are
/// dropped and a malformed `tail` becomes null (restore() then refuses it in tail mode).
pub fn handoff_from_value(v: &Value) -> Option<Handoff> {
    let o = v.as_object()?;
    let transcripts = o
        .get("transcripts")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|p| match p.as_array().map(Vec::as_slice) {
                    Some([Value::String(sid), Value::String(path), ..]) => Some((sid.clone(), path.clone())),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    let tail = o.get("tail").and_then(|t| serde_json::from_value::<TailHandoff>(t.clone()).ok());
    Some(Handoff { state: o.get("state").cloned().unwrap_or(Value::Null), transcripts, tail })
}

/// `{type:'handoff', handoff}` as one IPC line.
pub fn handoff_message(h: &Handoff) -> String {
    #[derive(Serialize)]
    struct Msg<'a> {
        #[serde(rename = "type")]
        kind: &'a str,
        handoff: &'a Handoff,
    }
    crate::js::stringify(&Msg { kind: "handoff", handoff: h })
}

/// Parse one received line; None for blank / non-JSON lines and Node's internal `NODE_*` messages.
pub fn parse_line(line: &str) -> Option<Value> {
    let t = line.trim();
    if t.is_empty() {
        return None;
    }
    let v: Value = crate::js::parse_json(t).ok()?;
    if v.get("cmd").and_then(Value::as_str).is_some_and(|c| c.starts_with("NODE_")) {
        return None;
    }
    Some(v)
}

/// Child end of the Node IPC channel (`fork(..., {stdio: [..., 'ipc']})`, serialization 'json').
#[cfg(unix)]
pub struct Ipc {
    pub tx: IpcSender,
    pub rx: IpcReceiver,
}

/// Write half: `process.send(m)`.
#[cfg(unix)]
pub struct IpcSender {
    w: tokio::net::unix::OwnedWriteHalf,
}

/// Read half: newline-delimited JSON messages from the parent.
#[cfg(unix)]
pub struct IpcReceiver {
    r: tokio::io::BufReader<tokio::net::unix::OwnedReadHalf>,
    line: Vec<u8>,
}

#[cfg(unix)]
impl Ipc {
    /// Open the channel from NODE_CHANNEL_FD (None when not forked by Node). Must run inside a tokio
    /// runtime. The fd is marked close-on-exec so it does not leak into processes we start.
    pub fn from_env() -> Option<Ipc> {
        let fd: i32 = std::env::var("NODE_CHANNEL_FD").ok()?.trim().parse().ok()?;
        if fd < 0 {
            return None;
        }
        Self::from_fd(fd).ok()
    }

    /// Take ownership of a connected unix socket fd.
    pub fn from_fd(fd: i32) -> std::io::Result<Ipc> {
        use std::os::fd::FromRawFd;
        // SAFETY: fcntl on an fd number we were handed; errors are reported, not UB.
        unsafe {
            if libc::fcntl(fd, libc::F_GETFD) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        // SAFETY: the parent gave this fd to us alone (Node closes its copy in the child).
        let std_sock = unsafe { std::os::unix::net::UnixStream::from_raw_fd(fd) };
        std_sock.set_nonblocking(true)?;
        let (r, w) = tokio::net::UnixStream::from_std(std_sock)?.into_split();
        Ok(Ipc { tx: IpcSender { w }, rx: IpcReceiver { r: tokio::io::BufReader::new(r), line: Vec::new() } })
    }

    pub fn split(self) -> (IpcSender, IpcReceiver) {
        (self.tx, self.rx)
    }
}

#[cfg(unix)]
impl IpcSender {
    /// Send one message (`process.send(m)`): JSON text + "\n".
    pub async fn send(&mut self, m: &Value) -> std::io::Result<()> {
        self.send_raw(&crate::js::stringify(m)).await
    }
    /// Send an already serialised JSON message (no newline inside, as JSON text never has one).
    pub async fn send_raw(&mut self, json: &str) -> std::io::Result<()> {
        use tokio::io::AsyncWriteExt;
        let mut buf = Vec::with_capacity(json.len() + 1);
        buf.extend_from_slice(json.as_bytes());
        buf.push(b'\n');
        self.w.write_all(&buf).await?;
        self.w.flush().await
    }
}

#[cfg(unix)]
impl IpcReceiver {
    /// Next message; None on EOF or a read error (supervisor gone → exit 0).
    pub async fn recv(&mut self) -> Option<Value> {
        use tokio::io::AsyncBufReadExt;
        loop {
            self.line.clear();
            match self.r.read_until(b'\n', &mut self.line).await {
                Ok(0) | Err(_) => return None,
                Ok(_) => {
                    if let Some(v) = parse_line(&String::from_utf8_lossy(&self.line)) {
                        return Some(v);
                    }
                }
            }
        }
    }
}

/// Windows: Node passes a named pipe handle; not supported yet (dev mode then runs without a handoff).
#[cfg(not(unix))]
pub struct Ipc;
#[cfg(not(unix))]
pub struct IpcSender;
#[cfg(not(unix))]
pub struct IpcReceiver;

#[cfg(not(unix))]
impl Ipc {
    pub fn from_env() -> Option<Ipc> {
        None
    }
    pub fn split(self) -> (IpcSender, IpcReceiver) {
        (IpcSender, IpcReceiver)
    }
}
#[cfg(not(unix))]
impl IpcSender {
    pub async fn send(&mut self, m: &Value) -> std::io::Result<()> {
        let _ = m;
        Ok(())
    }
    pub async fn send_raw(&mut self, json: &str) -> std::io::Result<()> {
        let _ = json;
        Ok(())
    }
}
#[cfg(not(unix))]
impl IpcReceiver {
    pub async fn recv(&mut self) -> Option<Value> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn handoff_payloads() {
        assert!(handoff_from_value(&Value::Null).is_none());
        let h = handoff_from_value(&json!({
            "state": {"sessions": {}, "feed": [], "seq": 3},
            "transcripts": [["s1", "/p/x.jsonl"], ["bad"], [1, "/y"]],
            "tail": {"project": "-home-x", "pos": {"mains": {}, "agents": {}}}
        }))
        .unwrap();
        assert_eq!(h.transcripts, vec![("s1".to_string(), "/p/x.jsonl".to_string())]);
        assert_eq!(h.tail.as_ref().unwrap().project, "-home-x");
        assert_eq!(h.state["seq"], json!(3));
        let h2 = handoff_from_value(&json!({"state": {}, "tail": {"project": 5}})).unwrap();
        assert!(h2.tail.is_none() && h2.transcripts.is_empty());
        let m = handoff_message(&h);
        assert!(m.starts_with(r#"{"type":"handoff","handoff":{"state":{"sessions":{},"feed":[],"seq":3}"#), "{m}");
        assert!(!m.contains('\n'));
    }

    #[test]
    fn lines() {
        assert_eq!(parse_line("{\"type\":\"assets\"}\n"), Some(json!({"type": "assets"})));
        assert_eq!(parse_line("\n"), None);
        assert_eq!(parse_line("{nope"), None);
        assert_eq!(parse_line(r#"{"cmd":"NODE_HANDLE_ACK"}"#), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn socketpair_round_trip() {
        use std::os::fd::IntoRawFd;
        let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
        let (mut tx, mut rx) = Ipc::from_fd(a.into_raw_fd()).unwrap().split();
        b.set_nonblocking(true).unwrap();
        let b = tokio::net::UnixStream::from_std(b).unwrap();
        let (br, mut bw) = b.into_split();
        tx.send(&json!({"type": "hello"})).await.unwrap();
        let mut br = tokio::io::BufReader::new(br);
        let mut l = String::new();
        tokio::io::AsyncBufReadExt::read_line(&mut br, &mut l).await.unwrap();
        assert_eq!(l, "{\"type\":\"hello\"}\n");
        tokio::io::AsyncWriteExt::write_all(&mut bw, b"{\"type\":\"a\"}\n\n{\"type\":").await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut bw, b"\"b\"}\n").await.unwrap();
        assert_eq!(rx.recv().await, Some(json!({"type": "a"})));
        assert_eq!(rx.recv().await, Some(json!({"type": "b"})));
        drop(bw);
        drop(br);
        assert_eq!(rx.recv().await, None);
    }
}
