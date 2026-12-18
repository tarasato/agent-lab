//! Sub-agent meta lookup (owner: files). Port of lib/meta.mjs. Files are only read;
//! only short, redacted fields leave this module.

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

/// `readAgentMeta(file, batch = '')`: None when unreadable / not JSON.
pub fn read_agent_meta(file: &Path, batch: &str) -> Option<AgentMeta> {
    let _ = (file, batch);
    None
}

/// `workflowDirs(subagentsDir)`: newest first, at most WF_DIRS_MAX.
pub fn workflow_dirs(subagents_dir: &Path) -> Vec<WorkflowDir> {
    let _ = subagents_dir;
    Vec::new()
}

/// `findAgentMeta(projectDir, sid, aid)`: plain path first, then workflow runs.
pub fn find_agent_meta(project_dir: &Path, sid: &str, aid: &str) -> Option<AgentMeta> {
    let _ = (project_dir, sid, aid);
    None
}
