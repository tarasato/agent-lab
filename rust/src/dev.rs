//! Dev mode (owner: cli-dev): asset versions and the child side of scripts/dev.mjs's IPC.
//!
//! IPC: Node's `fork(..., {stdio: [..., 'ipc']})` passes the channel fd in NODE_CHANNEL_FD;
//! messages are newline-delimited JSON (serialization 'json'). Protocol:
//! child → `{type:'hello'}`; parent → `{type:'restore', handoff}` (wait at most 1.5 s);
//! child → `{type:'handoff', handoff}` at most once per 2 s after changes and once on exit;
//! parent → `{type:'assets'}` → assetsChanged(); channel EOF → exit 0.

use crate::event::Assets;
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
        files.push(root.join(s.trim_start_matches('/')));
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

/// Child end of the Node IPC channel.
pub struct Ipc {
    pub fd: i32,
}

impl Ipc {
    /// Open the channel from NODE_CHANNEL_FD (None when not forked by Node / not unix).
    /// TODO(cli-dev): implement (unix socket fd; Windows uses a named pipe handle).
    pub fn from_env() -> Option<Ipc> {
        None
    }
    /// Send one message (`process.send(m)`).
    pub async fn send(&mut self, m: &Value) -> std::io::Result<()> {
        let _ = m;
        Ok(())
    }
    /// Next message; None on EOF (supervisor gone → exit 0).
    pub async fn recv(&mut self) -> Option<Value> {
        None
    }
}
