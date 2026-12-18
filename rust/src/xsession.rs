//! Cross-session messages (owner: files), port of lib/xsession.mjs: which session a SendMessage
//! goes to, and which session an inbound peer message / hand-back came from. The scanner and the
//! name cache read transcripts (read-only); the resolver functions are pure.
//!
//! Only ids, display names, tag attributes and origin fields are read. Message bodies never leave
//! this module (and are never put in events).

use crate::clock::SharedClock;
use crate::js::{date_parse, js_number, js_regex, js_string, mtime_ms, parse_json, truthy, utf16_prefix};
use crate::redact::short;
use crate::state::{resolve_agent, State};
use indexmap::IndexMap;
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};
use sha1::{Digest, Sha1};
use std::collections::{HashSet, VecDeque};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

pub const NAME_TAIL_BYTES: u64 = 64 * 1024;
/// Bytes per sync tick, all transcripts together.
pub const SCAN_BUDGET: u64 = 1024 * 1024;
pub const SEEN_MAX: usize = 500;
const KNOWN_ORIGINS: [&str; 6] = ["peer", "channel", "human", "coordinator", "task-notification", "auto-continuation"];
const TALK_TOOLS: [&str; 1] = ["SendMessage"];
static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"<(cross-session-message|agent-message)\b([^>]{0,600})>", ""));
static ATTR_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r#"([\w-]{1,32})\s*=\s*"([^"]{0,128})""#, "g"));
static REF_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^[\w-]+$", ""));

fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `String.prototype.trim()`.
fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// A JS number as a JSON value (integers as integers, non-finite → null).
fn jnum(x: f64) -> Value {
    if !x.is_finite() {
        Value::Null
    } else if x.fract() == 0.0 && x.abs() < 9.007_199_254_740_992e15 {
        Value::from(x as i64)
    } else {
        Value::from(x)
    }
}

/// `Date.parse(v)` for a JSON value (only strings parse; anything else → NaN).
fn parse_ts(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::String(s)) => date_parse(s),
        _ => f64::NAN,
    }
}

fn nonempty_str(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty())
}

// ------------------------------------------------------------ names + country

/// `{agentName, customTitle}` of a transcript ('' = none).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Names {
    pub agent_name: String,
    pub custom_title: String,
}

/// `namesFromText(text, prev)`: the latest agent-name / custom-title record of `text` (else `prev`).
pub fn names_from_text(text: &str, prev: &Names) -> Names {
    let mut out = prev.clone();
    for line in text.split('\n') {
        if !line.contains("\"agent-name\"") && !line.contains("\"custom-title\"") {
            continue;
        }
        let Ok(j) = parse_json(line) else { continue };
        let ty = j.get("type").and_then(Value::as_str);
        if ty == Some("agent-name") {
            if let Some(s) = j.get("agentName").and_then(Value::as_str).filter(|s| !js_trim(s).is_empty()) {
                out.agent_name = short(s, 64);
            }
        }
        if ty == Some("custom-title") {
            if let Some(s) = j.get("customTitle").and_then(Value::as_str).filter(|s| !js_trim(s).is_empty()) {
                out.custom_title = short(s, 64);
            }
        }
    }
    out
}

struct NameEntry {
    mtime: f64,
    size: u64,
    names: Names,
}

/// `createNameCache({max})`: per-transcript names, re-read (last 64 KB) only when mtime / size change.
/// Eviction order is that of the last change (as the JS Map: a cache hit does not reorder).
pub struct NameCache {
    max: usize,
    cache: IndexMap<PathBuf, NameEntry>,
}

impl Default for NameCache {
    fn default() -> Self {
        Self::new(64)
    }
}

impl NameCache {
    pub fn new(max: usize) -> Self {
        NameCache { max, cache: IndexMap::new() }
    }

    /// `get(file)`: names, or `None` when the file cannot be stat'ed.
    pub fn get(&mut self, file: &Path) -> Option<Names> {
        let st = std::fs::metadata(file).ok()?;
        let (mtime, size) = (mtime_ms(&st), st.len());
        if let Some(c) = self.cache.get(file) {
            if c.mtime == mtime && c.size == size {
                return Some(c.names.clone());
            }
        }
        let old = self.cache.shift_remove(file).map(|c| c.names).unwrap_or_default();
        let names = read_tail(file, size).map(|t| names_from_text(&t, &old)).unwrap_or(old);
        self.cache.insert(file.to_path_buf(), NameEntry { mtime, size, names: names.clone() });
        if self.cache.len() > self.max {
            self.cache.shift_remove_index(0);
        }
        Some(names)
    }

    pub fn len(&self) -> usize {
        self.cache.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cache.is_empty()
    }
}

fn read_tail(file: &Path, size: u64) -> Option<String> {
    let start = size.saturating_sub(NAME_TAIL_BYTES);
    let mut f = File::open(file).ok()?;
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::with_capacity((size - start) as usize);
    f.take(size - start).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// `countryKey(projectDir)`: 'p' + the first 12 hex of the sha1 (the folder name never leaves the server).
pub fn country_key(project_dir: &str) -> String {
    let d = Sha1::digest(project_dir.as_bytes());
    let hex: String = d.iter().map(|b| format!("{b:02x}")).collect();
    format!("p{}", &hex[..12])
}

/// `projectSegment(projectDir, cwdBase)`: "-home-me-my-app" → "my-app" when the session's folder is
/// "my-app", else the part after the last '-'.
pub fn project_segment(project_dir: &str, cwd_base: &str) -> String {
    let d = project_dir.trim_end_matches('-');
    if !cwd_base.is_empty() {
        let mut enc = String::from("-");
        for ch in cwd_base.chars() {
            if ch.is_ascii_alphanumeric() {
                enc.push(ch);
            } else {
                // /[^A-Za-z0-9]/g replaces each UTF-16 unit
                for _ in 0..ch.len_utf16() {
                    enc.push('-');
                }
            }
        }
        if d.ends_with(&enc) {
            return cwd_base.to_string();
        }
    }
    d.split('-').rfind(|p| !p.is_empty()).unwrap_or("").to_string()
}

/// `{name, key}` of a session's country.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Country {
    pub name: String,
    pub key: String,
}

/// `countryOf(projectDir, names, cwdBase)`: agentName ‖ custom title ‖ project folder ‖ cwd folder.
pub fn country_of(project_dir: &str, names: Option<&Names>, cwd_base: &str) -> Country {
    let n = names.cloned().unwrap_or_default();
    let name = if !n.agent_name.is_empty() {
        n.agent_name
    } else if !n.custom_title.is_empty() {
        n.custom_title
    } else {
        let seg = project_segment(project_dir, cwd_base);
        if seg.is_empty() {
            cwd_base.to_string()
        } else {
            seg
        }
    };
    Country { name: short(&name, 32), key: country_key(project_dir) }
}

// ------------------------------------------------------------ session index + resolver

/// `sessionIndex(state, names)`: lookup from a message target / sender to a session.
pub struct SessionIndex {
    sids: IndexMap<String, ()>,
    by_name: IndexMap<String, String>,
    by_agent: IndexMap<String, String>,
}

/// Build the index: full sid, sid prefix (≥8 chars, unique), agentName / custom title
/// (case-insensitive, the most recently active wins) and, exactly, the id of a sub-agent.
pub fn session_index(state: &State, names: &IndexMap<String, Names>) -> SessionIndex {
    let mut sids: IndexMap<String, ()> = IndexMap::new();
    for k in state.sessions.keys() {
        sids.insert(k.to_string(), ());
    }
    for k in names.keys() {
        sids.insert(k.clone(), ());
    }
    let recency = |sid: &str| state.sessions.get(sid).map(|s| s.last_at.0).filter(|x| !x.is_nan()).unwrap_or(0.0);
    let mut by_name: IndexMap<String, String> = IndexMap::new();
    for (sid, n) in names {
        for v in [&n.agent_name, &n.custom_title] {
            if v.is_empty() {
                continue;
            }
            let k = js_trim(v).to_lowercase();
            let better = match by_name.get(&k) {
                None => true,
                Some(cur) => recency(sid) > recency(cur),
            };
            if better {
                by_name.insert(k, sid.clone());
            }
        }
    }
    let mut by_agent: IndexMap<String, String> = IndexMap::new();
    for s in state.sessions.values() {
        for aid in s.agents.keys() {
            if aid != "main" && aid.encode_utf16().count() >= 8 {
                by_agent.insert(aid.to_string(), s.id.clone());
            }
        }
    }
    SessionIndex { sids, by_name, by_agent }
}

impl SessionIndex {
    /// `resolve(ref)` → `(sid, aid)`.
    pub fn resolve(&self, r: &str) -> Option<(String, String)> {
        let r = js_trim(r);
        if r.is_empty() || r == "main" {
            return None;
        }
        if self.sids.contains_key(r) {
            return Some((r.to_string(), "main".into()));
        }
        if r.len() >= 8 && REF_RE.is_match(r) {
            let mut m = self.sids.keys().filter(|s| s.starts_with(r));
            if let (Some(one), None) = (m.next(), m.next()) {
                return Some((one.clone(), "main".into()));
            }
        }
        if let Some(n) = self.by_name.get(&r.to_lowercase()) {
            return Some((n.clone(), "main".into()));
        }
        self.by_agent.get(r).map(|sid| (sid.clone(), r.to_string()))
    }

    /// Number of known sessions.
    pub fn size(&self) -> usize {
        self.sids.len()
    }
}

/// `tagAttrs(text)`: attributes of the first `<cross-session-message …>` / `<agent-message …>` tag
/// (attributes only, double-quoted, names lower-cased) in the first 4096 UTF-16 units.
pub fn tag_attrs(text: &str) -> Option<(String, IndexMap<String, String>)> {
    let head = utf16_prefix(text, 4096);
    let m = TAG_RE.captures(head)?;
    let mut attrs = IndexMap::new();
    for a in ATTR_RE.captures_iter(&m[2]) {
        attrs.insert(a[1].to_ascii_lowercase(), a[2].to_string());
    }
    Some((m[1].to_string(), attrs))
}

fn user_text(c: Option<&Value>) -> String {
    match c {
        Some(Value::String(s)) => utf16_prefix(s, 4096).to_string(),
        Some(Value::Array(a)) => a
            .iter()
            .find_map(|b| {
                (b.get("type").and_then(Value::as_str) == Some("text"))
                    .then(|| b.get("text").and_then(Value::as_str))
                    .flatten()
            })
            .map(|s| utf16_prefix(s, 4096).to_string())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// `markersFromRecord(j, {sid, aid, ts})`: unresolved message markers of one transcript record.
///  - outbound: `{ts, sid, aid, type:'xmsg', _xto, k}` for a SendMessage tool call with `to` / `recipient`
///  - inbound: `{ts, sid, aid, type:'xmsg', _xin:{refs, handback}, k:'in:…'}` for a peer origin / an
///    origin with a `from`, or a cross-session-message / agent-message tag (attributes only)
///
/// `ts`: `None` = `Date.parse(j.timestamp)`, else `now`.
pub fn markers_from_record(j: &Value, sid: &str, aid: &str, ts: Option<f64>, now: f64) -> Vec<Value> {
    let mut out = Vec::new();
    let Some(msg) = j.as_object().and_then(|o| o.get("message")).filter(|m| m.is_object() || m.is_array()) else {
        return out;
    };
    let t = ts.unwrap_or_else(|| {
        let p = parse_ts(j.get("timestamp"));
        if p.is_finite() {
            p
        } else {
            now
        }
    });
    let base = |extra: Vec<(&str, Value)>| -> Value {
        let mut o = Map::new();
        o.insert("ts".into(), jnum(t));
        o.insert("sid".into(), Value::from(sid));
        o.insert("aid".into(), Value::from(aid));
        o.insert("type".into(), Value::from("xmsg"));
        for (k, v) in extra {
            o.insert(k.into(), v);
        }
        Value::Object(o)
    };
    let ty = j.get("type").and_then(Value::as_str);
    if ty == Some("assistant") {
        if let Some(content) = msg.get("content").and_then(Value::as_array) {
            for b in content {
                if b.get("type").and_then(Value::as_str) != Some("tool_use") {
                    continue;
                }
                let name = b.get("name").map(js_string).unwrap_or_else(|| "undefined".into());
                if !TALK_TOOLS.contains(&name.as_str()) {
                    continue;
                }
                let Some(id) = b.get("id").and_then(Value::as_str) else { continue };
                let i = b.get("input").filter(|v| v.is_object());
                let to = match i.and_then(|i| i.get("to")).and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    Some(s) => s,
                    None => i.and_then(|i| i.get("recipient")).and_then(Value::as_str).unwrap_or(""),
                };
                if !to.is_empty() && to != "main" {
                    out.push(base(vec![("_xto", Value::from(short(to, 64))), ("k", Value::from(short(id, 80)))]));
                }
            }
            return out;
        }
    }
    if ty != Some("user") {
        return out;
    }
    let c = msg.get("content");
    if let Some(Value::Array(a)) = c {
        if a.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")) {
            return out;
        }
    }
    let id = nonempty_str(j.get("uuid")).unwrap_or("");
    let o = j.get("origin").filter(|o| o.is_object() || o.is_array());
    if let Some(o) = o {
        if let Some(from) = nonempty_str(o.get("from")) {
            let kind = o.get("kind").map(js_string).unwrap_or_else(|| "undefined".into());
            if kind == "peer" || !KNOWN_ORIGINS.contains(&kind.as_str()) {
                let key = if !id.is_empty() {
                    id.to_string()
                } else {
                    let st = o.get("senderTaskId").filter(|v| truthy(Some(v))).map(js_string).unwrap_or_default();
                    st + &js_number(t)
                };
                let k = format!("in:{}", short(&key, 70));
                let xin = serde_json::json!({ "refs": [short(from, 64)], "handback": truthy(o.get("handback")) });
                out.push(base(vec![("_xin", xin), ("k", Value::from(k))]));
                return out;
            }
        }
    }
    if let Some((_, attrs)) = tag_attrs(&user_text(c)) {
        let refs: Vec<String> = ["session", "from", "name"]
            .iter()
            .filter_map(|n| attrs.get(*n).filter(|s| !s.is_empty()))
            .map(|s| short(s, 64))
            .collect();
        if !refs.is_empty() {
            let key = if !id.is_empty() { id.to_string() } else { format!("{}{}", refs[0], js_number(t)) };
            let k = format!("in:{}", short(&key, 70));
            let xin = serde_json::json!({ "refs": refs, "handback": false });
            out.push(base(vec![("_xin", xin), ("k", Value::from(k))]));
        }
    }
    out
}

fn xmsg(ts: Option<&Value>, sid: &str, aid: &str, k: &str, to_sid: &str, to_aid: &str, kind: &str) -> Value {
    let mut o = Map::new();
    if let Some(ts) = ts {
        // numbers in the JS form (an integral f64 is an integer)
        o.insert("ts".into(), ts.as_f64().map(jnum).unwrap_or_else(|| ts.clone()));
    }
    for (key, v) in
        [("sid", sid), ("aid", aid), ("type", "xmsg"), ("k", k), ("toSid", to_sid), ("toAid", to_aid), ("kind", kind)]
    {
        o.insert(key.into(), Value::from(v));
    }
    Value::Object(o)
}

/// `resolveMarker(state, idx, m)`: turn a marker into an `xmsg` event, or `None`.
///  - outbound to an agent of the own session / 'main' / nothing known → None
///  - outbound to another session → `{toSid, toAid, kind:'xsession'}`
///  - inbound from an agent of the own session → same-session xmsg ('handback' / 'send')
///  - inbound from another session → from that session to this one ('handback' / 'xsession')
///
/// The session index is built lazily with `build` (only for refs outside the own session) and
/// cached in `idx`; the caller resets `idx` to `None` per publish batch.
pub fn resolve_marker(
    state: &State,
    idx: &mut Option<SessionIndex>,
    build: &mut dyn FnMut() -> SessionIndex,
    m: &Value,
) -> Option<Value> {
    if m.get("type").and_then(Value::as_str) != Some("xmsg") || !truthy(m.get("sid")) || !truthy(m.get("k")) {
        return None;
    }
    let sid = m.get("sid").map(js_string)?;
    let k = m.get("k").map(js_string)?;
    let own = state.sessions.get(&sid);
    let aid = if truthy(m.get("aid")) { m.get("aid").map(js_string).unwrap_or_default() } else { "main".into() };
    let ts = m.get("ts");
    let mut index = |r: &str| -> Option<(String, String)> {
        if idx.is_none() {
            *idx = Some(build());
        }
        idx.as_ref().and_then(|i| i.resolve(r))
    };
    if let Some(to) = m.get("_xto").and_then(Value::as_str) {
        let to = js_trim(to);
        if to.is_empty() || to == "main" {
            return None;
        }
        if own.is_some_and(|s| resolve_agent(s, Some(to)).is_some()) {
            return None;
        }
        let (rs, ra) = index(to)?;
        if rs == sid {
            return None;
        }
        return Some(xmsg(ts, &sid, &aid, &k, &rs, &ra, "xsession"));
    }
    let xin = m.get("_xin").filter(|v| truthy(Some(v)))?;
    let refs = xin.get("refs").and_then(Value::as_array)?;
    let hb = truthy(xin.get("handback"));
    for r in refs {
        // non-string refs never resolve to anything in practice (accepted divergence: skipped)
        let Some(r) = r.as_str() else { continue };
        if r.is_empty() || r == "main" {
            continue;
        }
        if let Some(mine) = own.and_then(|s| resolve_agent(s, Some(r))).filter(|a| a != "main") {
            if mine == aid {
                return None;
            }
            return Some(xmsg(ts, &sid, &mine, &k, &sid, &aid, if hb { "handback" } else { "send" }));
        }
        if let Some((rs, ra)) = index(r) {
            if rs != sid {
                return Some(xmsg(ts, &rs, &ra, &k, &sid, &aid, if hb { "handback" } else { "xsession" }));
            }
        }
    }
    None
}

/// `seenSet(max)`: remembers the last `max` keys.
pub struct SeenSet {
    max: usize,
    set: HashSet<String>,
    order: VecDeque<String>,
}

impl Default for SeenSet {
    fn default() -> Self {
        Self::new(SEEN_MAX)
    }
}

impl SeenSet {
    pub fn new(max: usize) -> Self {
        SeenSet { max, set: HashSet::new(), order: VecDeque::new() }
    }

    /// `add(k)` → false when `k` was already there.
    pub fn add(&mut self, k: &str) -> bool {
        if self.set.contains(k) {
            return false;
        }
        self.set.insert(k.to_string());
        self.order.push_back(k.to_string());
        if self.set.len() > self.max {
            if let Some(old) = self.order.pop_front() {
                self.set.remove(&old);
            }
        }
        true
    }

    pub fn has(&self, k: &str) -> bool {
        self.set.contains(k)
    }

    pub fn len(&self) -> usize {
        self.set.len()
    }

    pub fn is_empty(&self) -> bool {
        self.set.is_empty()
    }
}

// ------------------------------------------------------------ incremental scanner

const PREFILTER: [&str; 4] = ["SendMessage", "\"origin\"", "cross-session-message", "agent-message"];

/// Read position of one transcript.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ScanOffset {
    pub pos: u64,
    /// the next chunk starts inside a line bigger than the budget: drop its first line
    pub skip: bool,
}

/// Scanner counters.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ScanStats {
    pub bytes_read: u64,
    pub parsed: u64,
}

/// `createScanner({budget, seenMax, now})`: reads only what was appended to each main transcript
/// since the last call (a new transcript starts at its end), at most `budget` bytes per call over
/// all files. Lines are string-filtered before JSON parsing; markers are deduped by `k`.
pub struct Scanner {
    budget: u64,
    clock: SharedClock,
    offsets: IndexMap<PathBuf, ScanOffset>,
    seen: SeenSet,
    stats: ScanStats,
}

impl Scanner {
    pub fn new(budget: u64, seen_max: usize, clock: SharedClock) -> Self {
        Scanner { budget, clock, offsets: IndexMap::new(), seen: SeenSet::new(seen_max), stats: ScanStats::default() }
    }

    /// `scan([{sid, file}])` → new markers.
    pub fn scan(&mut self, list: &[(String, PathBuf)]) -> Vec<Value> {
        let mut out = Vec::new();
        let mut left = self.budget;
        let mut live: HashSet<&Path> = HashSet::new();
        for (sid, file) in list {
            if file.as_os_str().is_empty() {
                continue;
            }
            live.insert(file.as_path());
            let Ok(st) = std::fs::metadata(file) else { continue };
            let size = st.len();
            let Some(o) = self.offsets.get_mut(file) else {
                self.offsets.insert(file.clone(), ScanOffset { pos: size, skip: false });
                continue;
            };
            if size < o.pos {
                // truncated / replaced: carry on from its end
                *o = ScanOffset { pos: size, skip: false };
                continue;
            }
            if size == o.pos || left == 0 {
                continue;
            }
            let len = (size - o.pos).min(left);
            let mut buf = vec![0u8; len as usize];
            let read = File::open(file).and_then(|mut f| {
                f.seek(SeekFrom::Start(o.pos))?;
                f.read_exact(&mut buf)
            });
            if read.is_err() {
                continue;
            }
            self.stats.bytes_read += len;
            left -= len;
            let Some(nl) = buf.iter().rposition(|&b| b == b'\n') else {
                // no full line yet: wait for it, unless one line is bigger than the whole budget (skip it)
                if len >= self.budget {
                    o.pos += len;
                    o.skip = true;
                }
                continue;
            };
            o.pos += nl as u64 + 1;
            let text = String::from_utf8_lossy(&buf[..nl]);
            let mut lines = text.split('\n');
            if o.skip {
                lines.next();
                o.skip = false;
            }
            for line in lines {
                if line.is_empty() || !PREFILTER.iter().any(|p| line.contains(p)) {
                    continue;
                }
                let Ok(j) = parse_json(line) else { continue };
                self.stats.parsed += 1;
                if j.get("isSidechain") == Some(&Value::Bool(true)) {
                    continue;
                }
                let p = parse_ts(j.get("timestamp"));
                let ts = if p.is_finite() { p } else { self.clock.now_ms() };
                for m in markers_from_record(&j, sid, "main", Some(ts), ts) {
                    let k = m.get("k").map(js_string).unwrap_or_default();
                    if self.seen.add(&k) {
                        out.push(m);
                    }
                }
            }
        }
        self.offsets.retain(|f, _| live.contains(f.as_path()));
        out
    }

    pub fn offsets(&self) -> &IndexMap<PathBuf, ScanOffset> {
        &self.offsets
    }

    pub fn stats(&self) -> ScanStats {
        self.stats
    }

    pub fn seen(&self) -> &SeenSet {
        &self.seen
    }
}
