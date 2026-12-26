//! Sub-agent liveness from Claude Code's files (owner: files). Port of lib/workflow.mjs. Read-only.
//!
//! Workflow runs: `<project>/<sid>/subagents/workflows/wf_<run>/journal.jsonl`
//! (`{"type":"started","agentId",...}` ... `{"type":"result","agentId",...}`) and
//! `<project>/<sid>/workflows/wf_<run>.json` (written when the run ends). A stopped run can be
//! resumed under the same id: the old run file stays until the run ends again.
//! The run's script is `<project>/<sid>/workflows/scripts/<name>-wf_<run>.js`, there from the start: its
//! file name gives the run a name, `meta.phases` its steps before they have an agent.
//! Transcripts: a finished sub-agent's last real record is a tool_result with `"toolEndsTurn": true`;
//! older plain sub-agents end with an `end_turn` reply.

use crate::js::{birthtime_ms, mtime_ms};
use crate::meta::{read_agent_meta, read_json, safe_id, safe_readdir, short_if_string, workflow_dirs};
use crate::redact::{short, NAME_MAX};
use indexmap::{IndexMap, IndexSet};
use serde_json::{Map, Value};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub const JOURNAL_MAX_FILES: usize = 200;
const RUN_CACHE_MAX: usize = 500;
/// `meta` is the first statement of a script.
const SCRIPT_HEAD_BYTES: u64 = 64 * 1024;
const PHASES_MAX: usize = 24;
/// The last records of a stopped agent land about 0.1 s after the run file. An agent that writes
/// later than this belongs to a resumed run.
const RUN_LATE_WRITE_MS: f64 = 2000.0;
/// Most bytes read from a growing file per call (8 MiB, as the JS readers).
pub(crate) const READ_CHUNK_MAX: u64 = 8 * 1024 * 1024;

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
    pub failed: IndexSet<String>,
}

/// The run file `<sessionDir>/workflows/<run>.json` (default: there is none).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RunFile {
    pub mtime: f64,
    pub size: u64,
    /// `""`, `running`, or how the run ended: `done` / `failed` / `stopped`
    pub state: &'static str,
    /// `workflowName`
    pub name: String,
}

impl RunFile {
    fn is_final(&self) -> bool {
        !matches!(self.state, "" | "running")
    }

    /// Was the run resumed after its file was written? (`mtime`: last write of one of its transcripts.)
    fn is_resumed(&self, mtime: f64) -> bool {
        self.is_final() && mtime > self.mtime + RUN_LATE_WRITE_MS
    }
}

/// `JournalCache`: only appended bytes are read per call; at most JOURNAL_MAX_FILES (oldest dropped).
/// Also holds the `runEnded` cache (module-level `runCache` in JS).
#[derive(Debug, Default)]
pub struct JournalCache {
    pub files: IndexMap<PathBuf, JournalRec>,
    /// run json path → its state
    pub runs: IndexMap<PathBuf, RunFile>,
}

/// Read `[pos, pos + min(size - pos, 8 MiB))` of `file`. None on any error.
pub(crate) fn read_from(file: &Path, pos: u64, size: u64) -> Option<Vec<u8>> {
    let len = (size - pos).min(READ_CHUNK_MAX);
    let mut f = File::open(file).ok()?;
    f.seek(SeekFrom::Start(pos)).ok()?;
    let mut b = Vec::with_capacity(len as usize);
    f.take(len).read_to_end(&mut b).ok()?;
    Some(b)
}

/// Split `buf` into complete lines (`buf.split('\n')`, last piece kept in `buf`).
pub(crate) fn take_lines(buf: &mut Vec<u8>) -> Vec<Vec<u8>> {
    let mut lines: Vec<Vec<u8>> = buf.split(|&c| c == b'\n').map(<[u8]>::to_vec).collect();
    *buf = lines.pop().unwrap_or_default();
    lines
}

/// `if (!l.trim()) continue; JSON.parse(l)` on one raw line.
pub(crate) fn parse_line(l: &[u8]) -> Option<Value> {
    let s = String::from_utf8_lossy(l);
    if s.trim().is_empty() {
        return None;
    }
    crate::js::parse_json(&s).ok()
}

/// `j.k` when `j` is an object.
pub(crate) fn field<'a>(j: &'a Value, k: &str) -> Option<&'a Value> {
    j.as_object().and_then(|o| o.get(k))
}

impl JournalCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// `read(file)`.
    pub fn read(&mut self, file: &Path) -> &JournalRec {
        let st = std::fs::metadata(file).ok();
        let size = st.as_ref().map(|m| m.len());
        let reset = match self.files.get(file) {
            None => true,
            Some(rec) => size.is_some_and(|s| s < rec.pos),
        };
        if reset {
            self.files.insert(file.to_path_buf(), JournalRec::default());
            if self.files.len() > JOURNAL_MAX_FILES {
                self.files.shift_remove_index(0);
            }
        }
        let rec = self.files.get_mut(file).expect("journal record");
        let Some(size) = size else { return rec };
        if size == rec.pos {
            return rec;
        }
        let Some(b) = read_from(file, rec.pos, size) else { return rec };
        rec.pos += b.len() as u64;
        rec.buf.extend_from_slice(&b);
        for l in take_lines(&mut rec.buf) {
            let Some(j) = parse_line(&l) else { continue };
            let Some(aid) = field(&j, "agentId").and_then(Value::as_str) else { continue };
            if !safe_id(aid) {
                continue;
            }
            match field(&j, "type").and_then(Value::as_str) {
                Some("started") => {
                    let s = Started {
                        label: short_if_string(field(&j, "label"), NAME_MAX),
                        phase: short_if_string(field(&j, "phase"), 24),
                    };
                    rec.results.shift_remove(aid);
                    rec.failed.shift_remove(aid);
                    rec.started.insert(aid.to_string(), s);
                }
                Some("result") => {
                    rec.results.insert(aid.to_string());
                    if j["ok"] == false || j["status"] == "failed" || j["isError"] == true {
                        rec.failed.insert(aid.to_string());
                    }
                }
                _ => {}
            }
        }
        rec
    }

    /// `runEnded(sessionDir, run, mtime)`: `<sessionDir>/workflows/<run>.json` exists with a final status.
    /// `mtime`: last write of the agent asked about (NaN when unknown). The file does not end an agent
    /// of a resumed run.
    pub fn run_ended(&mut self, session_dir: &Path, run: &str, mtime: f64) -> bool {
        let r = self.run_file(session_dir, run);
        r.is_final() && !r.is_resumed(mtime)
    }

    /// `runName(sessionDir, run)`: the name the script of a workflow run gave itself, from the run file,
    /// before that from the file name of the script. Empty when unknown.
    pub fn run_name(&mut self, session_dir: &Path, run: &str) -> String {
        let mut name = self.run_file(session_dir, run).name;
        if name.is_empty() {
            name = script_file(session_dir, run);
            name.truncate(name.len().saturating_sub(run.len() + 4)); // `-<run>.js`
        }
        short(&name, 48)
    }

    fn run_file(&mut self, session_dir: &Path, run: &str) -> RunFile {
        if !safe_id(run) {
            return RunFile::default();
        }
        let f = session_dir.join("workflows").join(format!("{run}.json"));
        let Ok(st) = std::fs::metadata(&f) else { return RunFile::default() };
        let (mtime, size) = (mtime_ms(&st), st.len());
        if let Some(r) = self.runs.get(&f).filter(|r| r.mtime == mtime && r.size == size) {
            return r.clone();
        }
        let j = read_json(&f);
        let name = j.as_ref().and_then(|j| field(j, "workflowName")).and_then(Value::as_str).unwrap_or_default();
        let state = match &j {
            Some(j) => {
                let s = field(j, "status").and_then(Value::as_str).map(str::to_lowercase).unwrap_or_default();
                match s.as_str() {
                    "" => "",
                    "running" | "pending" | "started" | "queued" => "running",
                    "failed" | "error" => "failed",
                    "stopped" | "killed" | "aborted" | "canceled" | "cancelled" | "interrupted" => "stopped",
                    _ => "done",
                }
            }
            None => "",
        };
        let r = RunFile { mtime, size, state, name: name.to_string() };
        self.runs.insert(f, r.clone());
        if self.runs.len() > RUN_CACHE_MAX {
            self.runs.shift_remove_index(0);
        }
        r
    }
}

/// File name of the script of a run. Empty when it has none (a script launched again under a new run id).
fn script_file(session_dir: &Path, run: &str) -> String {
    let end = format!("-{run}.js");
    let files = safe_readdir(&session_dir.join("workflows").join("scripts"));
    files.into_iter().find(|f| f.ends_with(&end)).unwrap_or_default()
}

/// `runPhases(sessionDir, run)`: the steps the script of a workflow run declares, in their order. Empty
/// when unknown.
pub fn run_phases(session_dir: &Path, run: &str) -> Vec<String> {
    let name = script_file(session_dir, run);
    if name.is_empty() {
        return Vec::new();
    }
    let file = session_dir.join("workflows").join("scripts").join(name);
    let head = read_from(&file, 0, SCRIPT_HEAD_BYTES).unwrap_or_default();
    let titles = script_phases(&String::from_utf8_lossy(&head));
    let unique: IndexSet<String> = titles.iter().map(|p| short(p, 24)).filter(|p| !p.is_empty()).collect();
    unique.into_iter().take(PHASES_MAX).collect()
}

/// `scriptPhases(src)`: titles of `phases` in the `meta` of a workflow script. `meta` has to be a plain
/// literal, so this only walks its strings, keys and brackets: the script is never run.
pub fn script_phases(src: &str) -> Vec<String> {
    let (mut out, mut open) = (Vec::new(), Vec::new()); // open: for each bracket, the key it is the value of
    let (mut key, mut word) = (String::new(), String::new());
    let meta = src.match_indices("const meta").find_map(|(i, m)| {
        let s = src[i + m.len()..].trim_start().strip_prefix('=')?.trim_start();
        s.starts_with('{').then_some(s)
    });
    let mut it = meta.unwrap_or_default().chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '/' if matches!(it.peek(), Some('/' | '*')) => {
                let line = it.next() == Some('/');
                let mut prev = ' ';
                let mut ends = |c| line && c == '\n' || !line && std::mem::replace(&mut prev, c) == '*' && c == '/';
                if !it.any(&mut ends) {
                    break;
                }
            }
            '"' | '\'' | '`' => {
                word.clear();
                while let Some(d) = it.next().filter(|&d| d != c) {
                    word.extend(if d == '\\' { it.next() } else { Some(d) });
                }
                if key == "title" && open.len() == 3 && open[1] == "phases" {
                    out.push(word.clone());
                }
            }
            ':' => key = std::mem::take(&mut word),
            '{' | '[' => {
                open.push(std::mem::take(&mut key));
                word.clear();
            }
            ',' | '}' | ']' => {
                key.clear();
                word.clear();
                if c != ',' && open.pop().is_some() && open.is_empty() {
                    break;
                }
            }
            _ if c.is_ascii_alphanumeric() || c == '_' || c == '$' => word.push(c),
            _ => {}
        }
    }
    out
}

/// Read the last `bytes` of a file: (text, start offset).
pub(crate) fn read_tail_text(file: &Path, bytes: u64) -> Option<(String, u64, u64)> {
    let mut f = File::open(file).ok()?;
    let size = f.metadata().ok()?.len();
    let start = size.saturating_sub(bytes);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut b = Vec::with_capacity((size - start) as usize);
    (&mut f).take(size - start).read_to_end(&mut b).ok()?;
    Some((String::from_utf8_lossy(&b).into_owned(), start, size))
}

/// `transcriptEnded(file, {endTurn, bytes = 96 KiB})`.
pub fn transcript_ended(file: &Path, end_turn: bool, bytes: u64) -> bool {
    let Some((text, start, _)) = read_tail_text(file, bytes) else { return false };
    let mut lines: Vec<&str> = text.split('\n').collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    for l in lines.iter().rev() {
        if l.trim().is_empty() {
            continue;
        }
        let Ok(j) = crate::js::parse_json(l) else { continue };
        let t = field(&j, "type").and_then(Value::as_str);
        if t != Some("user") && t != Some("assistant") {
            continue;
        }
        return end_record(&j, end_turn) == Some(true);
    }
    false
}

/// Default `bytes` for [`transcript_ended`].
pub const TRANSCRIPT_END_BYTES: u64 = 96 * 1024;

/// `isEndRecord(j, endTurn)` with the JS tri-state: Some(true) / Some(false) for user / assistant
/// records, None for every other record.
pub fn end_record(j: &Value, end_turn: bool) -> Option<bool> {
    let o = j.as_object()?;
    match o.get("type").and_then(Value::as_str) {
        Some("user") => Some(o.get("toolEndsTurn") == Some(&Value::Bool(true))),
        Some("assistant") => {
            if !end_turn {
                return Some(false);
            }
            let m = o.get("message");
            let content = m.and_then(|m| field(m, "content")).and_then(Value::as_array);
            let has_tool =
                content.is_some_and(|c| c.iter().any(|b| field(b, "type").and_then(Value::as_str) == Some("tool_use")));
            let stop = m.and_then(|m| field(m, "stop_reason")).and_then(Value::as_str);
            Some(stop == Some("end_turn") && !has_tool)
        }
        _ => None,
    }
}

/// `isEndRecord(j, endTurn) === true`.
pub fn is_end_record(j: &Value, end_turn: bool) -> bool {
    end_record(j, end_turn) == Some(true)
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
    pub failed: bool,
    /// state of the agent's workflow run: what its run file says, `running` before there is one and again
    /// once a stopped run was resumed. `stopped` when it was left without a run file (all agents stale).
    pub run_state: &'static str,
    pub started: Option<Started>,
}

/// `/^agent-([\w-]{1,128})\.jsonl$/` (max = 128) or `/^agent-([\w-]+)\.jsonl$/` (max = usize::MAX).
pub(crate) fn agent_file_id(f: &str, max: usize) -> Option<&str> {
    let id = f.strip_prefix("agent-")?.strip_suffix(".jsonl")?;
    let ok =
        !id.is_empty() && id.len() <= max && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    ok.then_some(id)
}

/// `st.birthtimeMs || st.mtimeMs`.
pub(crate) fn birth_or_mtime(st: &std::fs::Metadata) -> f64 {
    let b = birthtime_ms(st);
    if b != 0.0 && !b.is_nan() {
        b
    } else {
        mtime_ms(st)
    }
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
    if !safe_id(sid) {
        return Vec::new();
    }
    let session_dir = project_dir.join(sid);
    let sub = session_dir.join("subagents");
    let mut out = Vec::new();
    let look = |out: &mut Vec<AgentRec>, dir: &Path, run: &str, journal: Option<&JournalRec>, run_file: RunFile| {
        let from = out.len();
        for f in safe_readdir(dir) {
            let Some(aid) = agent_file_id(&f, 128) else { continue };
            let file = dir.join(&f);
            let Ok(st) = std::fs::metadata(&file) else { continue };
            let meta_file = dir.join(format!("agent-{aid}.meta.json"));
            let mtime = mtime_ms(&st);
            let mut rec = AgentRec {
                aid: aid.to_string(),
                file,
                meta_file,
                run: run.to_string(),
                mtime,
                birth: birth_or_mtime(&st),
                done: false,
                stale: now - mtime > idle_ms,
                run_state: "",
                failed: journal.is_some_and(|j| j.failed.contains(aid)),
                started: journal.and_then(|j| j.started.get(aid).cloned()),
            };
            let run_ended = run_file.is_final() && !run_file.is_resumed(mtime);
            if !run.is_empty() && (run_ended || journal.is_some_and(|j| j.results.contains(aid))) {
                rec.done = true;
            } else if !rec.stale {
                let meta = read_agent_meta(&rec.meta_file, run);
                if meta.is_some_and(|m| m.finished) || transcript_ended(&rec.file, run.is_empty(), TRANSCRIPT_END_BYTES)
                {
                    rec.done = true;
                }
            }
            out.push(rec);
        }
        if run.is_empty() {
            return;
        }
        let run_state = match run_file.state {
            _ if out[from..].iter().any(|r| run_file.is_resumed(r.mtime)) => "running",
            "" if out[from..].iter().all(|r| r.stale) => "stopped",
            "" => "running",
            state => state,
        };
        out[from..].iter_mut().for_each(|r| r.run_state = run_state);
    };
    if plain {
        look(&mut out, &sub, "", None, RunFile::default());
    }
    for w in workflow_dirs(&sub) {
        let run_file = journals.run_file(&session_dir, &w.name);
        let jr = journals.read(&w.dir.join("journal.jsonl"));
        look(&mut out, &w.dir, &w.name, Some(jr), run_file);
    }
    out
}

/// Raw `agent_start` for a sub-agent found on disk (`startEvent` / the tailer's `agentStart`).
/// Undefined fields are left out.
pub(crate) fn agent_start_value(sid: &str, aid: &str, meta_file: &Path, run: &str, ts: f64) -> Value {
    let meta = read_agent_meta(meta_file, run).unwrap_or_default();
    let mut o = Map::new();
    o.insert("ts".into(), num_value(ts));
    o.insert("sid".into(), sid.into());
    o.insert("aid".into(), aid.into());
    o.insert("type".into(), "agent_start".into());
    if !meta.description.is_empty() {
        o.insert("label".into(), meta.description.into());
    }
    if !meta.agent_type.is_empty() {
        o.insert("agentType".into(), meta.agent_type.into());
    }
    if let Some(t) = meta.tool_use_id {
        o.insert("parentToolUseId".into(), t.into());
    }
    if !meta.phase.is_empty() {
        o.insert("phase".into(), meta.phase.into());
    }
    if !run.is_empty() {
        o.insert("batch".into(), short(run, 24).into());
    }
    Value::Object(o)
}

/// A JS number as a JSON value (NaN / ±Infinity become null, as JSON.stringify does).
pub(crate) fn num_value(x: f64) -> Value {
    serde_json::Number::from_f64(x).map_or(Value::Null, Value::Number)
}

/// `startEvent(sid, rec, ts)` → raw `agent_start` event (goes through sanitize when published).
pub fn start_event(sid: &str, rec: &AgentRec, ts: f64) -> Value {
    let mut e = agent_start_value(sid, &rec.aid, &rec.meta_file, &rec.run, ts);
    if let Some(m) = &rec.started {
        if e.get("label").is_none() && !m.label.is_empty() {
            e["label"] = m.label.clone().into();
        }
        if e.get("phase").is_none() && !m.phase.is_empty() {
            e["phase"] = m.phase.clone().into();
        }
    }
    e
}

/// `lastWrite(projectDir, sid, aid)`: when the sub-agent last wrote to its transcript (0 when unknown).
pub fn last_write(project_dir: &Path, sid: &str, aid: &str) -> f64 {
    if project_dir.as_os_str().is_empty() || !safe_id(sid) || !safe_id(aid) {
        return 0.0;
    }
    let sub = project_dir.join(sid).join("subagents");
    let runs = workflow_dirs(&sub).into_iter().map(|w| w.dir);
    std::iter::once(sub)
        .chain(runs)
        .find_map(|d| std::fs::metadata(d.join(format!("agent-{aid}.jsonl"))).ok())
        .map_or(0.0, |st| mtime_ms(&st))
}

/// `agentFinished(projectDir, sid, aid, {journals})` (false when unknown).
pub fn agent_finished(project_dir: &Path, sid: &str, aid: &str, journals: &mut JournalCache) -> bool {
    if project_dir.as_os_str().is_empty() || !safe_id(sid) || !safe_id(aid) {
        return false;
    }
    let session_dir = project_dir.join(sid);
    let sub = session_dir.join("subagents");
    let name = format!("agent-{aid}");
    let (jsonl, meta) = (format!("{name}.jsonl"), format!("{name}.meta.json"));
    if sub.join(&jsonl).exists() || sub.join(&meta).exists() {
        let m = read_agent_meta(&sub.join(&meta), "");
        return m.is_some_and(|m| m.finished) || transcript_ended(&sub.join(&jsonl), true, TRANSCRIPT_END_BYTES);
    }
    for w in workflow_dirs(&sub) {
        if !w.dir.join(&jsonl).exists() && !w.dir.join(&meta).exists() {
            continue;
        }
        let mtime = std::fs::metadata(w.dir.join(&jsonl)).map_or(f64::NAN, |st| mtime_ms(&st));
        if journals.run_ended(&session_dir, &w.name, mtime) {
            return true;
        }
        if journals.read(&w.dir.join("journal.jsonl")).results.contains(aid) {
            return true;
        }
        let m = read_agent_meta(&w.dir.join(&meta), &w.name);
        return m.is_some_and(|m| m.finished) || transcript_ended(&w.dir.join(&jsonl), false, TRANSCRIPT_END_BYTES);
    }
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
    let mut out = Vec::new();
    for f in safe_readdir(project_dir) {
        let Some(sid) = f.strip_suffix(".jsonl") else { continue };
        if !safe_id(sid) {
            continue;
        }
        let file = project_dir.join(&f);
        let Ok(st) = std::fs::metadata(&file) else { continue };
        let mtime = mtime_ms(&st);
        if now - mtime <= window_ms {
            out.push(RecentSession { sid: sid.to_string(), file, mtime });
        }
    }
    out.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal));
    out
}
