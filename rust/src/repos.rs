//! Repo detection (owner: files). Port of lib/repos.mjs: which git checkout a path belongs to, and
//! its branch. Absolute paths stay in this process; what leaves it is [`RepoInfo`]
//! `{ key, name, branch, kind }`: key = sha1(absolute root) cut to 12 hex chars, name = folder name,
//! branch = branch or short sha.
//!
//! Paths follow Node's POSIX `path` module (`isAbsolute` = starts with '/', `resolve` / `dirname` /
//! `basename` as on POSIX), on every platform.

use crate::clock::SharedClock;
use crate::js::{js_regex, js_string, mtime_ms, utf16_len, utf16_prefix};
use crate::redact::short;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::LazyLock;

pub const DIR_CACHE_MAX: usize = 2000;
pub const ROOT_CACHE_MAX: usize = 500;
pub const HEAD_RESTAT_MS: f64 = 5000.0;
pub const MISS_TTL_MS: f64 = 30000.0;
pub const PATHS_MAX: usize = 3;

/// `repoKinds()`.
pub const REPO_KINDS: &[&str] = &["repo", "submodule", "worktree"];

/// What a repo event carries (field order = the JS object).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RepoInfo {
    pub key: String,
    pub name: String,
    pub branch: String,
    pub kind: String,
}

static GITDIR_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^gitdir:\s*(.+?)\s*$", "m"));
static REF_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^ref:\s*(\S+)", ""));
static SHA_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^[0-9a-f]{7,64}$", "i"));
static CD_RE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r#"^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"']+))\s*(?:&&|;|\|\||$)"#, ""));

// ---------------------------------------------------------------------------------------------
// POSIX path helpers (Node's path.posix)

/// `path.isAbsolute(p)` on POSIX.
fn is_absolute(p: &str) -> bool {
    p.starts_with('/')
}

/// `path.resolve(p)` for an absolute `p`: collapse '.', '..', repeated and trailing slashes.
fn normalize_abs(p: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in p.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    format!("/{}", parts.join("/"))
}

/// `path.resolve(base, p)` (base absolute).
fn resolve(base: &str, p: &str) -> String {
    if is_absolute(p) {
        normalize_abs(p)
    } else {
        normalize_abs(&format!("{base}/{p}"))
    }
}

/// `path.dirname(p)` for a normalized absolute `p`.
fn dirname(p: &str) -> String {
    match p.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(i) => p[..i].to_string(),
    }
}

/// `path.basename(p)` for a normalized absolute `p` ("" for "/").
fn basename(p: &str) -> &str {
    p.rsplit('/').next().unwrap_or("")
}

fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// `String.prototype.trim()` (JS whitespace incl. U+FEFF, not U+0085).
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// `fs.readFileSync(f, 'utf8').slice(0, n)`; None when it cannot be read.
fn read_prefix(f: &Path, n: usize) -> Option<String> {
    let bytes = std::fs::read(f).ok()?;
    let s = String::from_utf8_lossy(&bytes);
    Some(utf16_prefix(&s, n).to_string())
}

// ---------------------------------------------------------------------------------------------

/// The `.git` entry of `dir`: a `.git` dir, or a `gitdir: X` file (worktree / submodule).
fn git_entry(dir: &str) -> Option<(String, &'static str)> {
    let g = join(dir, ".git");
    let st = std::fs::metadata(&g).ok()?;
    if st.is_dir() {
        return Some((g, "repo"));
    }
    if !st.is_file() {
        return None;
    }
    let txt = read_prefix(Path::new(&g), 4096)?;
    let m = GITDIR_RE.captures(&txt)?;
    let raw = m.get(1)?.as_str();
    let gitdir = resolve(dir, raw);
    let x = raw.replace('\\', "/");
    // the last of /worktrees/ and /modules/ decides: a submodule of a linked worktree lives in
    // .git/worktrees/<wt>/modules/<name>, a worktree of a submodule in .git/modules/<name>/worktrees/<wt>
    let (w, mo) = (x.rfind("/worktrees/"), x.rfind("/modules/"));
    let kind = match (w, mo) {
        (None, None) => "repo",
        (Some(_), None) => "worktree",
        (None, Some(_)) => "submodule",
        (Some(a), Some(b)) => {
            if a > b {
                "worktree"
            } else {
                "submodule"
            }
        }
    };
    Some((gitdir, kind))
}

/// `readHead(gitdir)`: branch from `<gitdir>/HEAD` (`ref: refs/heads/b` → b, a detached sha → its
/// first 7 chars, lower case), "" when unreadable or neither.
pub fn read_head(gitdir: &Path) -> String {
    let Some(raw) = read_prefix(&gitdir.join("HEAD"), 512) else { return String::new() };
    let txt = js_trim(&raw);
    if let Some(m) = REF_RE.captures(txt) {
        let r = &m[1];
        return r.strip_prefix("refs/heads/").unwrap_or(r).to_string();
    }
    if SHA_RE.is_match(txt) {
        return txt[..7].to_ascii_lowercase();
    }
    String::new()
}

fn head_mtime(gitdir: &str) -> f64 {
    std::fs::metadata(Path::new(gitdir).join("HEAD")).map(|m| mtime_ms(&m)).unwrap_or(-1.0)
}

// ---------------------------------------------------------------------------------------------
// Insertion-ordered map with move-to-end (a JS Map used as an LRU)

struct Ordered<V> {
    map: HashMap<String, (u64, V)>,
    order: BTreeMap<u64, String>,
    seq: u64,
}

impl<V> Ordered<V> {
    fn new() -> Self {
        Self { map: HashMap::new(), order: BTreeMap::new(), seq: 0 }
    }
    fn len(&self) -> usize {
        self.map.len()
    }
    fn has(&self, k: &str) -> bool {
        self.map.contains_key(k)
    }
    /// `map.get(k)` (no reorder).
    fn peek(&self, k: &str) -> Option<&V> {
        self.map.get(k).map(|(_, v)| v)
    }
    fn delete(&mut self, k: &str) -> Option<V> {
        let (s, v) = self.map.remove(k)?;
        self.order.remove(&s);
        Some(v)
    }
    /// `map.delete(k); map.set(k, v)`.
    fn set_last(&mut self, k: &str, v: V) {
        self.delete(k);
        self.seq += 1;
        self.order.insert(self.seq, k.to_string());
        self.map.insert(k.to_string(), (self.seq, v));
    }
    /// Drop the oldest entries until at most `max` remain.
    fn trim(&mut self, max: usize) {
        while self.map.len() > max {
            let Some((_, k)) = self.order.pop_first() else { break };
            self.map.remove(&k);
        }
    }
}

impl<V: Clone> Ordered<V> {
    /// `lruGet`: get and move to the end.
    fn touch(&mut self, k: &str) -> Option<V> {
        let v = self.peek(k)?.clone();
        self.set_last(k, v.clone());
        Some(v)
    }
}

#[derive(Clone, Debug)]
struct Found {
    root: String,
    gitdir: String,
    kind: &'static str,
}

#[derive(Clone, Debug)]
enum DirVal {
    Found(Found),
    /// Outside any repo: cached until this time.
    Miss(f64),
}

#[derive(Clone, Debug)]
struct RootInfo {
    branch: String,
    mtime: f64,
    checked_at: f64,
}

/// `createRepoResolver({ now })`: a resolver with its own caches.
/// - dir → root: LRU of [`DIR_CACHE_MAX`] entries (every dir walked through is cached)
/// - root → branch: HEAD re-stat at most every [`HEAD_RESTAT_MS`]
/// - a missing path (or a dir outside any repo) → None, cached [`MISS_TTL_MS`]
pub struct RepoResolver {
    clock: SharedClock,
    dirs: Ordered<DirVal>,
    roots: Ordered<RootInfo>,
    missing: Ordered<f64>,
    walks: u64,
    head_reads: u64,
}

impl RepoResolver {
    pub fn new(clock: SharedClock) -> Self {
        Self { clock, dirs: Ordered::new(), roots: Ordered::new(), missing: Ordered::new(), walks: 0, head_reads: 0 }
    }

    /// `stats`: (walks, headReads).
    pub fn stats(&self) -> (u64, u64) {
        (self.walks, self.head_reads)
    }

    /// `sizes()`: (dirs, roots).
    pub fn sizes(&self) -> (usize, usize) {
        (self.dirs.len(), self.roots.len())
    }

    fn lru_set(&mut self, k: &str, v: DirVal) {
        self.dirs.set_last(k, v);
        self.dirs.trim(DIR_CACHE_MAX);
    }

    fn root_of(&mut self, dir: &str) -> Option<Found> {
        let t = self.clock.now_ms();
        match self.dirs.touch(dir) {
            Some(DirVal::Found(f)) => return Some(f),
            Some(DirVal::Miss(until)) => {
                if until > t {
                    return None;
                }
                self.dirs.delete(dir);
            }
            None => {}
        }
        self.walks += 1;
        let mut walked: Vec<String> = Vec::new();
        let mut d = dir.to_string();
        let mut found: Option<Found> = None;
        for _ in 0..128 {
            if let Some(DirVal::Found(c)) = self.dirs.touch(&d) {
                found = Some(c);
                break;
            }
            walked.push(d.clone());
            if let Some((gitdir, kind)) = git_entry(&d) {
                found = Some(Found { root: d.clone(), gitdir, kind });
                break;
            }
            let up = dirname(&d);
            if up == d {
                break;
            }
            d = up;
        }
        let val = match &found {
            Some(f) => DirVal::Found(f.clone()),
            None => DirVal::Miss(t + MISS_TTL_MS),
        };
        for w in &walked {
            self.lru_set(w, val.clone());
        }
        found
    }

    fn info(&mut self, r: &Found) -> RootInfo {
        let t = self.clock.now_ms();
        let prev = self.roots.peek(&r.root).cloned();
        if let Some(ri) = &prev {
            if t - ri.checked_at < HEAD_RESTAT_MS {
                return ri.clone();
            }
        }
        let mt = head_mtime(&r.gitdir);
        let ri = match prev {
            Some(mut ri) if mt == ri.mtime => {
                ri.checked_at = t;
                ri
            }
            _ => {
                self.head_reads += 1;
                RootInfo { branch: read_head(Path::new(&r.gitdir)), mtime: mt, checked_at: t }
            }
        };
        self.roots.set_last(&r.root, ri.clone());
        self.roots.trim(ROOT_CACHE_MAX);
        ri
    }

    /// `repoOf(absPath)`: `{ key, name, branch, kind }` of the checkout holding `abs_path`, or None.
    pub fn repo_of(&mut self, abs_path: &str) -> Option<RepoInfo> {
        if abs_path.is_empty() || !is_absolute(abs_path) {
            return None;
        }
        let p = normalize_abs(abs_path);
        let t = self.clock.now_ms();
        if let Some(&m) = self.missing.peek(&p) {
            if m > t {
                return None;
            }
            self.missing.delete(&p);
        }
        let is_dir = |x: &str| -> i8 {
            match std::fs::metadata(x) {
                Ok(m) if m.is_dir() => 1,
                Ok(_) => 0,
                Err(_) => -1,
            }
        };
        let k = if self.dirs.has(&p) { 1 } else { is_dir(&p) };
        let dir = if k == 1 {
            p.clone()
        } else if k == 0 || is_dir(&dirname(&p)) == 1 {
            dirname(&p) // a file, or a file about to be written
        } else {
            self.missing.set_last(&p, t + MISS_TTL_MS);
            self.missing.trim(ROOT_CACHE_MAX);
            return None;
        };
        let r = self.root_of(&dir)?;
        let ri = self.info(&r);
        let digest = Sha1::digest(r.root.as_bytes());
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        let base = basename(&r.root);
        Some(RepoInfo {
            key: hex[..12].to_string(),
            name: short(if base.is_empty() { &r.root } else { base }, 40),
            branch: short(&ri.branch, 60),
            kind: r.kind.to_string(),
        })
    }
}

/// `leadingCd(command)`: `cd <abs>` at the start of a shell command (quoted or not), else "".
pub fn leading_cd(command: &str) -> String {
    let Some(m) = CD_RE.captures(command) else { return String::new() };
    let p = m.get(1).or_else(|| m.get(2)).or_else(|| m.get(3)).map(|x| x.as_str()).unwrap_or("");
    if is_absolute(p) {
        p.to_string()
    } else {
        String::new()
    }
}

/// `toolPaths(tool, input, cwd)`: absolute paths a tool call works in (server side only; never put
/// in events). Tool paths first (≤ PATHS_MAX - 1), the session cwd last, ≤ PATHS_MAX in all.
pub fn tool_paths(tool: &str, input: &Value, cwd: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |p: Option<&Value>| {
        let Some(Value::String(p)) = p else { return };
        if p.is_empty() || utf16_len(p) > 4096 || !is_absolute(p) {
            return;
        }
        if !out.contains(p) {
            out.push(p.clone());
        }
    };
    let field = |k: &str| input.as_object().and_then(|o| o.get(k));
    match tool {
        "Read" | "Edit" | "Write" | "MultiEdit" => add(field("file_path")),
        "NotebookEdit" => add(field("notebook_path")),
        "Glob" | "Grep" => add(field("path")),
        "Bash" => {
            // String(i.command || '')
            let cmd = match field("command") {
                Some(v) if crate::js::truthy(Some(v)) => js_string(v),
                _ => String::new(),
            };
            add(Some(&Value::String(leading_cd(&cmd))));
        }
        _ => {}
    }
    out.truncate(PATHS_MAX - 1);
    if is_absolute(cwd) && !out.iter().any(|x| x == cwd) {
        out.push(cwd.to_string());
    }
    out.truncate(PATHS_MAX);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn posix_path_helpers() {
        assert_eq!(normalize_abs("/a//b/./c/../d/"), "/a/b/d");
        assert_eq!(normalize_abs("/.."), "/");
        assert_eq!(resolve("/r/x", "../.git/modules/x"), "/r/.git/modules/x");
        assert_eq!(resolve("/r/x", "/abs/g"), "/abs/g");
        assert_eq!(dirname("/a/b"), "/a");
        assert_eq!(dirname("/a"), "/");
        assert_eq!(dirname("/"), "/");
        assert_eq!(basename("/a/b"), "b");
        assert_eq!(basename("/"), "");
    }
}
