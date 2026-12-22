//! Agents that append one JSON record per line to a file per session.
//! A [`Format`] says where the files are and what a record means; the [`Watcher`] does the rest:
//! discovery, incremental reads, the backlog of a session already under way, and its end.

use super::{address, condense, ev, Source, LINGER_MS, STUCK_MS, WINDOW_MS};
use crate::js::mtime_ms;
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// Look for new files this often.
const DISCOVER_MS: f64 = 5_000.0;
/// A backlog longer than this is read from its first line and its tail.
const BACKLOG_MAX: u64 = 8 * 1024 * 1024;
const TAIL_BYTES: u64 = 2 * 1024 * 1024;
const HEAD_MAX: u64 = 4 * 1024 * 1024;
/// Read at most this much of one file per poll.
const READ_MAX: u64 = 8 * 1024 * 1024;
/// A single record longer than this is skipped.
const LINE_MAX: usize = 32 * 1024 * 1024;

/// What is known about one session file. `sid` stays empty until the format has recognised it.
#[derive(Clone, Debug, Default)]
pub struct Log {
    pub sid: String,
    /// `main`, or the sub-agent's id when the file belongs to one
    pub aid: String,
    /// full path, server-side only
    pub cwd: String,
    pub model: String,
    pub effort: String,
    /// open tool calls: id → tool
    pub calls: IndexMap<String, super::Tool>,
    /// a step of the open call failed
    pub failed: bool,
    /// the session ends with its turn (headless runs)
    pub one_shot: bool,
    /// the last assistant message asked for no tool: the turn is over
    pub last_word: bool,
}

pub trait Format: Send {
    const KIND: &'static str;
    /// Every session file under the agent's home.
    fn files(&self, root: &Path) -> Vec<PathBuf>;
    /// One record → events, without `sid` / `agent` (an `aid` only when it is not the log's own).
    fn record(&self, log: &mut Log, rec: &Value, now: f64) -> Vec<Value>;
}

/// ISO `timestamp` of a record in ms, else `now`.
pub fn ts_of(rec: &Value, now: f64) -> f64 {
    let t = rec.get("timestamp").and_then(Value::as_str).map(crate::js::date_parse).unwrap_or(f64::NAN);
    if t.is_finite() {
        t.min(now)
    } else {
        now
    }
}

#[derive(Default)]
struct Tracked {
    pos: u64,
    /// bytes of a line that is still being written
    rest: Vec<u8>,
    log: Log,
    grew_at: f64,
    busy: bool,
    ended_at: Option<f64>,
    /// left the map (or never entered it): only growth brings it back
    closed: bool,
}

pub struct Watcher<F: Format> {
    fmt: F,
    root: PathBuf,
    files: IndexMap<PathBuf, Tracked>,
    looked_at: f64,
}

impl<F: Format> Watcher<F> {
    pub fn new(fmt: F, root: PathBuf) -> Self {
        Self { fmt, root, files: IndexMap::new(), looked_at: f64::NEG_INFINITY }
    }

    fn discover(&mut self, now: f64) {
        if now - self.looked_at < DISCOVER_MS {
            return;
        }
        self.looked_at = now;
        let list = self.fmt.files(&self.root);
        for f in &list {
            // fs::metadata, not the directory entry: Windows updates the latter only on close
            let fresh = || std::fs::metadata(f).is_ok_and(|m| m.is_file() && now - mtime_ms(&m) < WINDOW_MS);
            if !self.files.contains_key(f) && fresh() {
                self.files.insert(f.clone(), Tracked::default());
            }
        }
        let there: HashSet<&PathBuf> = list.iter().collect();
        self.files.retain(|f, t| !t.closed || there.contains(f));
    }
}

/// Bytes `from..from+max` of a file.
fn read_at(f: &Path, from: u64, max: u64) -> Option<Vec<u8>> {
    let mut h = std::fs::File::open(f).ok()?;
    h.seek(SeekFrom::Start(from)).ok()?;
    let mut buf = Vec::new();
    h.take(max).read_to_end(&mut buf).ok()?;
    Some(buf)
}

impl Tracked {
    /// Complete lines of `rest + bytes` → records.
    fn feed(&mut self, bytes: &[u8]) -> Vec<Value> {
        self.rest.extend_from_slice(bytes);
        let Some(end) = self.rest.iter().rposition(|b| *b == b'\n') else {
            if self.rest.len() > LINE_MAX {
                self.rest.clear();
            }
            return Vec::new();
        };
        let tail = self.rest.split_off(end + 1);
        let lines = std::mem::replace(&mut self.rest, tail);
        lines.split(|b| *b == b'\n').filter_map(|l| serde_json::from_slice(l).ok()).collect()
    }

    fn events<F: Format>(&mut self, fmt: &F, recs: &[Value], now: f64) -> Vec<Value> {
        let mut out = Vec::new();
        for r in recs {
            let mut evs = fmt.record(&mut self.log, r, now);
            let l = &self.log;
            if l.sid.is_empty() {
                continue;
            }
            address(&mut evs, &l.sid, if l.aid.is_empty() { "main" } else { &l.aid }, F::KIND, &l.cwd);
            out.extend(evs);
        }
        // where the file's own agent stands
        let own = if self.log.aid.is_empty() { "main" } else { self.log.aid.as_str() };
        for e in out.iter().filter(|e| e["aid"] == own) {
            match e["type"].as_str().unwrap_or("") {
                "stop" => self.busy = false,
                "session_end" | "agent_stop" => {
                    self.busy = false;
                    self.ended_at = Some(now);
                }
                "prompt" | "tool_start" | "think" | "wait" | "compact" => {
                    self.busy = true;
                    self.ended_at = None;
                }
                _ => {}
            }
        }
        out
    }

    /// First read of a file: the whole backlog, or its first line and its tail.
    fn attach<F: Format>(&mut self, fmt: &F, f: &Path, len: u64, now: f64, since: f64) -> Vec<Value> {
        *self = Tracked { grew_at: now, ..Default::default() };
        let mut recs = Vec::new();
        if len <= BACKLOG_MAX {
            let Some(b) = read_at(f, 0, len) else { return Vec::new() };
            recs.extend(self.feed(&b));
        } else {
            let Some(head) = read_at(f, 0, HEAD_MAX) else { return Vec::new() };
            if let Some(n) = head.iter().position(|b| *b == b'\n') {
                recs.extend(serde_json::from_slice(&head[..n]).ok());
            }
            let Some(tail) = read_at(f, len - TAIL_BYTES, TAIL_BYTES) else { return Vec::new() };
            let cut = tail.iter().position(|b| *b == b'\n').map_or(tail.len(), |n| n + 1);
            recs.extend(self.feed(&tail[cut..]));
        }
        self.pos = len;
        let events = self.events(fmt, &recs, now);
        // A short exec can start AND finish between discovery polls. Its timestamped
        // session header proves this is live work, even though this is our first read.
        let born = recs.first().and_then(|r| r["timestamp"].as_str()).map(crate::js::date_parse);
        if self.log.one_shot && since.is_finite() && born.is_some_and(|t| t > since && t <= now) {
            return events;
        }
        let evs = condense(events);
        self.closed = evs.is_empty() && self.ended_at.is_some();
        evs
    }
}

impl<F: Format> Source for Watcher<F> {
    fn poll(&mut self, now: f64) -> Vec<Value> {
        let since = self.looked_at;
        self.discover(now);
        let mut out = Vec::new();
        for (f, t) in &mut self.files {
            let Ok(m) = std::fs::metadata(f) else {
                if !t.closed {
                    t.closed = true;
                    out.extend(gone::<F>(&t.log, now));
                }
                continue;
            };
            let len = m.len();
            if len < t.pos || (len > t.pos && (t.closed || t.pos == 0)) {
                out.extend(t.attach(&self.fmt, f, len, now, since));
                continue;
            }
            if len > t.pos {
                if let Some(b) = read_at(f, t.pos, (len - t.pos).min(READ_MAX)) {
                    t.pos += b.len() as u64;
                    t.grew_at = now;
                    let recs = t.feed(&b);
                    out.extend(t.events(&self.fmt, &recs, now));
                }
                continue;
            }
            if t.closed {
                continue;
            }
            let quiet = now - t.grew_at;
            if t.ended_at.is_some_and(|e| now - e > LINGER_MS) || quiet > WINDOW_MS {
                t.closed = true;
                out.extend(gone::<F>(&t.log, now));
            } else if t.busy && quiet > STUCK_MS {
                t.busy = false;
                let mut e = [ev(now, if is_main(&t.log) { "stop" } else { "agent_stop" }, json!({ "silent": true }))];
                address(&mut e, &t.log.sid, if is_main(&t.log) { "main" } else { &t.log.aid }, F::KIND, "");
                out.extend(e);
            }
        }
        out
    }
}

fn is_main(l: &Log) -> bool {
    l.aid.is_empty() || l.aid == "main"
}

/// The session leaves the map (a sub-agent's own file ending changes nothing there).
fn gone<F: Format>(l: &Log, now: f64) -> Option<Value> {
    (is_main(l) && !l.sid.is_empty())
        .then(|| json!({ "ts": now, "sid": l.sid, "aid": "main", "type": "session_gone", "agent": F::KIND }))
}
