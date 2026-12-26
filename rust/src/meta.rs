//! Sub-agent meta lookup (owner: files). Port of lib/meta.mjs. Files are only read;
//! only short, redacted fields leave this module.
//!
//! Plain sub-agents:    `<project>/<sid>/subagents/agent-<id>.meta.json`
//! Workflow sub-agents: `<project>/<sid>/subagents/workflows/wf_<runId>/agent-<id>.meta.json`

use crate::js::{js_string, mtime_ms, truthy};
use crate::redact::{short, NAME_MAX};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const WF_DIRS_MAX: usize = 50;

/// `readAgentMeta()` result.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AgentMeta {
    pub description: String,
    pub agent_type: String,
    pub tool_use_id: Option<String>,
    pub finished: bool,
    pub phase: String,
    pub batch: String,
}

/// A workflow run folder (`wf_*`).
#[derive(Clone, Debug, PartialEq)]
pub struct WorkflowDir {
    pub name: String,
    pub dir: PathBuf,
    /// mtimeMs
    pub m: f64,
}

/// `SAFE_ID = /^[\w-]{1,128}$/` (ASCII \w).
pub fn safe_id(s: &str) -> bool {
    (1..=128).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `short(v || '', max)` for any JSON value: falsy → '', otherwise `String(v)` first.
pub(crate) fn short_or_empty(v: Option<&Value>, max: usize) -> String {
    if truthy(v) {
        short(&js_string(v.unwrap_or(&Value::Null)), max)
    } else {
        short("", max)
    }
}

/// `short(typeof v === 'string' ? v : '', max)`.
pub(crate) fn short_if_string(v: Option<&Value>, max: usize) -> String {
    short(v.and_then(Value::as_str).unwrap_or(""), max)
}

/// `fs.readdirSync(d)` or `[]` on error. Node (libuv scandir) returns the names sorted with
/// `strcmp`, so the Rust port sorts them bytewise to get the same order.
pub(crate) fn safe_readdir(d: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(d) else { return Vec::new() };
    let mut names: Vec<String> = rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    names
}

/// `fs.readFileSync(f, 'utf8')` + `JSON.parse` (None on any error).
pub(crate) fn read_json(file: &Path) -> Option<Value> {
    let bytes = std::fs::read(file).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    crate::js::parse_json(&text).ok()
}

/// `readAgentMeta(file, batch = '')`: None when unreadable / not JSON.
pub fn read_agent_meta(file: &Path, batch: &str) -> Option<AgentMeta> {
    let m = read_json(file)?;
    // `m.description` on null throws in JS (→ null); other non-objects just have no fields.
    if m.is_null() {
        return None;
    }
    let g = |k: &str| m.as_object().and_then(|o| o.get(k));
    Some(AgentMeta {
        description: short_or_empty(g("description"), NAME_MAX),
        agent_type: short_or_empty(g("agentType"), 30),
        tool_use_id: g("toolUseId").and_then(Value::as_str).map(str::to_string),
        finished: g("finished") == Some(&Value::Bool(true)),
        phase: short_if_string(g("workflowPhase"), 24),
        batch: short(batch, 24),
    })
}

/// `workflowDirs(subagentsDir)`: newest first, at most WF_DIRS_MAX.
pub fn workflow_dirs(subagents_dir: &Path) -> Vec<WorkflowDir> {
    let root = subagents_dir.join("workflows");
    let mut out = Vec::new();
    for d in safe_readdir(&root) {
        if !d.starts_with("wf_") {
            continue;
        }
        let full = root.join(&d);
        let Ok(st) = std::fs::metadata(&full) else { continue };
        if st.is_dir() {
            out.push(WorkflowDir { name: d, dir: full, m: mtime_ms(&st) });
        }
    }
    // stable, as Array.prototype.sort
    out.sort_by(|a, b| b.m.partial_cmp(&a.m).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(WF_DIRS_MAX);
    out
}

/// `findAgentMeta(projectDir, sid, aid)`: plain path first, then workflow runs.
pub fn find_agent_meta(project_dir: &Path, sid: &str, aid: &str) -> Option<AgentMeta> {
    if project_dir.as_os_str().is_empty() || !safe_id(sid) || !safe_id(aid) {
        return None;
    }
    let sub = project_dir.join(sid).join("subagents");
    let name = format!("agent-{aid}.meta.json");
    let plain = sub.join(&name);
    if plain.exists() {
        return read_agent_meta(&plain, "");
    }
    for w in workflow_dirs(&sub) {
        let f = w.dir.join(&name);
        if f.exists() {
            return read_agent_meta(&f, &w.name);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_ids() {
        assert!(safe_id("a1-b_C"));
        assert!(!safe_id(""));
        assert!(!safe_id("../x"));
        assert!(!safe_id(&"a".repeat(129)));
    }
}
