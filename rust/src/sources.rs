//! server.mjs's file-driven event producers (owner: files): backfill, sync, sweep, labAgents.
//! Pure over (state, transcripts, caches, now): they return raw events; the server publishes them.

use crate::state::State;
use crate::workflow::JournalCache;
use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const MAX_SESSIONS: usize = 12;
/// Sessions whose main transcript changed this recently are backfilled.
pub const BACKFILL_WINDOW_MS: f64 = 30.0 * 60.0 * 1000.0;
pub const AGENT_IDLE_MS: f64 = 20.0 * 60.0 * 1000.0;
/// `synced` is cleared past this size.
pub const SYNCED_MAX: usize = 200;

/// sid → transcript path (insertion ordered, as the JS Map).
pub type Transcripts = IndexMap<String, PathBuf>;

/// `sync(now)`: start on-disk sub-agents the lab does not know, stop the finished ones.
/// Returns events sorted by ts (stable). `synced` = sessions whose plain agents were backfilled once.
pub fn sync(
    state: &State,
    transcripts: &Transcripts,
    synced: &mut IndexSet<String>,
    journals: &mut JournalCache,
    idle_ms: f64,
    now: f64,
) -> Vec<Value> {
    let _ = (state, transcripts, synced, journals, idle_ms, now);
    Vec::new()
}

/// `sweep(now)`: agent_stop for agents finished on disk or idle for `idle_ms`.
pub fn sweep(
    state: &State,
    transcripts: &Transcripts,
    journals: &mut JournalCache,
    idle_ms: f64,
    now: f64,
) -> Vec<Value> {
    let _ = (state, transcripts, journals, idle_ms, now);
    Vec::new()
}

/// `backfill(now, skipProject)` first half: usage events for recent sessions (fills `transcripts`).
/// The server publishes the result, then calls [`sync`] with the same `now`.
pub fn backfill(
    projects_root: &Path,
    skip_project: Option<&str>,
    state: &State,
    transcripts: &mut Transcripts,
    now: f64,
) -> Vec<Value> {
    let _ = (projects_root, skip_project, state, transcripts, now);
    Vec::new()
}

/// `labAgents(state)`: agents in the shape the process linker wants.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LabAgent {
    pub sid: String,
    pub aid: String,
    pub tool: String,
    pub station: String,
    pub status: String,
    /// `a.toolAt || a.since`
    pub since: f64,
    pub summary: String,
}

pub fn lab_agents(state: &State) -> Vec<LabAgent> {
    let _ = state;
    Vec::new()
}
