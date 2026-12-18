//! Transcript reading (owner: files). Port of lib/transcript.mjs: parser, Follower,
//! TranscriptTailer (position / resume), readTailObjects, readLatestUsage, latestProject.
//!
//! Divergence (accepted): Node decodes each read chunk on its own; Rust buffers bytes and decodes whole lines.

use crate::clock::SharedClock;
use crate::event::TailPos;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Stateful parser for one transcript file (`createParser({sid, aid, now})`).
pub struct Parser {
    pub sid: String,
    pub aid: String,
    clock: SharedClock,
}

impl Parser {
    pub fn new(sid: &str, aid: &str, clock: SharedClock) -> Self {
        Self { sid: sid.into(), aid: aid.into(), clock }
    }
    /// `parse(j)` → raw lab events.
    pub fn parse(&mut self, j: &Value) -> Vec<Value> {
        let _ = (j, self.clock.now_ms());
        Vec::new()
    }
}

/// `parseJsonl(text, opts)`.
pub fn parse_jsonl(text: &str, sid: &str, aid: &str, clock: SharedClock) -> Vec<Value> {
    let mut p = Parser::new(sid, aid, clock);
    let mut out = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(j) = serde_json::from_str::<Value>(line) {
            out.extend(p.parse(&j));
        }
    }
    out
}

/// `readTailObjects(file, bytes = 256 KiB)` → (complete JSON objects, file size).
pub fn read_tail_objects(file: &Path, bytes: u64) -> (Vec<Value>, u64) {
    let _ = (file, bytes);
    (Vec::new(), 0)
}

/// `readLatestUsage()` result.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Usage {
    pub ctx: f64,
    pub model: Option<String>,
    pub branch: Option<String>,
    /// basename of the session cwd
    pub cwd: Option<String>,
}

/// `readLatestUsage(file)`: None unless the path ends in .jsonl and has an assistant usage record.
pub fn read_latest_usage(file: &Path) -> Option<Usage> {
    let _ = file;
    None
}

/// `defaultProjectsRoot()` = ~/.claude/projects.
pub fn default_projects_root() -> PathBuf {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default();
    PathBuf::from(home).join(".claude").join("projects")
}

/// `latestProject(root)`: most recently modified project folder name.
pub fn latest_project(root: &Path) -> Option<String> {
    let _ = root;
    None
}

/// `follower.committed()` / one entry of `position().mains`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FilePos {
    pub pos: f64,
    pub skip: bool,
}

/// Follows one growing file from an offset; complete JSON lines go to `on_obj`.
#[derive(Debug)]
pub struct Follower {
    pub file: PathBuf,
    pub pos: u64,
    pub buf: Vec<u8>,
    pub last_grow: f64,
    pub skip_first: bool,
}

impl Follower {
    pub fn new(file: PathBuf, offset: u64, now: f64) -> Self {
        Self { file, pos: offset, buf: Vec::new(), last_grow: now, skip_first: offset > 0 }
    }
    /// Where the next complete line starts.
    pub fn committed(&self) -> FilePos {
        FilePos { pos: (self.pos - self.buf.len() as u64) as f64, skip: self.skip_first }
    }
    /// Read appended bytes (at most 8 MiB per call); truncation restarts from 0.
    pub fn poll(&mut self, now: f64, on_obj: &mut dyn FnMut(Value)) {
        let _ = (now, on_obj);
    }
}

/// TranscriptTailer options (JS defaults in [`TailerOpts::default`]).
#[derive(Clone, Debug, PartialEq)]
pub struct TailerOpts {
    pub active_window_ms: f64,
    pub backlog_bytes: u64,
    pub poll_ms: f64,
    pub agent_idle_ms: f64,
}

impl Default for TailerOpts {
    fn default() -> Self {
        Self { active_window_ms: 30.0 * 60e3, backlog_bytes: 384 * 1024, poll_ms: 600.0, agent_idle_ms: 15.0 * 60e3 }
    }
}

/// Batch sink: backlog first (sorted by ts), then live batches.
pub type Emit = Box<dyn FnMut(Vec<Value>) + Send>;

/// Tails a project folder. The owner (server actor) calls [`Tailer::poll_all`] every `opts.poll_ms`.
pub struct Tailer {
    pub project_dir: PathBuf,
    pub opts: TailerOpts,
    clock: SharedClock,
    emit: Emit,
    stopped: bool,
}

impl Tailer {
    pub fn new(project_dir: PathBuf, opts: TailerOpts, clock: SharedClock, emit: Emit) -> Self {
        Self { project_dir, opts, clock, emit, stopped: false }
    }
    /// `start({resume})`: scan, emit the backlog (or carry on from `resume` without replay).
    pub fn start(&mut self, resume: Option<&TailPos>) {
        let _ = (resume, self.clock.now_ms());
        self.stopped = false;
    }
    /// One poll tick (`pollAll()`): emits whatever new events were found.
    pub fn poll_all(&mut self) {
        if self.stopped {
            return;
        }
        let batch: Vec<Value> = Vec::new();
        if !batch.is_empty() {
            (self.emit)(batch);
        }
    }
    /// `position()`: read positions for a later `start(resume)`.
    pub fn position(&self) -> TailPos {
        TailPos::default()
    }
    /// `stop()`: later `poll_all` calls do nothing.
    pub fn stop(&mut self) {
        self.stopped = true;
    }
}
