//! Thought log (owner: files). Port of lib/thoughts.mjs: read one agent's transcript on demand
//! and turn it into a short, redacted list of what the agent thought / said / did. This is the ONLY
//! place where message text leaves a transcript, and it is only served to loopback clients: never
//! on SSE, never in snapshots, handoff or state. Files are only ever read.
//!
//! Offsets are byte offsets of line starts in the JSONL file:
//!   backward (default): lines that end at or before `before` (default: the end of the last
//!                       complete line), newest first; `next` = the `before` for the next older page
//!                       (null at the start of the file).
//!   forward (`after`):  lines that start at or after `after`; `next` = the `after` to call again
//!                       when more lines are waiting (null when caught up).
//!   `end` = the end of the last complete line in the file (the `after` for live updates).

use crate::js::{date_parse, js_regex, js_string, parse_json, stringify, truthy, utf16_len, utf16_prefix};
use crate::mapping::summarize;
use crate::meta::workflow_dirs;
use crate::redact::redact_text;
use regex::Regex;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

pub const CHUNK: usize = 256 * 1024;
pub const SCAN_MAX: usize = 2 * 1024 * 1024;
pub const RESPONSE_MAX: usize = 64 * 1024;
pub const TEXT_MAX: usize = 2000;
pub const INPUT_MAX: usize = 300;
pub const ERROR_MAX: usize = 200;
pub const PEER_MAX: usize = 500;
pub const LIMIT_DEFAULT: u64 = 40;
pub const LIMIT_MAX: u64 = 200;
/// Longest raw text (UTF-16 units) that goes through redaction (cut at a word break first).
const RAW_MAX: usize = 64 * 1024;
const NL: u8 = b'\n';

/// `SAFE_ID = /^[\w-]{1,64}$/` (ASCII \w).
fn safe_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// JS `\s` / `String.prototype.trim()` whitespace.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

// ---------------------------------------------------------------------------------------------
// agentTranscript

/// Lexical `path.normalize` (`.` dropped, `..` pops a normal component).
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else if !matches!(out.components().next_back(), Some(Component::RootDir | Component::Prefix(_))) {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `path.resolve(p)`: absolute against the cwd, then normalized.
fn resolve(p: &Path) -> PathBuf {
    if p.is_absolute() {
        normalize(p)
    } else {
        normalize(&std::env::current_dir().unwrap_or_default().join(p))
    }
}

fn is_file(f: &Path) -> bool {
    std::fs::metadata(f).is_ok_and(|m| m.is_file())
}

/// True when `file`'s real path sits inside `root`'s real path.
fn inside(root: &Path, file: &Path) -> bool {
    let (Ok(r), Ok(f)) = (std::fs::canonicalize(root), std::fs::canonicalize(file)) else { return false };
    match f.strip_prefix(&r) {
        // path.relative(): '' (the root itself) or a name starting with '..' are refused
        Ok(rel) => !rel.as_os_str().is_empty() && !rel.to_string_lossy().starts_with(".."),
        Err(_) => false,
    }
}

/// `agentTranscript()` options: `root` = the projects root, `main` = the main transcript path the
/// server learnt (if any).
#[derive(Clone, Debug, Default)]
pub struct TranscriptOpts {
    pub root: PathBuf,
    pub main: Option<PathBuf>,
}

/// Transcript file of agent `aid` in session `sid`, or None.
/// main → `opts.main` or `<project_dir>/<sid>.jsonl`; sub-agent → `<project_dir>/<sid>/subagents/agent-<aid>.jsonl`,
/// else `workflows/wf_*/agent-<aid>.jsonl`. None unless the real path is a .jsonl file under `opts.root`.
pub fn agent_transcript(project_dir: &Path, sid: &str, aid: &str, opts: &TranscriptOpts) -> Option<PathBuf> {
    if project_dir.as_os_str().is_empty() || opts.root.as_os_str().is_empty() || !safe_id(sid) || !safe_id(aid) {
        return None;
    }
    let file = if aid == "main" {
        match opts.main.as_deref().filter(|m| !m.as_os_str().is_empty()) {
            Some(m) => resolve(m),
            None => normalize(&project_dir.join(format!("{sid}.jsonl"))),
        }
    } else {
        let sub = normalize(&project_dir.join(sid).join("subagents"));
        let name = format!("agent-{aid}.jsonl");
        if is_file(&sub.join(&name)) {
            sub.join(&name)
        } else {
            workflow_dirs(&sub).into_iter().map(|w| w.dir.join(&name)).find(|f| is_file(f))?
        }
    };
    let ok = file.to_string_lossy().to_ascii_lowercase().ends_with(".jsonl")
        && is_file(&file)
        && inside(&crate::transcript::root_for(&file, &opts.root), &file);
    ok.then_some(file)
}

// ---------------------------------------------------------------------------------------------
// clean / inputPreview

/// `clean(input, max = TEXT_MAX)`: redact, then cut to `max` characters (UTF-16). Very long input
/// is cut at a word break first. Accepted divergence: cuts never split a surrogate pair.
pub fn clean(input: &str, max: usize) -> String {
    let mut s: &str = input;
    if utf16_len(s) > RAW_MAX {
        s = utf16_prefix(s, RAW_MAX);
        // drop the partial last word: it may be the head of a secret
        s = match s.char_indices().rev().find(|&(_, c)| is_js_space(c)) {
            Some((i, _)) if i > 0 => &s[..i],
            _ => "",
        };
    }
    let r = redact_text(s);
    let t = js_trim(&r);
    if utf16_len(t) > max {
        let mut out = utf16_prefix(t, max.saturating_sub(1).max(1)).to_string();
        out.push('…');
        out
    } else {
        t.to_string()
    }
}

static WS_RUN: LazyLock<Regex> = LazyLock::new(|| js_regex(r"\s+", "g"));

/// Compact tool input preview: only command / file_path / pattern / description.
pub fn input_preview(input: &Value) -> String {
    let mut parts = Vec::new();
    for k in ["description", "command", "file_path", "pattern"] {
        if let Some(v) = input.as_object().and_then(|o| o.get(k)).and_then(Value::as_str) {
            if !js_trim(v).is_empty() {
                parts.push(format!("{k}: {}", js_trim(&WS_RUN.replace_all(v, " "))));
            }
        }
    }
    if parts.is_empty() {
        String::new()
    } else {
        clean(&parts.join(" · "), INPUT_MAX)
    }
}

// ---------------------------------------------------------------------------------------------
// recordEntries

static REMINDER: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)", "gi"));
static AGENT_MSG_TAG: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<\/?agent-message\b[^>]*>", "gi"));
static CHANNEL_TAG: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<\/?channel\b[^>]*>", "gi"));
static XS_TAG: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^\s*<cross-session-message\b[^>]*>", "i"));
static ATTR_SESSION: LazyLock<Regex> = LazyLock::new(|| js_regex(r#"\bsession="([^"]{0,200})""#, ""));
static ATTR_FROM: LazyLock<Regex> = LazyLock::new(|| js_regex(r#"\bfrom="([^"]{0,200})""#, ""));
static TELEGRAM: LazyLock<Regex> = LazyLock::new(|| js_regex("telegram", "i"));
static CHANNEL_TELEGRAM: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r#"<channel\b[^>]*source="(?:plugin:)?telegram"#, "i"));
static CHANNEL_OPEN: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<channel\b", "i"));
static SEND_TOOL: LazyLock<Regex> = LazyLock::new(|| js_regex("^(SendMessage|talk)$", "i"));

const USER_ORIGINS: &[&str] = &["human", "channel"];
const KNOWN_ORIGINS: &[&str] = &["peer", "channel", "human", "coordinator", "task-notification", "auto-continuation"];

/// `peerName(id)`: the display name of another live session `id` points to, or None.
pub type PeerNameFn<'a> = &'a dyn Fn(&str) -> Option<String>;

/// `recordEntries()` options: `main` = this is the head's transcript (only then are user prompts
/// shown); `peer_name(id)` = the display name of another session `id` points to, or None.
#[derive(Clone, Copy, Default)]
pub struct EntryOpts<'a> {
    pub main: bool,
    pub peer_name: Option<PeerNameFn<'a>>,
}

impl EntryOpts<'_> {
    /// `peerName(id)`, empty names count as none (JS truthiness).
    fn peer(&self, id: &str) -> Option<String> {
        self.peer_name.and_then(|f| f(id)).filter(|s| !s.is_empty())
    }
}

fn get<'a>(v: &'a Value, k: &str) -> Option<&'a Value> {
    v.as_object().and_then(|o| o.get(k))
}

/// `typeof v === 'object' && v` (arrays included).
fn is_obj(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Object(_) | Value::Array(_)))
}

/// `String(v)` of a property (undefined → "undefined").
fn prop_string(v: Option<&Value>) -> String {
    v.map_or_else(|| "undefined".to_string(), js_string)
}

fn ts_of(j: &Value) -> Value {
    let t = get(j, "timestamp");
    if !truthy(t) {
        return Value::Null;
    }
    let ms = date_parse(&js_string(t.unwrap()));
    if ms.is_finite() {
        num_value(ms)
    } else {
        Value::Null
    }
}

fn num_value(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9.0e15 {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x).map_or(Value::Null, Value::Number)
    }
}

/// `blocks(c)`: a string is one text block; an array keeps its object items.
fn blocks(c: Option<&Value>) -> Vec<Value> {
    match c {
        Some(Value::String(s)) => {
            let mut m = Map::new();
            m.insert("type".into(), "text".into());
            m.insert("text".into(), Value::String(s.clone()));
            vec![Value::Object(m)]
        }
        Some(Value::Array(a)) => a.iter().filter(|b| b.is_object()).cloned().collect(),
        _ => Vec::new(),
    }
}

fn btype(b: &Value) -> &str {
    get(b, "type").and_then(Value::as_str).unwrap_or("\u{0}")
}

fn text_of(c: Option<&Value>) -> String {
    blocks(c)
        .iter()
        .filter(|b| btype(b) == "text")
        .filter_map(|b| get(b, "text").and_then(Value::as_str).map(str::to_string))
        .collect::<Vec<_>>()
        .join("\n")
}

fn attr(tag: &str, re: &Regex) -> String {
    re.captures(tag).and_then(|c| c.get(1)).map_or(String::new(), |m| m.as_str().to_string())
}

fn prompt_source(text: &str, origin: Option<&Value>) -> &'static str {
    let head = utf16_prefix(text, 400);
    if let Some(o) = origin {
        if get(o, "kind").and_then(Value::as_str) == Some("channel") {
            let src = [get(o, "source"), get(o, "channel")]
                .into_iter()
                .find(|v| truthy(*v))
                .map_or_else(|| head.to_string(), |v| js_string(v.unwrap()));
            return if TELEGRAM.is_match(&src) { "telegram" } else { "channel" };
        }
    }
    if CHANNEL_TELEGRAM.is_match(head) {
        "telegram"
    } else if CHANNEL_OPEN.is_match(head) {
        "channel"
    } else {
        "terminal"
    }
}

/// An entry object `{at, kind, ...}`.
fn entry(at: &Value, kind: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("at".into(), at.clone());
    m.insert("kind".into(), kind.into());
    m
}

fn xmsg(at: &Value, dir: &str, peer: &str) -> Map<String, Value> {
    let mut e = entry(at, "xmsg");
    e.insert("dir".into(), dir.into());
    e.insert("peer".into(), clean(peer, 40).into());
    e
}

/// Entries of one transcript record, oldest first (internal `_id` / `_ref` keys included, as JS).
pub fn record_entries(j: &Value, opts: &EntryOpts) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    if !j.is_object() {
        return out;
    }
    if opts.main && get(j, "isSidechain") == Some(&Value::Bool(true)) {
        return out;
    }
    let at = ts_of(j);
    let typ = get(j, "type").and_then(Value::as_str);
    let message = get(j, "message").filter(|m| is_obj(Some(m)));

    if let (Some("assistant"), Some(msg)) = (typ, message) {
        for b in blocks(get(msg, "content")) {
            match btype(&b) {
                "thinking" | "redacted_thinking" => {
                    let t = if btype(&b) == "thinking" {
                        get(&b, "thinking").and_then(Value::as_str).map(js_trim).unwrap_or("")
                    } else {
                        ""
                    };
                    let mut e = entry(&at, "thinking");
                    if !t.is_empty() {
                        e.insert("text".into(), clean(t, TEXT_MAX).into());
                    } else {
                        e.insert("redacted".into(), true.into());
                    }
                    out.push(Value::Object(e));
                }
                "text" => {
                    let t = get(&b, "text").and_then(Value::as_str).map(|s| clean(s, TEXT_MAX)).unwrap_or_default();
                    if !t.is_empty() {
                        let mut e = entry(&at, "text");
                        e.insert("text".into(), t.into());
                        out.push(Value::Object(e));
                    }
                }
                "tool_use" => {
                    let name_v = get(&b, "name");
                    let name = if truthy(name_v) { js_string(name_v.unwrap()) } else { String::new() };
                    let input = get(&b, "input").unwrap_or(&Value::Null);
                    let mut e = entry(&at, "tool");
                    e.insert("tool".into(), clean(&name, 64).into());
                    e.insert("summary".into(), summarize(&name, input).into());
                    let p = input_preview(input);
                    if !p.is_empty() {
                        e.insert("input".into(), p.into());
                    }
                    if let Some(id) = get(&b, "id").and_then(Value::as_str) {
                        e.insert("_id".into(), id.into());
                    }
                    out.push(Value::Object(e));
                    let to = [get(input, "to"), get(input, "recipient")].into_iter().find(|v| truthy(*v)).flatten();
                    if let Some(Value::String(to)) = to {
                        if SEND_TOOL.is_match(&name) && to != "main" {
                            if let Some(peer) = opts.peer(to) {
                                out.push(Value::Object(xmsg(&at, "out", &peer)));
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        return out;
    }

    let (Some("user"), Some(msg)) = (typ, message) else { return out };
    let c = get(msg, "content");
    let bl = blocks(c);
    if bl.iter().any(|b| btype(b) == "tool_result") {
        for b in bl.iter().filter(|b| btype(b) == "tool_result") {
            let mut e = entry(&at, "result");
            let ok = get(b, "is_error") != Some(&Value::Bool(true));
            e.insert("ok".into(), ok.into());
            if !ok {
                let t = match get(b, "content") {
                    Some(Value::String(s)) => s.clone(),
                    other => text_of(other),
                };
                let s = clean(&REMINDER.replace_all(&t, ""), ERROR_MAX);
                if !s.is_empty() {
                    e.insert("text".into(), s.into());
                }
            }
            if let Some(r) = get(b, "tool_use_id").and_then(Value::as_str) {
                e.insert("_ref".into(), r.into());
            }
            out.push(Value::Object(e));
        }
        return out;
    }
    if get(j, "isMeta") == Some(&Value::Bool(true)) {
        return out;
    }
    let o = get(j, "origin").filter(|v| is_obj(Some(v)));
    let og = |k: &str| o.and_then(|o| get(o, k));
    let raw = text_of(c);
    let kind_known = o.is_some() && KNOWN_ORIGINS.contains(&prop_string(og("kind")).as_str());
    if og("kind").and_then(Value::as_str) == Some("peer") {
        let from = [og("name"), og("from")].into_iter().find(|v| truthy(*v)).flatten().map_or(String::new(), js_string);
        let other = if truthy(og("from")) { opts.peer(&js_string(og("from").unwrap())) } else { None };
        if let Some(other) = other {
            let mut e = xmsg(&at, "in", &other);
            if truthy(og("handback")) {
                e.insert("handback".into(), true.into());
            }
            out.push(Value::Object(e));
            return out;
        }
        let body = match og("handbackReportText") {
            Some(Value::String(s)) if !s.is_empty() => s.clone(),
            _ => {
                let b = match og("body") {
                    Some(Value::String(s)) => s.clone(),
                    _ => raw.clone(),
                };
                AGENT_MSG_TAG.replace_all(&b, "").into_owned()
            }
        };
        let mut e = entry(&at, "peer");
        e.insert("from".into(), clean(&from, 40).into());
        e.insert("handback".into(), (og("handback") == Some(&Value::Bool(true))).into());
        let t = clean(&REMINDER.replace_all(&body, ""), PEER_MAX);
        if !t.is_empty() {
            e.insert("text".into(), t.into());
        }
        out.push(Value::Object(e));
        return out;
    }
    // a cross-session message: the record must START with the tag, carry no known origin, and the
    // tag must point at another live session (a prompt / notification that only quotes it is not one)
    let xs = if kind_known { None } else { XS_TAG.find(&raw).map(|m| m.as_str().to_string()) };
    let xs_peer =
        xs.and_then(|tag| opts.peer(&attr(&tag, &ATTR_SESSION)).or_else(|| opts.peer(&attr(&tag, &ATTR_FROM))));
    let o_peer = if o.is_some() && !kind_known && truthy(og("from")) {
        opts.peer(&js_string(og("from").unwrap()))
    } else {
        None
    };
    if let Some(peer) = xs_peer.or(o_peer) {
        out.push(Value::Object(xmsg(&at, "in", &peer)));
        return out;
    }
    if !opts.main {
        return out;
    }
    // task notifications, coordinator, auto-continuation
    if truthy(og("kind")) && !USER_ORIGINS.contains(&js_string(og("kind").unwrap()).as_str()) {
        return out;
    }
    let no_rem = REMINDER.replace_all(&raw, "");
    let no_tags = CHANNEL_TAG.replace_all(&no_rem, "");
    let text = js_trim(&no_tags);
    if text.is_empty() {
        return out;
    }
    let mut e = entry(&at, "user");
    e.insert("source".into(), prompt_source(&raw, o).into());
    e.insert("text".into(), clean(text, TEXT_MAX).into());
    out.push(Value::Object(e));
    out
}

// ---------------------------------------------------------------------------------------------
// readThoughts

/// Read `buf.len()` bytes at `pos` (a short read leaves zeros, as Node's zero-filled Buffer).
fn read_at(f: &mut File, buf: &mut [u8], pos: usize) -> std::io::Result<()> {
    f.seek(SeekFrom::Start(pos as u64))?;
    let mut got = 0;
    while got < buf.len() {
        match f.read(&mut buf[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// End of the last complete line (offset after its '\n'), looking back at most SCAN_MAX bytes.
fn complete_end(f: &mut File, size: usize) -> std::io::Result<usize> {
    let mut pos = size;
    let mut buf = vec![0u8; CHUNK.min(if size == 0 { 1 } else { size })];
    while pos > 0 && size - pos < SCAN_MAX {
        let n = buf.len().min(pos);
        read_at(f, &mut buf[..n], pos - n)?;
        if let Some(i) = buf[..n].iter().rposition(|&b| b == NL) {
            return Ok(pos - n + i + 1);
        }
        pos -= n;
    }
    Ok(if pos == 0 { 0 } else { size })
}

fn parse_line(buf: &[u8]) -> Option<Value> {
    if buf.is_empty() {
        return None;
    }
    parse_json(&String::from_utf8_lossy(buf)).ok()
}

/// `readThoughts()` options.
#[derive(Clone, Copy, Default)]
pub struct ThoughtsOpts<'a> {
    pub before: Option<u64>,
    pub after: Option<u64>,
    pub limit: Option<u64>,
    pub main: bool,
    pub peer_name: Option<PeerNameFn<'a>>,
}

struct Group {
    start: usize,
    entries: Vec<Value>,
}

struct Reader<'a> {
    eopts: EntryOpts<'a>,
    groups: Vec<Group>,
    count: u64,
}

impl Reader<'_> {
    fn take(&mut self, line: &[u8], start: usize) {
        let mut es = parse_line(line).map(|j| record_entries(&j, &self.eopts)).unwrap_or_default();
        for e in es.iter_mut().filter_map(Value::as_object_mut) {
            // where read_call finds it
            let id = e.get("_id").and_then(Value::as_str).filter(|id| safe_id(id)).map(str::to_string);
            if let Some(id) = id {
                e.insert("line".into(), start.into());
                e.insert("id".into(), id.into());
            }
        }
        if !es.is_empty() {
            self.count += es.len() as u64;
            self.groups.push(Group { start, entries: es });
        }
    }
}

/// Byte length of `JSON.stringify(list)` from the byte lengths of its items.
fn list_len(lens: &[usize]) -> usize {
    2 + lens.iter().sum::<usize>() + lens.len().saturating_sub(1)
}

/// Read a transcript's thought log: `{entries (newest first), next, end, redactedThinking}`.
pub fn read_thoughts(file: &Path, opts: &ThoughtsOpts) -> Value {
    let limit = match opts.limit {
        None | Some(0) => LIMIT_DEFAULT,
        Some(n) => n.min(LIMIT_MAX),
    };
    let mut rd =
        Reader { eopts: EntryOpts { main: opts.main, peer_name: opts.peer_name }, groups: Vec::new(), count: 0 };
    let mut end = 0usize;
    let mut next: Option<usize> = None;
    let forward = opts.after.is_some();
    let Ok(mut f) = File::open(file) else { return finish(Vec::new(), None, 0) };
    // unreadable mid-way: keep what was read
    let _ = scan(&mut f, opts, limit, &mut rd, &mut end, &mut next);
    finish_groups(rd.groups, forward, next, end)
}

/// The read loop of `readThoughts()`: fills `rd`, `end` and `next` (kept when it fails mid-way).
fn scan(
    f: &mut File,
    opts: &ThoughtsOpts,
    limit: u64,
    rd: &mut Reader,
    end: &mut usize,
    next: &mut Option<usize>,
) -> std::io::Result<()> {
    {
        {
            let size = f.metadata()?.len() as usize;
            *end = complete_end(f, size)?;
            let end = *end;
            let mut scanned = 0usize;
            if let Some(after) = opts.after {
                // forward: lines starting at `after` up to `end`
                let mut pos = (after.min(end as u64)) as usize;
                let mut carry: Vec<u8> = Vec::new();
                let mut carry_at = pos;
                while pos < end {
                    if rd.count >= limit || scanned >= SCAN_MAX {
                        *next = Some(carry_at);
                        break;
                    }
                    let n = CHUNK.min(end - pos);
                    let mut chunk = vec![0u8; n];
                    read_at(f, &mut chunk, pos)?;
                    pos += n;
                    scanned += n;
                    let buf = if carry.is_empty() {
                        chunk
                    } else {
                        carry.extend_from_slice(&chunk);
                        std::mem::take(&mut carry)
                    };
                    let mut from = 0;
                    while let Some(i) = buf[from..].iter().position(|&b| b == NL).map(|i| i + from) {
                        rd.take(&buf[from..i], carry_at + from);
                        from = i + 1;
                        if rd.count >= limit {
                            break;
                        }
                    }
                    carry = buf[from..].to_vec();
                    carry_at += from;
                    if rd.count >= limit && carry_at < end {
                        *next = Some(carry_at);
                        break;
                    }
                    if scanned >= SCAN_MAX && carry_at < end {
                        // a line longer than the scan cap: skip past it so the next call makes progress
                        *next = Some(if carry.len() > SCAN_MAX / 2 { pos } else { carry_at });
                        break;
                    }
                }
            } else {
                // backward: lines ending at or before `before`
                let before = opts.before.map_or(end, |b| (b.min(end as u64)) as usize);
                let mut lo = before; // buf holds bytes [lo, lo + tail)
                let mut buf: Vec<u8> = Vec::new();
                let mut tail = 0usize;
                loop {
                    let i = buf[..tail].iter().rposition(|&b| b == NL);
                    if i.is_some() || lo == 0 {
                        let s = i.map_or(0, |i| i + 1);
                        rd.take(&buf[s..tail], lo + s);
                        tail = i.unwrap_or(0);
                        if i.is_none() {
                            *next = None;
                            break;
                        }
                        if rd.count >= limit {
                            *next = Some(lo + s);
                            break;
                        }
                        continue;
                    }
                    if scanned >= SCAN_MAX {
                        // [lo, lo + tail) is the end of a line that started before lo: re-read it on
                        // the next page, unless it is longer than the scan cap could ever take
                        *next = Some(if tail > SCAN_MAX / 2 { lo } else { lo + tail });
                        break;
                    }
                    let n = CHUNK.min(lo);
                    let mut chunk = vec![0u8; n];
                    read_at(f, &mut chunk, lo - n)?;
                    chunk.extend_from_slice(&buf[..tail]);
                    buf = chunk;
                    lo -= n;
                    tail += n;
                    scanned += n;
                }
                if *next == Some(0) {
                    *next = None;
                }
            }
            Ok(())
        }
    }
}

/// Order the groups newest first, apply the 64 KB response cap, then [`finish`].
fn finish_groups(groups: Vec<Group>, forward: bool, mut next: Option<usize>, end: usize) -> Value {
    // newest first: forward groups are oldest-first, backward groups newest-first
    let mut ordered = groups;
    if forward {
        ordered.reverse();
    }
    for g in &mut ordered {
        g.entries.reverse(); // each record's entries newest first, as flat() gives them
    }
    // 64 KB response cap: drop whole lines (backward: the oldest, forward: the newest so paging carries on)
    let mut lens: Vec<Vec<usize>> =
        ordered.iter().map(|g| g.entries.iter().map(|e| stringify(e).len()).collect()).collect();
    let size_of = |lens: &[Vec<usize>]| list_len(&lens.concat()) + 200;
    while ordered.len() > 1 && size_of(&lens) > RESPONSE_MAX {
        if forward {
            next = Some(ordered.remove(0).start); // newest dropped: the next forward call starts there
            lens.remove(0);
        } else {
            ordered.pop(); // oldest dropped: the next page reads them
            lens.pop();
            next = Some(ordered[ordered.len() - 1].start).filter(|&s| s != 0);
        }
    }
    if ordered.len() == 1 {
        // entries are reversed here: the record's oldest entry is the last one
        while ordered[0].entries.len() > 1 && size_of(&lens) > RESPONSE_MAX {
            ordered[0].entries.pop();
            lens[0].pop();
        }
    }
    let entries: Vec<Value> = ordered.into_iter().flat_map(|g| g.entries).collect();
    finish(entries, next, end)
}

/// Name the tool of each result from the tool calls in the same response; drop internal ids.
fn finish(mut entries: Vec<Value>, next: Option<usize>, end: usize) -> Value {
    let mut names: HashMap<String, Value> = HashMap::new();
    for e in &entries {
        if let Some(id) = get(e, "_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            names.insert(id.to_string(), get(e, "tool").cloned().unwrap_or(Value::Null));
        }
    }
    let mut redacted_thinking = 0u64;
    for e in &mut entries {
        let Some(m) = e.as_object_mut() else { continue };
        let r = m.get("_ref").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
        if let Some(name) = r.and_then(|r| names.get(&r)) {
            m.insert("tool".into(), name.clone());
        }
        m.shift_remove("_id");
        m.shift_remove("_ref");
        if m.get("kind").and_then(Value::as_str) == Some("thinking") && truthy(m.get("redacted")) {
            redacted_thinking += 1;
        }
    }
    let mut out = Map::new();
    out.insert("entries".into(), Value::Array(entries));
    out.insert("next".into(), next.map_or(Value::Null, |n| Value::from(n as u64)));
    out.insert("end".into(), Value::from(end as u64));
    out.insert("redactedThinking".into(), Value::from(redacted_thinking));
    Value::Object(out)
}

// ---------------------------------------------------------------------------------------------
// readCall: one call in full (on demand)

pub const CALL_SCAN: u64 = 16 * 1024 * 1024;
pub const FIELDS_MAX: usize = 24;
pub const PART_MAX: usize = 16_000;

/// `partText(text)`: text of several lines, masked. Of a long one the start and the end are shown.
fn part_text(text: &str) -> String {
    let whole = utf16_len(text) <= RAW_MAX;
    let raw = if whole {
        text
    } else {
        let head = utf16_prefix(text, RAW_MAX);
        &head[..head.rfind(['\n', ' ']).unwrap_or(0)] // half a word may be the head of a secret
    };
    let s = crate::bgtasks::clean(raw);
    let s = s.trim_end_matches(is_js_space);
    let n = utf16_len(s);
    if n <= PART_MAX {
        return if whole { s.to_string() } else { format!("{s}\n…") };
    }
    if !whole {
        return format!("{}\n…", utf16_prefix(s, PART_MAX));
    }
    let half = PART_MAX / 2;
    format!("{}\n…\n{}", utf16_prefix(s, half), &s[utf16_prefix(s, n - half).len()..])
}

/// `plain(v, name, pad)`: a value as `name: value` lines. A value with the name of a secret is never shown.
fn plain(v: &Value, name: &str, pad: &str) -> String {
    let probe = format!("{name}: x");
    if !name.is_empty() && crate::bgtasks::clean(&probe) != probe {
        return "***".into();
    }
    let filled = |x: &Value| match x {
        Value::Object(o) => !o.is_empty(),
        Value::Array(a) => !a.is_empty(),
        _ => false,
    };
    let row = |head: String, k: &str, x: &Value| {
        let (sep, inner) = if filled(x) { ('\n', format!("{pad}  ")) } else { (' ', pad.to_string()) };
        format!("{pad}{head}{sep}{}", plain(x, k, &inner))
    };
    match v {
        Value::Object(_) | Value::Array(_) if pad.len() > 12 => "…".into(),
        Value::Object(o) if o.is_empty() => "{}".into(),
        Value::Array(a) if a.is_empty() => "[]".into(),
        Value::Object(o) => o.iter().map(|(k, x)| row(format!("{k}:"), k, x)).collect::<Vec<_>>().join("\n"),
        Value::Array(a) => a.iter().map(|x| row("-".into(), "", x)).collect::<Vec<_>>().join("\n"),
        _ => js_string(v),
    }
}

/// `readCall(file, line, id)`: one tool call of a transcript, `{tool, at, endedAt, ok, fields: [{name, text}],
/// output}`, masked. `line` is the offset of its record, `id` its id. `ok` is null while it runs. None: no such call.
pub fn read_call(file: &Path, line: u64, id: &str) -> Option<Value> {
    let mut f = File::open(file).ok()?;
    f.seek(SeekFrom::Start(line)).ok()?;
    let mut lines = BufReader::with_capacity(CHUNK, f.take(CALL_SCAN));
    let mut call: Option<Map<String, Value>> = None;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        if lines.read_until(NL, &mut buf).is_err() || buf.pop() != Some(NL) {
            return call.map(Value::Object); // half a line is not there yet
        }
        if call.is_some() && !buf.windows(id.len()).any(|w| w == id.as_bytes()) {
            continue;
        }
        let j = parse_line(&buf).unwrap_or(Value::Null);
        let found = blocks(get(&j, "message").and_then(|m| get(m, "content")));
        let named = |kind: &str, key: &str| {
            found.iter().find(|b| btype(b) == kind && get(b, key).and_then(Value::as_str) == Some(id))
        };
        let Some(c) = call.as_mut() else {
            let b = named("tool_use", "id")?;
            let fields: Vec<Value> = get(b, "input")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
                .take(FIELDS_MAX)
                .map(|(k, v)| serde_json::json!({ "name": clean(k, 64), "text": part_text(&plain(v, k, "")) }))
                .collect();
            let name = get(b, "name").filter(|v| truthy(Some(v))).map_or(String::new(), js_string);
            let mut c = Map::new();
            c.insert("tool".into(), clean(&name, 64).into());
            c.insert("at".into(), ts_of(&j));
            c.insert("endedAt".into(), Value::Null);
            c.insert("ok".into(), Value::Null);
            c.insert("fields".into(), fields.into());
            c.insert("output".into(), "".into());
            call = Some(c);
            continue;
        };
        let Some(r) = named("tool_result", "tool_use_id") else { continue };
        let text: Vec<String> = blocks(get(r, "content"))
            .iter()
            .map(|b| match get(b, "text").and_then(Value::as_str).filter(|_| btype(b) == "text") {
                Some(t) => t.to_string(),
                None => format!("[{}]", prop_string(get(b, "type"))),
            })
            .collect();
        c.insert("endedAt".into(), ts_of(&j));
        c.insert("ok".into(), (get(r, "is_error") != Some(&Value::Bool(true))).into());
        c.insert("output".into(), part_text(&REMINDER.replace_all(&text.join("\n"), "")).into());
        return call.map(Value::Object);
    }
}
