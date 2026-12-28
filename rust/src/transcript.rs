//! Transcript reading (owner: files). Port of lib/transcript.mjs: parser, Follower,
//! TranscriptTailer (position / resume), readTailObjects, readLatestUsage, latestProject.
//!
//! Transcripts live in `~/.claude/projects/<project>/<session>.jsonl`, sub-agents in
//! `<session>/subagents/agent-<id>.jsonl` (+ .meta.json), workflow sub-agents in
//! `<session>/subagents/workflows/wf_<runId>/agent-<id>.jsonl`. Files are only opened for reading.
//!
//! Divergence (accepted): Node decodes each read chunk on its own; Rust buffers bytes and decodes whole lines.
//! Every `Date.now()` of the JS goes through the [`SharedClock`].

use crate::clock::SharedClock;
use crate::event::TailPos;
use crate::js::{date_parse, js_string, mtime_ms, truthy};
use crate::mapping::{is_agent_tool, line_delta, prompt_source, push_refused, station_for, summarize, talk_info};
use crate::meta::{read_agent_meta, safe_readdir, short_or_empty, workflow_dirs};
use crate::repos::tool_paths;
use crate::workflow::{
    agent_file_id, agent_start_value, birth_or_mtime, end_record, field, num_value, parse_line, read_from,
    read_tail_text, take_lines, transcript_ended, JournalCache, TRANSCRIPT_END_BYTES,
};
use crate::xsession::markers_from_record;
use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const SEEN_MSG_MAX: usize = 5000;
/// Bytes of a sub-agent transcript replayed when it is first seen in the initial backlog.
const AGENT_BACKLOG_BYTES: u64 = 128 * 1024;
/// readLatestUsage / readTailObjects default window.
pub const TAIL_OBJECT_BYTES: u64 = 256 * 1024;

/// `path.basename(p)` (posix; on Windows `\` separates too).
pub fn js_basename(p: &str) -> String {
    let is_sep = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let t = p.trim_end_matches(is_sep);
    t.rsplit(is_sep).next().unwrap_or("").to_string()
}

/// `path.isAbsolute(p)` (posix; on Windows also `\\x` and `C:\\x` / `C:/x`).
fn is_absolute_path(p: &str) -> bool {
    if p.starts_with('/') {
        return true;
    }
    if cfg!(windows) {
        let b = p.as_bytes();
        return p.starts_with('\\')
            || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'/' || b[2] == b'\\'));
    }
    false
}

/// JS `a + b` on the values `(u.x || 0)` can hold (numbers, strings, true, objects).
#[derive(Clone, Debug)]
enum JsAdd {
    Num(f64),
    Str(String),
}

impl JsAdd {
    fn of(v: Option<&Value>) -> JsAdd {
        if !truthy(v) {
            return JsAdd::Num(0.0);
        }
        match v.unwrap() {
            Value::Number(n) => JsAdd::Num(n.as_f64().unwrap_or(f64::NAN)),
            Value::Bool(_) => JsAdd::Num(1.0),
            other => JsAdd::Str(js_string(other)),
        }
    }
    fn add(self, b: JsAdd) -> JsAdd {
        match (self, b) {
            (JsAdd::Num(x), JsAdd::Num(y)) => JsAdd::Num(x + y),
            (a, b) => JsAdd::Str(a.text() + &b.text()),
        }
    }
    fn text(&self) -> String {
        match self {
            JsAdd::Num(x) => crate::js::js_number(*x),
            JsAdd::Str(s) => s.clone(),
        }
    }
    fn value(self) -> Value {
        match self {
            JsAdd::Num(x) => num_value(x),
            JsAdd::Str(s) => Value::String(s),
        }
    }
}

/// `usageCtx(u)` = input + cache read + cache creation tokens (JS `+`, so strings concatenate).
fn usage_ctx(u: &Value) -> Value {
    JsAdd::of(field(u, "input_tokens"))
        .add(JsAdd::of(field(u, "cache_read_input_tokens")))
        .add(JsAdd::of(field(u, "cache_creation_input_tokens")))
        .value()
}

/// `u.x || 0` as a value.
fn or_zero(v: Option<&Value>) -> Value {
    if truthy(v) {
        v.unwrap().clone()
    } else {
        Value::from(0)
    }
}

/// Map key for a JS `Map` keyed by an arbitrary value (undefined ≠ "undefined", 1 ≠ "1").
fn id_key(v: Option<&Value>) -> String {
    match v {
        None => "\u{0}undefined".into(),
        Some(v) => crate::js::stringify(v),
    }
}

/// `textOf(content)`: a string, or the text blocks of a message.
fn text_of(c: Option<&Value>) -> String {
    match c {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .filter(|b| field(b, "type").and_then(Value::as_str) == Some("text"))
            .map(|b| match field(b, "text") {
                None | Some(Value::Null) => String::new(),
                Some(t) => js_string(t),
            })
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// `{tool, station, summary}` of a pending tool_use.
struct PendingTool {
    tool: String,
    station: Value,
    summary: Value,
}

/// Stateful parser for one transcript file (`createParser({sid, aid, now})`).
pub struct Parser {
    pub sid: String,
    pub aid: String,
    clock: SharedClock,
    seen_msg: IndexSet<String>,
    pending: HashMap<String, PendingTool>,
    /// newest record time: records without one (permission-mode) happened after it
    last_ts: f64,
    last_perm: Option<String>,
}

impl Parser {
    pub fn new(sid: &str, aid: &str, clock: SharedClock) -> Self {
        Self {
            sid: sid.into(),
            aid: aid.into(),
            clock,
            seen_msg: IndexSet::new(),
            pending: HashMap::new(),
            last_ts: 0.0,
            last_perm: None,
        }
    }

    /// `parse(j)` → raw lab events.
    pub fn parse(&mut self, j: &Value) -> Vec<Value> {
        let mut out = Vec::new();
        // `!j || typeof j !== 'object'`: arrays pass and simply have no fields
        if !(j.is_object() || j.is_array()) {
            return out;
        }
        let is_main = self.aid == "main";
        let g = |k: &str| field(j, k);
        if is_main && g("isSidechain") == Some(&Value::Bool(true)) {
            return out;
        }
        let now = self.clock.now_ms();
        if is_main && g("type").and_then(Value::as_str) == Some("permission-mode") {
            // bookkeeping record without a time, rewritten all the time: an event only when the mode changed
            let pm = crate::mapping::perm_mode(g("permissionMode"));
            if pm.is_some() && pm != self.last_perm {
                let ts = if self.last_ts != 0.0 { self.last_ts } else { now };
                out.push(serde_json::json!({ "ts": num_value(ts), "sid": self.sid, "aid": self.aid, "type": "usage", "perm": pm }));
                self.last_perm = pm;
            }
            return out;
        }
        let ts = match g("timestamp") {
            Some(t) if truthy(Some(t)) => {
                let x = date_parse(&js_string(t));
                if x.is_finite() {
                    x
                } else {
                    now
                }
            }
            _ => now,
        };
        if truthy(g("timestamp")) && ts > self.last_ts {
            self.last_ts = ts;
        }
        let mut base = Map::new();
        base.insert("ts".into(), num_value(ts));
        base.insert("sid".into(), self.sid.clone().into());
        base.insert("aid".into(), self.aid.clone().into());
        if truthy(g("cwd")) {
            base.insert("cwd".into(), js_basename(&js_string(g("cwd").unwrap())).into());
        }
        let with = |kind: &str| {
            let mut o = base.clone();
            o.insert("type".into(), kind.into());
            o
        };
        let typ = g("type").and_then(Value::as_str);
        let message = g("message").filter(|m| m.is_object() || m.is_array());

        if let (Some("assistant"), Some(m)) = (typ, message) {
            let content: &[Value] = field(m, "content").and_then(Value::as_array).map_or(&[], Vec::as_slice);
            let mut had_tool = false;
            for b in content {
                if !(b.is_object() || b.is_array()) {
                    continue;
                }
                match field(b, "type").and_then(Value::as_str) {
                    Some("tool_use") => {
                        had_tool = true;
                        let tool =
                            if truthy(field(b, "name")) { js_string(field(b, "name").unwrap()) } else { String::new() };
                        // `input = {}` default parameter: only undefined becomes {}
                        let empty = Value::Object(Map::new());
                        let input = field(b, "input").unwrap_or(&empty);
                        let mut ev = with("tool_start");
                        let station = station_for(&tool, input);
                        let summary = summarize(&tool, input);
                        ev.insert("tool".into(), tool.clone().into());
                        ev.insert("station".into(), station.clone().into());
                        ev.insert("summary".into(), summary.clone().into());
                        if let Some(id) = field(b, "id") {
                            ev.insert("toolUseId".into(), id.clone());
                        }
                        if is_agent_tool(&tool) {
                            ev.insert("spawnLabel".into(), summarize(&tool, input).into());
                            let st = field(input, "subagent_type");
                            if truthy(st) {
                                ev.insert("spawnType".into(), short_or_empty(st, 30).into());
                            }
                        }
                        if let Some(ld) = line_delta(&tool, input) {
                            if truthy(Some(&ld)) {
                                ev.insert("lines".into(), ld);
                            }
                        }
                        if let Some(Value::Object(talk)) = talk_info(&tool, input, &self.aid) {
                            for (k, v) in talk {
                                ev.insert(k, v);
                            }
                        }
                        // absolute paths for repo detection: server memory only, dropped by sanitize
                        let cwd = g("cwd").and_then(Value::as_str).unwrap_or("");
                        let paths = tool_paths(&tool, input, cwd);
                        if !paths.is_empty() {
                            ev.insert("_paths".into(), paths.into());
                        }
                        self.pending.insert(
                            id_key(field(b, "id")),
                            PendingTool { tool, station: station.into(), summary: summary.into() },
                        );
                        out.push(Value::Object(ev));
                    }
                    Some("thinking") | Some("text") => out.push(Value::Object(with("think"))),
                    _ => {}
                }
            }
            let usage = field(m, "usage");
            let mid = field(m, "id");
            if truthy(usage) && truthy(mid) && !self.seen_msg.contains(&id_key(mid)) {
                self.seen_msg.insert(id_key(mid));
                if self.seen_msg.len() > SEEN_MSG_MAX {
                    self.seen_msg.clear();
                }
                let u = usage.unwrap();
                let mut ev = with("usage");
                let mut tokens = Map::new();
                tokens.insert("ctx".into(), usage_ctx(u));
                tokens.insert("outDelta".into(), or_zero(field(u, "output_tokens")));
                ev.insert("tokens".into(), Value::Object(tokens));
                if let Some(model) = field(m, "model").filter(|v| v.is_string()) {
                    ev.insert("model".into(), model.clone());
                }
                if let Some(b) = g("gitBranch").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    ev.insert("branch".into(), b.into());
                }
                out.push(Value::Object(ev));
            }
            if is_main && !had_tool && field(m, "stop_reason").and_then(Value::as_str) == Some("end_turn") {
                out.push(Value::Object(with("stop")));
            }
            // messages to other sessions: unresolved markers (server memory only, resolved in publish())
            if had_tool {
                out.extend(markers_from_record(j, &self.sid, &self.aid, Some(ts), now));
            }
            return out;
        }

        if let (Some("user"), Some(m)) = (typ, message) {
            let c = field(m, "content");
            let arr = c.and_then(Value::as_array);
            let is_result = |b: &Value| field(b, "type").and_then(Value::as_str) == Some("tool_result");
            if let Some(arr) = arr.filter(|a| a.iter().any(is_result)) {
                for b in arr.iter().filter(|b| is_result(b)) {
                    let tid = field(b, "tool_use_id");
                    let p = self.pending.remove(&id_key(tid));
                    let mut ev = with("tool_end");
                    ev.insert("tool".into(), p.as_ref().map_or(String::new(), |p| p.tool.clone()).into());
                    if let Some(p) = &p {
                        ev.insert("station".into(), p.station.clone());
                    }
                    ev.insert("summary".into(), p.as_ref().map_or(Value::from(""), |p| p.summary.clone()));
                    let shipped = p.as_ref().is_some_and(|p| p.station == "rocket");
                    let failed = field(b, "is_error") == Some(&Value::Bool(true))
                        || (shipped && push_refused(&text_of(field(b, "content"))));
                    // no result yet when it goes on in the background
                    if failed || !truthy(g("toolUseResult").and_then(|r| field(r, "backgroundTaskId"))) {
                        ev.insert("ok".into(), (!failed).into());
                    }
                    if let Some(t) = tid {
                        ev.insert("toolUseId".into(), t.clone());
                    }
                    out.push(Value::Object(ev));
                }
                return out;
            }
            // inbound peer messages / hand-backs (origin fields + tag attributes only): markers for publish()
            out.extend(markers_from_record(j, &self.sid, &self.aid, Some(ts), now));
            if truthy(g("isMeta")) {
                return out;
            }
            let text = text_of(c);
            let mut ev;
            if is_main {
                ev = with("prompt");
                ev.insert("summary".into(), "".into());
                ev.insert("source".into(), prompt_source(&text).into());
                if let Some(cwd) = g("cwd").and_then(Value::as_str).filter(|c| is_absolute_path(c)) {
                    ev.insert("_paths".into(), vec![cwd.to_string()].into());
                }
                if let Some(pm) = crate::mapping::perm_mode(g("permissionMode")) {
                    ev.insert("perm".into(), pm.clone().into());
                    self.last_perm = Some(pm);
                }
            } else {
                ev = with("think");
                ev.insert("summary".into(), "".into());
            }
            out.push(Value::Object(ev));
            return out;
        }

        if typ == Some("system") {
            match g("subtype").and_then(Value::as_str) {
                Some("compact_boundary") => out.push(Value::Object(with("compact"))),
                Some("turn_duration") if is_main => out.push(Value::Object(with("stop"))),
                _ => {}
            }
        }
        out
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
        if let Ok(j) = crate::js::parse_json(line) {
            out.extend(p.parse(&j));
        }
    }
    out
}

/// `readTailObjects(file, bytes = 256 KiB)` → (complete JSON objects, file size).
pub fn read_tail_objects(file: &Path, bytes: u64) -> (Vec<Value>, u64) {
    let Some((text, start, size)) = read_tail_text(file, bytes) else { return (Vec::new(), 0) };
    let text = if start > 0 {
        // `text.slice(text.indexOf('\n') + 1)` (no newline: the whole text)
        text.find('\n').map_or(text.as_str(), |i| &text[i + 1..])
    } else {
        text.as_str()
    };
    let mut objs = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(j) = crate::js::parse_json(line) {
            objs.push(j);
        }
    }
    (objs, size)
}

/// `readLatestUsage()` result.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Usage {
    pub ctx: f64,
    pub model: Option<String>,
    pub branch: Option<String>,
    /// basename of the session cwd
    pub cwd: Option<String>,
    /// permission mode of the newest main-chain record that has one
    pub perm: Option<String>,
}

/// `readLatestUsage(file)`: None unless the path ends in .jsonl and has an assistant usage record or a permission mode.
/// Divergence: a string token count (JS would concatenate) gives `ctx = NaN`.
pub fn read_latest_usage(file: &Path) -> Option<Usage> {
    let name = file.to_string_lossy();
    if !name.to_ascii_lowercase().ends_with(".jsonl") {
        return None;
    }
    let (objs, _) = read_tail_objects(file, TAIL_OBJECT_BYTES);
    let perm = objs
        .iter()
        .rev()
        .filter(|o| field(o, "isSidechain") != Some(&Value::Bool(true)))
        .find_map(|o| crate::mapping::perm_mode(field(o, "permissionMode")));
    for o in objs.iter().rev() {
        if field(o, "type").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let Some(m) = field(o, "message").filter(|m| truthy(Some(m))) else { continue };
        let Some(u) = field(m, "usage").filter(|u| truthy(Some(u))) else { continue };
        let str_field = |k: &str| field(o, k).and_then(Value::as_str).filter(|s| !s.is_empty());
        return Some(Usage {
            ctx: usage_ctx(u).as_f64().unwrap_or(f64::NAN),
            model: field(m, "model").and_then(Value::as_str).map(str::to_string),
            branch: str_field("gitBranch").map(str::to_string),
            cwd: str_field("cwd").map(js_basename),
            perm,
        });
    }
    // before the first reply only the mode is known (ctx NaN = unknown, dropped by sanitize)
    perm.is_some().then(|| Usage { ctx: f64::NAN, perm, ..Default::default() })
}

/// `defaultProjectsRoot()` = ~/.claude/projects.
pub fn default_projects_root() -> PathBuf {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default();
    PathBuf::from(home).join(".claude").join("projects")
}

/// The folder with the Claude Code profiles, when `root` is a `.claude/projects`.
fn profiles_home(root: &Path) -> Option<&Path> {
    let profile = root.parent()?;
    let standard = root.file_name()? == "projects" && profile.file_name()? == ".claude";
    standard.then(|| profile.parent()).flatten()
}

/// `projectsRoots(root)`: `root`, and when it is a `.claude/projects`, those of the other profiles beside
/// it (`.claude-work/projects`, … used with CLAUDE_CONFIG_DIR).
pub fn projects_roots(root: &Path) -> Vec<PathBuf> {
    let mut all = vec![root.to_path_buf()];
    if let Some(home) = profiles_home(root) {
        let mut others: Vec<String> = safe_readdir(home).into_iter().filter(|d| d.starts_with(".claude-")).collect();
        others.sort();
        all.extend(others.iter().map(|d| home.join(d).join("projects")).filter(|d| d.is_dir()));
    }
    all
}

/// `rootFor(file, root)`: the projects folder of the profile that `file` belongs to, else `root`.
pub fn root_for(file: &Path, root: &Path) -> PathBuf {
    let own = || {
        let home = profiles_home(root)?;
        let mut parts = file.strip_prefix(home).ok()?.components().map(|c| c.as_os_str());
        let (dir, sub) = (parts.next()?, parts.next()?);
        (dir.to_string_lossy().starts_with(".claude-") && sub == "projects").then(|| home.join(dir).join(sub))
    };
    own().unwrap_or_else(|| root.to_path_buf())
}

/// `openSessions(root)`: ids of the sessions that are open now, from the `sessions/<pid>.json` files Claude
/// Code keeps beside `projects`, or None when it keeps none (an older version). A file of a process that
/// died is ignored on Linux.
pub fn open_sessions(root: &Path) -> Option<std::collections::HashSet<String>> {
    let dir = root.parent()?.join("sessions");
    let files = std::fs::read_dir(&dir).ok()?;
    let proc = Path::new("/proc/self").exists();
    let mut out = std::collections::HashSet::new();
    for f in files.flatten() {
        let name = f.file_name().to_string_lossy().into_owned();
        let Some(pid) = name.strip_suffix(".json") else { continue };
        let number = !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit());
        if !number || (proc && !Path::new("/proc").join(pid).exists()) {
            continue;
        }
        // half written or another format: nothing is known
        let v: Value = serde_json::from_slice(&std::fs::read(f.path()).ok()?).ok()?;
        if let Some(sid) = v.get("sessionId").and_then(Value::as_str) {
            out.insert(sid.to_string());
        }
    }
    Some(out)
}

const START_BYTES: u64 = 256 * 1024;

/// `startFolder(file)`: name of the folder a session was started in: the first `cwd` near the top of its
/// transcript that the project folder is named after ("/home/me/my-app" → "-home-me-my-app"), else "".
/// Later records name the folder the session walked into.
pub fn start_folder(file: &Path) -> String {
    use std::io::Read;
    static CWD: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r#""cwd":("(?:[^"\\]|\\.)*")"#).unwrap());
    let project = file.parent().and_then(Path::file_name).unwrap_or_default().to_string_lossy().into_owned();
    let mut head = Vec::new();
    if std::fs::File::open(file).and_then(|f| f.take(START_BYTES).read_to_end(&mut head)).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&head);
    for m in CWD.captures_iter(&text) {
        let Ok(cwd) = serde_json::from_str::<String>(&m[1]) else { continue };
        // per UTF-16 unit, like the JS side
        let named: String = cwd
            .encode_utf16()
            .map(|u| char::from_u32(u.into()).filter(char::is_ascii_alphanumeric).unwrap_or('-'))
            .collect();
        if named == project {
            return cwd.rsplit(['/', '\\']).find(|p| !p.is_empty()).unwrap_or("").to_string();
        }
    }
    String::new()
}

/// `latestProject(root)`: most recently modified project folder name.
pub fn latest_project(root: &Path) -> Option<String> {
    let mut best: Option<(String, f64)> = None;
    for d in safe_readdir(root) {
        let full = root.join(&d);
        let Ok(st) = std::fs::metadata(&full) else { continue };
        if !st.is_dir() {
            continue;
        }
        let mut m = mtime_ms(&st);
        for f in safe_readdir(&full) {
            if f.ends_with(".jsonl") {
                if let Ok(s) = std::fs::metadata(full.join(&f)) {
                    // Math.max (NaN never shows up for file times)
                    m = m.max(mtime_ms(&s));
                }
            }
        }
        if best.as_ref().is_none_or(|(_, bm)| m > *bm) {
            best = Some((d, m));
        }
    }
    best.map(|(d, _)| d)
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
    /// last write of the file, as of the last poll (NaN before it)
    pub mtime: f64,
}

impl Follower {
    pub fn new(file: PathBuf, offset: u64, now: f64) -> Self {
        Self { file, pos: offset, buf: Vec::new(), last_grow: now, skip_first: offset > 0, mtime: f64::NAN }
    }
    /// Where the next complete line starts.
    pub fn committed(&self) -> FilePos {
        FilePos { pos: (self.pos - self.buf.len() as u64) as f64, skip: self.skip_first }
    }
    /// Read appended bytes (at most 8 MiB per call); truncation restarts from 0.
    /// Divergence: `pos` moves by the bytes actually read (JS adds the requested length).
    pub fn poll(&mut self, now: f64, on_obj: &mut dyn FnMut(Value)) {
        let Ok(st) = std::fs::metadata(&self.file) else { return };
        self.mtime = mtime_ms(&st);
        let size = st.len();
        if size < self.pos {
            self.pos = 0;
            self.buf.clear();
            self.skip_first = false;
        }
        if size == self.pos {
            return;
        }
        let Some(b) = read_from(&self.file, self.pos, size) else { return };
        self.pos += b.len() as u64;
        self.buf.extend_from_slice(&b);
        self.last_grow = now;
        let mut lines = take_lines(&mut self.buf);
        if self.skip_first {
            if !lines.is_empty() {
                lines.remove(0);
            }
            self.skip_first = false;
        }
        for l in lines {
            if let Some(j) = parse_line(&l) {
                on_obj(j);
            }
        }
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

/// A followed main transcript.
struct MainFile {
    follower: Follower,
    parser: Parser,
}

/// A sub-agent the tailer knows. Entries without a follower are the JS `{done: true}` placeholders.
struct AgentFile {
    follower: Option<Follower>,
    parser: Option<Parser>,
    meta_file: PathBuf,
    sid: String,
    aid: String,
    batch: String,
    session_dir: PathBuf,
    journal: PathBuf,
    done: bool,
    end_seen: bool,
    revivable: bool,
}

impl AgentFile {
    fn placeholder() -> Self {
        AgentFile {
            follower: None,
            parser: None,
            meta_file: PathBuf::new(),
            sid: String::new(),
            aid: String::new(),
            batch: String::new(),
            session_dir: PathBuf::new(),
            journal: PathBuf::new(),
            done: true,
            end_seen: false,
            revivable: false,
        }
    }

    /// `agentStart(rec, ts)`.
    fn start_event(&self, ts: f64) -> Value {
        agent_start_value(&self.sid, &self.aid, &self.meta_file, &self.batch, ts)
    }

    /// `watchAgent()`'s line handler + `follower.poll()`: a finished plain sub-agent (`revivable`)
    /// comes back on a real user / assistant record that is not an end record.
    fn poll(&mut self, clock: &SharedClock, sink: &mut Vec<Value>) {
        let (Some(mut fol), Some(mut parser)) = (self.follower.take(), self.parser.take()) else { return };
        let plain = self.batch.is_empty();
        fol.poll(clock.now_ms(), &mut |j| {
            let end = end_record(&j, plain);
            if self.done {
                if !self.revivable || end != Some(false) {
                    parser.parse(&j);
                    return;
                }
                self.done = false;
                self.end_seen = false;
                sink.push(self.start_event(clock.now_ms()));
            }
            if let Some(e) = end {
                self.end_seen = e;
            }
            sink.extend(parser.parse(&j));
        });
        self.follower = Some(fol);
        self.parser = Some(parser);
    }
}

/// `resumePos(p)`: `{pos, skip}` when `p.pos` is a finite number ≥ 0.
fn resume_pos(p: Option<&Value>) -> Option<(u64, bool)> {
    let p = p?;
    let pos = field(p, "pos")?.as_f64().filter(|x| x.is_finite() && *x >= 0.0)?;
    Some((pos as u64, field(p, "skip") == Some(&Value::Bool(true))))
}

/// `workflowDone(rec, mtime)`: a journal result, or the whole run ended. `mtime`: last write of its transcript.
fn workflow_done(journals: &mut JournalCache, rec: &AgentFile, mtime: f64) -> bool {
    if rec.batch.is_empty() {
        return false;
    }
    if journals.run_ended(&rec.session_dir, &rec.batch, mtime) {
        return true;
    }
    journals.read(&rec.journal).results.contains(&rec.aid)
}

/// Tails a project folder. The owner (server actor) calls [`Tailer::poll_all`] every `opts.poll_ms`.
pub struct Tailer {
    pub project_dir: PathBuf,
    pub opts: TailerOpts,
    clock: SharedClock,
    emit: Emit,
    stopped: bool,
    mains: IndexMap<String, MainFile>,
    agents: IndexMap<String, AgentFile>,
    journals: JournalCache,
    sink: Vec<Value>,
    tick: u64,
    resume: Option<TailPos>,
}

impl Tailer {
    pub fn new(project_dir: PathBuf, opts: TailerOpts, clock: SharedClock, emit: Emit) -> Self {
        Self {
            project_dir,
            opts,
            clock,
            emit,
            stopped: false,
            mains: IndexMap::new(),
            agents: IndexMap::new(),
            journals: JournalCache::new(),
            sink: Vec::new(),
            tick: 0,
            resume: None,
        }
    }

    /// `start({resume})`: scan, emit the backlog (or carry on from `resume` without replay).
    /// With `resume`, known files carry on from where the previous tailer stopped (no backlog,
    /// no agent_start again); files it did not know are read as new ones.
    pub fn start(&mut self, resume: Option<&TailPos>) {
        self.sink.clear();
        self.resume = resume.cloned();
        self.scan(true);
        self.resume = None;
        let mut backlog = std::mem::take(&mut self.sink);
        backlog.sort_by(|a, b| ts_of(a).partial_cmp(&ts_of(b)).unwrap_or(std::cmp::Ordering::Equal));
        if !backlog.is_empty() {
            (self.emit)(backlog);
        }
        self.stopped = false;
    }

    /// One poll tick (`pollAll()`): emits whatever new events were found.
    pub fn poll_all(&mut self) {
        if self.stopped {
            return;
        }
        self.tick += 1;
        let clock = self.clock.clone();
        for m in self.mains.values_mut() {
            let parser = &mut m.parser;
            let sink = &mut self.sink;
            m.follower.poll(clock.now_ms(), &mut |j| sink.extend(parser.parse(&j)));
        }
        for rec in self.agents.values_mut() {
            if !rec.done || rec.revivable {
                rec.poll(&clock, &mut self.sink);
            }
        }
        if self.tick.is_multiple_of(3) {
            self.scan(false);
            let now = clock.now_ms();
            let idle = self.opts.agent_idle_ms;
            for rec in self.agents.values_mut() {
                let (last_grow, mtime) = rec.follower.as_ref().map_or((f64::NAN, f64::NAN), |f| (f.last_grow, f.mtime));
                if rec.done {
                    // stop watching a finished plain sub-agent once its transcript has been quiet for agentIdleMs
                    if rec.revivable && now - last_grow > idle {
                        rec.revivable = false;
                    }
                    continue;
                }
                let finished = read_agent_meta(&rec.meta_file, "").is_some_and(|m| m.finished);
                if finished || rec.end_seen || workflow_done(&mut self.journals, rec, mtime) || now - last_grow > idle {
                    rec.done = true;
                    // only an end record of a plain sub-agent can be followed by a resume
                    rec.revivable = rec.batch.is_empty() && rec.end_seen && !finished && now - last_grow <= idle;
                    self.sink.push(serde_json::json!({ "ts": num_value(now), "sid": rec.sid, "aid": rec.aid, "type": "agent_stop" }));
                }
            }
        }
        if !self.sink.is_empty() {
            let out = std::mem::take(&mut self.sink);
            (self.emit)(out);
        }
    }

    /// `position()`: read positions for a later `start(resume)`. Finished agents are null; ended
    /// plain ones that may still be resumed keep their position (`done: true`).
    pub fn position(&self) -> TailPos {
        let mut pos = TailPos::default();
        for (sid, m) in &self.mains {
            let c = m.follower.committed();
            pos.mains.insert(sid.clone(), serde_json::json!({ "pos": c.pos as u64, "skip": c.skip }));
        }
        for (key, r) in &self.agents {
            let v = match &r.follower {
                Some(f) if !(r.done && !r.revivable) => {
                    let c = f.committed();
                    let mut o = serde_json::json!({ "pos": c.pos as u64, "skip": c.skip, "endSeen": r.end_seen });
                    if r.done {
                        o["done"] = Value::Bool(true);
                    }
                    o
                }
                _ => Value::Null,
            };
            pos.agents.insert(key.clone(), v);
        }
        pos
    }

    /// `stop()`: later `poll_all` calls do nothing.
    pub fn stop(&mut self) {
        self.stopped = true;
    }

    fn scan(&mut self, initial: bool) {
        let now = self.clock.now_ms();
        for f in safe_readdir(&self.project_dir) {
            let Some(sid) = f.strip_suffix(".jsonl") else { continue };
            if !self.mains.contains_key(sid) {
                let full = self.project_dir.join(&f);
                let Ok(st) = std::fs::metadata(&full) else { continue };
                if now - mtime_ms(&st) > self.opts.active_window_ms {
                    continue;
                }
                let at = self.resume.as_ref().and_then(|r| resume_pos(r.mains.get(sid)));
                let fresh = initial && self.resume.is_none();
                let offset = match at {
                    Some((p, _)) => p,
                    None if fresh => st.len().saturating_sub(self.opts.backlog_bytes),
                    None => 0,
                };
                let mut fol = Follower::new(full, offset, now);
                if let Some((_, skip)) = at {
                    fol.skip_first = skip;
                }
                let mut parser = Parser::new(sid, "main", self.clock.clone());
                let sink = &mut self.sink;
                fol.poll(self.clock.now_ms(), &mut |j| sink.extend(parser.parse(&j)));
                self.mains.insert(sid.to_string(), MainFile { follower: fol, parser });
            }
            self.scan_agents(sid, initial);
        }
    }

    fn scan_agents(&mut self, sid: &str, initial: bool) {
        let dir = self.project_dir.join(sid).join("subagents");
        self.scan_agent_dir(sid, &dir, "", initial);
        // workflow sub-agents: <sid>/subagents/workflows/wf_<runId>/agent-<id>.jsonl
        for w in workflow_dirs(&dir) {
            self.scan_agent_dir(sid, &w.dir, &w.name, initial);
        }
    }

    fn scan_agent_dir(&mut self, sid: &str, dir: &Path, batch: &str, initial: bool) {
        let now = self.clock.now_ms();
        let session_dir = self.project_dir.join(sid);
        for f in safe_readdir(dir) {
            let Some(aid) = agent_file_id(&f, usize::MAX) else { continue };
            let key = format!("{sid}/{aid}");
            if self.agents.contains_key(&key) {
                continue;
            }
            let full = dir.join(&f);
            let Ok(st) = std::fs::metadata(&full) else { continue };
            let mut rec = AgentFile {
                follower: None,
                parser: None,
                meta_file: dir.join(format!("agent-{aid}.meta.json")),
                sid: sid.to_string(),
                aid: aid.to_string(),
                batch: batch.to_string(),
                session_dir: session_dir.clone(),
                journal: if batch.is_empty() { PathBuf::new() } else { dir.join("journal.jsonl") },
                done: false,
                end_seen: false,
                revivable: false,
            };
            if let Some(r) = self.resume.as_ref().and_then(|r| r.agents.get(&key).cloned()) {
                // dev restart: carry on from the previous tailer (no agent_start again, no backlog)
                let Some((pos, skip)) = resume_pos(Some(&r)) else {
                    self.agents.insert(key, AgentFile::placeholder());
                    continue;
                };
                self.watch_agent(&mut rec, full, pos);
                if let Some(fol) = rec.follower.as_mut() {
                    fol.skip_first = skip;
                }
                rec.end_seen = field(&r, "endSeen") == Some(&Value::Bool(true));
                if field(&r, "done") == Some(&Value::Bool(true)) {
                    // ended plain agent, still resumable
                    rec.done = true;
                    rec.revivable = true;
                }
                self.insert_and_poll(key, rec);
                continue;
            }
            // with resume: appeared after the previous tailer stopped = new
            let first = initial && self.resume.is_none();
            let finished = read_agent_meta(&rec.meta_file, batch).is_some_and(|m| m.finished);
            // Already finished (or long silent) when first seen: never walk in. A plain sub-agent whose
            // transcript just ends with an end record may still be resumed (SendMessage keeps writing to
            // the same file): it stays out but is watched from the end.
            let mtime = mtime_ms(&st);
            if now - mtime > self.opts.agent_idle_ms || finished || workflow_done(&mut self.journals, &rec, mtime) {
                self.agents.insert(key, AgentFile::placeholder());
                continue;
            }
            let ended = transcript_ended(&full, batch.is_empty(), TRANSCRIPT_END_BYTES);
            if ended && !batch.is_empty() {
                self.agents.insert(key, AgentFile::placeholder());
                continue;
            }
            let size = st.len();
            let offset = if ended {
                size
            } else if first {
                size.saturating_sub(AGENT_BACKLOG_BYTES)
            } else {
                0
            };
            self.watch_agent(&mut rec, full, offset);
            if ended {
                rec.done = true;
                rec.revivable = true;
                if let Some(fol) = rec.follower.as_mut() {
                    fol.skip_first = false;
                }
                self.agents.insert(key, rec);
                continue;
            }
            self.sink.push(rec.start_event(if first { birth_or_mtime(&st) } else { now }));
            self.insert_and_poll(key, rec);
        }
    }

    fn insert_and_poll(&mut self, key: String, rec: AgentFile) {
        let clock = self.clock.clone();
        let (i, _) = self.agents.insert_full(key, rec);
        if let Some((_, rec)) = self.agents.get_index_mut(i) {
            rec.poll(&clock, &mut self.sink);
        }
    }

    /// `watchAgent(rec, full, offset)`: follower + parser for a sub-agent transcript.
    fn watch_agent(&self, rec: &mut AgentFile, full: PathBuf, offset: u64) {
        rec.parser = Some(Parser::new(&rec.sid, &rec.aid, self.clock.clone()));
        rec.follower = Some(Follower::new(full, offset, self.clock.now_ms()));
    }
}

fn ts_of(v: &Value) -> f64 {
    field(v, "ts").and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// Parity corpus helper for `fn: "parseJsonl"`: input `{text, opts: {sid, aid}, now}` (or `[text, opts]`).
/// `now` (default 0) is the fixed clock for records without a timestamp.
pub fn corpus_parse_jsonl(input: &Value) -> Value {
    let (text, opts) = match input {
        Value::Array(a) => (a.first(), a.get(1)),
        _ => (field(input, "text"), field(input, "opts")),
    };
    let text = text.map(js_string).unwrap_or_default();
    let sid = opts.and_then(|o| field(o, "sid")).map(js_string).unwrap_or_default();
    let aid = opts.and_then(|o| field(o, "aid")).and_then(Value::as_str).unwrap_or("main").to_string();
    let now = field(input, "now").and_then(Value::as_f64).unwrap_or(0.0);
    let clock: SharedClock = crate::clock::VirtualClock::new(now);
    Value::Array(parse_jsonl(&text, &sid, &aid, clock))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basename_like_node() {
        assert_eq!(js_basename("/home/u/demo-app"), "demo-app");
        assert_eq!(js_basename("/home/u/demo-app/"), "demo-app");
        assert_eq!(js_basename("/"), "");
        assert_eq!(js_basename("x"), "x");
    }

    #[test]
    fn usage_ctx_adds_like_js() {
        let u = serde_json::json!({ "input_tokens": 10, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 90 });
        assert_eq!(usage_ctx(&u), num_value(1100.0));
        let s = serde_json::json!({ "input_tokens": "5", "cache_read_input_tokens": 1 });
        assert_eq!(usage_ctx(&s), Value::from("510"));
    }
}
