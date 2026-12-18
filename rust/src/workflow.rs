//! Sub-agent liveness from Claude Code's files (owner: files). Port of lib/workflow.mjs. Read-only.

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const JOURNAL_MAX_FILES: usize = 200;

/// `{label, phase}` of a `started` journal record.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Started {
    pub label: String,
    pub phase: String,
}

/// One journal file's incremental read state.
#[derive(Clone, Debug, Default)]
pub struct JournalRec {
    pub pos: u64,
    /// bytes read but not yet a full line
    pub buf: Vec<u8>,
    pub started: IndexMap<String, Started>,
    pub results: IndexSet<String>,
}

/// `JournalCache`: only appended bytes are read per call; at most JOURNAL_MAX_FILES (oldest dropped).
/// Also holds the `runEnded` cache (module-level `runCache` in JS).
#[derive(Debug, Default)]
pub struct JournalCache {
    pub files: IndexMap<PathBuf, JournalRec>,
    /// run json path → (mtimeMs, size, ended)
    pub runs: IndexMap<PathBuf, (f64, u64, bool)>,
}

impl JournalCache {
    pub fn new() -> Self {
        Self::default()
    }
    /// `read(file)`.
    pub fn read(&mut self, file: &Path) -> &JournalRec {
        self.files.entry(file.to_path_buf()).or_default()
    }
    /// `runEnded(sessionDir, run)`: `<sessionDir>/workflows/<run>.json` exists with a final status.
    pub fn run_ended(&mut self, session_dir: &Path, run: &str) -> bool {
        let _ = (session_dir, run);
        false
    }
}

/// `transcriptEnded(file, {endTurn, bytes = 96 KiB})`.
pub fn transcript_ended(file: &Path, end_turn: bool, bytes: u64) -> bool {
    let _ = (file, end_turn, bytes);
    false
}

/// Default `bytes` for [`transcript_ended`].
pub const TRANSCRIPT_END_BYTES: u64 = 96 * 1024;

/// `isEndRecord(j, endTurn)`.
pub fn is_end_record(j: &Value, end_turn: bool) -> bool {
    let _ = (j, end_turn);
    false
}

/// A sub-agent transcript found on disk (`sessionAgents` record).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AgentRec {
    pub aid: String,
    pub file: PathBuf,
    pub meta_file: PathBuf,
    /// workflow run folder name, '' for plain sub-agents
    pub run: String,
    pub mtime: f64,
    /// `birthtimeMs || mtimeMs`
    pub birth: f64,
    pub done: bool,
    pub stale: bool,
}

/// `sessionAgents(projectDir, sid, {journals, idleMs, now, plain})`.
pub fn session_agents(
    project_dir: &Path,
    sid: &str,
    journals: &mut JournalCache,
    idle_ms: f64,
    now: f64,
    plain: bool,
) -> Vec<AgentRec> {
    let _ = (project_dir, sid, journals, idle_ms, now, plain);
    Vec::new()
}

/// `startEvent(sid, rec, ts)` → raw `agent_start` event (goes through sanitize when published).
pub fn start_event(sid: &str, rec: &AgentRec, ts: f64) -> Value {
    serde_json::json!({ "ts": ts, "sid": sid, "aid": rec.aid, "type": "agent_start" })
}

/// `agentFinished(projectDir, sid, aid, {journals})` (false when unknown).
pub fn agent_finished(project_dir: &Path, sid: &str, aid: &str, journals: &mut JournalCache) -> bool {
    let _ = (project_dir, sid, aid, journals);
    false
}

/// `recentSessions()` entry.
#[derive(Clone, Debug, PartialEq)]
pub struct RecentSession {
    pub sid: String,
    pub file: PathBuf,
    pub mtime: f64,
}

/// `recentSessions(projectDir, windowMs, now)`: newest first.
pub fn recent_sessions(project_dir: &Path, window_ms: f64, now: f64) -> Vec<RecentSession> {
    let _ = (project_dir, window_ms, now);
    Vec::new()
}
