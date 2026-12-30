//! Hook / transcript → lab event mapping (owner: model). Port of lib/mapping.mjs.
//!
//! Every event source builds a raw `serde_json::Value` and goes through [`sanitize`].

use crate::event::{JobNews, LabEvent, Lines, Progress, RepoRef, Tokens, EVENT_TYPES};
use crate::js::{is_finite, js_regex, js_round, js_string, num, truthy, utf16_prefix, JsNum};
use crate::redact::{short, short_line, short_value, NAME_MAX};
use indexmap::IndexMap;
use regex::Regex;
use serde_json::{Map, Value};
use std::sync::LazyLock;

/// STATIONS (order matters: the browser lays them out by index).
pub const STATIONS: &[&str] = &[
    "microscope", // read / search files
    "computer",   // edit files
    "flask",      // run a shell command
    "centrifuge", // test / build commands
    "antenna",    // web search / fetch
    "rocket",     // push / deploy / publish commands
    "tube",       // MCP tools: pneumatic document tube
    "summon",     // launch a sub-agent (Agent / Task)
    "talk",       // agents talking (SendMessage / final report)
    "console",    // thinking / other tools
    "coffee",     // idle: coffee corner
    "waiting",    // waiting for permission / approval
    "recycle",    // context compaction
];

/// PROMPT_SOURCES.
pub const PROMPT_SOURCES: &[&str] = &["telegram", "terminal", "channel", "task", "watch"];

/// TOOL_TABLE (station → tool names).
pub const TOOL_TABLE: &[(&str, &[&str])] = &[
    ("microscope", &["Read", "Grep", "Glob", "LS", "NotebookRead", "LSP"]),
    ("computer", &["Edit", "Write", "MultiEdit", "NotebookEdit"]),
    ("flask", &["Bash", "PowerShell", "BashOutput", "Monitor"]),
    ("antenna", &["WebSearch", "WebFetch"]),
    ("tube", &["mcp__*"]),
    ("summon", &["Agent", "Task"]),
    ("talk", &["SendMessage", "SubagentHandback"]),
];

fn tools_of(station: &str) -> &'static [&'static str] {
    TOOL_TABLE.iter().find(|(s, _)| *s == station).map(|(_, t)| *t).unwrap_or(&[])
}

/// One rocket / centrifuge trigger: example (guide + tests) and a JS pattern matched at a segment start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Trigger {
    pub example: &'static str,
    pub re: &'static str,
}

const PFX: &str = r"(?:(?:npx|bunx|pnpm\s+exec|pnpm\s+dlx)\s+)?";
const NOT_VIEWER: &str = r"(?!(?:echo|cat|printf|grep|rg|less|head|tail|type|more)\s)";

/// ROCKET_TRIGGERS (verbatim; entries starting with NOT_VIEWER are matched by hand, see [`bash_station`]).
pub const ROCKET_TRIGGERS: &[Trigger] = &[
    Trigger { example: "git push", re: r"git\s+(?:-C\s+\S+\s+)?push\b" },
    Trigger { example: "gh pr merge", re: r"gh\s+pr\s+merge\b" },
    Trigger { example: "gh release create", re: r"gh\s+release\s+create\b" },
    Trigger { example: "npm publish", re: r"(?:npm|pnpm|yarn)\s+publish\b" },
    Trigger { example: "firebase deploy", re: r"firebase\s+deploy\b" },
    Trigger { example: "supabase functions deploy", re: r"supabase\s+functions\s+deploy\b" },
    Trigger { example: "supabase db push", re: r"supabase\s+db\s+push\b" },
    Trigger { example: "vercel --prod", re: r"vercel\b" },
    Trigger { example: "netlify deploy", re: r"netlify\s+deploy\b" },
    Trigger { example: "fly deploy", re: r"(?:fly|flyctl)\s+deploy\b" },
    Trigger { example: "wrangler deploy", re: r"wrangler\s+(?:deploy|publish)\b" },
    Trigger { example: "docker push", re: r"docker\s+push\b" },
    Trigger { example: "kubectl apply", re: r"kubectl\s+apply\b" },
    Trigger { example: "helm upgrade", re: r"helm\s+(?:install|upgrade)\b" },
    Trigger { example: "terraform apply", re: r"terraform\s+apply\b" },
    Trigger {
        example: "mytool deploy",
        re: concat!(r"(?!(?:echo|cat|printf|grep|rg|less|head|tail|type|more)\s)", r"[\w.-]+\s+deploy(?:\s|$)"),
    },
    Trigger {
        example: "bash deploy.sh",
        re: r"(?:(?:bash|sh|zsh|pwsh|powershell|node|python3?|deno\s+run)\s+(?:-\S+\s+)*)?[\w./\\-]*deploy[\w-]*\.(?:sh|ps1|mjs|js|py)\b",
    },
];

/// TEST_TRIGGERS: commands that spin the centrifuge (test / build).
pub const TEST_TRIGGERS: &[Trigger] = &[
    Trigger { example: "npm test", re: r"(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck|check)\b" },
    Trigger { example: "vitest", re: r"(?:jest|vitest|mocha|pytest|tsc|eslint|playwright\s+test)\b" },
    Trigger { example: "node --test", re: r"node\s+--test\b" },
    Trigger { example: "cargo test", re: r"(?:deno|go|cargo|dotnet|mvn|gradle|flutter|swift)\s+(?:test|build)\b" },
    Trigger { example: "./gradlew build", re: r"\.?\/?gradlew\b" },
    Trigger { example: "make", re: r"make(?:\s|$)" },
    Trigger { example: "docker build .", re: r"docker\s+(?:compose\s+)?build\b" },
    Trigger { example: "python -m pytest", re: r"python3?\s+-m\s+(?:pytest|unittest)\b" },
];

/// `anchored(list)` = `^PFX(?:a|b|…)` /i. The Rust regex crate has no lookahead, so a trigger that
/// starts with NOT_VIEWER is split off and matched by [`Anchored::test`] by hand.
struct Anchored {
    plain: Option<Regex>,
    /// rest-of-pattern after NOT_VIEWER, anchored with `^`.
    not_viewer: Vec<Regex>,
}

static PFX_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(&format!("^{}", &PFX[3..PFX.len() - 2]), "i"));
static VIEWER_RE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(&format!("^{}", &NOT_VIEWER[3..NOT_VIEWER.len() - 1]), "i"));

impl Anchored {
    fn new(list: &[Trigger]) -> Self {
        let plain: Vec<&str> = list.iter().filter(|t| !t.re.starts_with(NOT_VIEWER)).map(|t| t.re).collect();
        let not_viewer = list
            .iter()
            .filter_map(|t| t.re.strip_prefix(NOT_VIEWER))
            .map(|rest| js_regex(&format!("^(?:{rest})"), "i"))
            .collect();
        let plain = (!plain.is_empty()).then(|| js_regex(&format!("^{PFX}(?:{})", plain.join("|")), "i"));
        Self { plain, not_viewer }
    }
    fn test(&self, s: &str) -> bool {
        if self.plain.as_ref().is_some_and(|re| re.is_match(s)) {
            return true;
        }
        if self.not_viewer.is_empty() {
            return false;
        }
        // PFX is optional: try right after the prefix (when there is one), then at the start.
        let mut starts = Vec::with_capacity(2);
        if let Some(m) = PFX_RE.find(s) {
            starts.push(m.end());
        }
        starts.push(0);
        starts.into_iter().any(|at| {
            let rest = &s[at..];
            !VIEWER_RE.is_match(rest) && self.not_viewer.iter().any(|re| re.is_match(rest))
        })
    }
}

static DEPLOY_RE: LazyLock<Anchored> = LazyLock::new(|| Anchored::new(ROCKET_TRIGGERS));
static TEST_RE: LazyLock<Anchored> = LazyLock::new(|| Anchored::new(TEST_TRIGGERS));
static SKIP_HEAD: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"^(cd|pushd|popd|set|export|source|\.|echo|sleep|true)$", "i"));
static SEG_SPLIT: LazyLock<Regex> = LazyLock::new(|| js_regex(r"&&|\|\||;|\||\n", ""));
static TG_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r#"<channel\b[^>]*source="(?:plugin:)?telegram"#, "i"));
static CHANNEL_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<channel\b", "i"));
static RAN_OUT_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<event>\[Monitor expired\b", ""));
static HOST_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/:?#\s]+)", "i"));
static WAITING_RE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"waiting for your input", "i"));
/// The words of git for a push that did not get through, and for one that did.
static PUSH_REFUSED: LazyLock<Regex> = LazyLock::new(|| {
    js_regex(
        r"^\s*! \[|^error: failed to push|^hint: (?:Updates were rejected|See the 'Note about fast-forwards')|^fatal: (?:Could not read from remote|unable to access|Authentication failed|The current branch .+ has no upstream)",
        "",
    )
});
static PUSH_WENT: LazyLock<Regex> = LazyLock::new(|| {
    js_regex(
        r"^\s*(?:[*+] )?(?:\[new [a-z]+\]|[0-9a-f]{7,}\.{2,3}[0-9a-f]{7,})\s+(\S+)\s+-> (\S+)|^Everything up-to-date",
        "",
    )
});

// ---------------------------------------------------------------------------------------------
// small JS helpers

/// JS `\s` / `String.prototype.trim` whitespace.
fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `o[k]` for a JSON object (anything else → undefined).
fn get<'a>(o: &'a Value, k: &str) -> Option<&'a Value> {
    o.as_object()?.get(k)
}

/// `a || b || …` over properties of `o`: the first truthy one.
fn first_truthy<'a>(o: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().filter_map(|k| get(o, k)).find(|v| truthy(Some(v)))
}

/// `String(v || '')`.
fn text_or_empty(v: Option<&Value>) -> String {
    if truthy(v) {
        js_string(v.unwrap())
    } else {
        String::new()
    }
}

/// `x ?? y` (undefined / null → y).
fn nullish<'a>(x: Option<&'a Value>, y: Option<&'a Value>) -> Option<&'a Value> {
    match x {
        None | Some(Value::Null) => y,
        some => some,
    }
}

/// A JS number as a JSON value (integral → integer text).
fn jnum(x: f64) -> Value {
    serde_json::to_value(JsNum(x)).unwrap_or(Value::Null)
}

fn s(x: &str) -> Value {
    Value::String(x.to_string())
}

static EMPTY: LazyLock<Value> = LazyLock::new(|| Value::Object(Map::new()));

/// `input = {}` default parameter: undefined → `{}`.
fn input_or_empty(v: Option<&Value>) -> &Value {
    v.unwrap_or(&EMPTY)
}

// ---------------------------------------------------------------------------------------------
// public mapping functions

/// `segments(command)`: split a shell command into its pipeline / list parts.
pub fn segments(command: &str) -> Vec<String> {
    SEG_SPLIT.split(command).map(|x| js_trim(x).trim_start_matches('(').to_string()).filter(|x| !x.is_empty()).collect()
}

/// `bashStation(command)`: 'rocket' | 'centrifuge' | 'flask'.
pub fn bash_station(command: &str) -> String {
    let segs = segments(command);
    if segs.iter().any(|x| DEPLOY_RE.test(x)) {
        return "rocket".into();
    }
    if segs.iter().any(|x| TEST_RE.test(x)) {
        return "centrifuge".into();
    }
    "flask".into()
}

/// `pushRefused(output)`: was the last push in this output refused? A pipe (`git push 2>&1 | tail -1`) hides
/// the exit code of git, not what it says. After a refusal only a later push counts, not the branches of a
/// fetch (`main -> origin/main`).
pub fn push_refused(output: &str) -> bool {
    let mut refused = false;
    for line in output.split('\n') {
        if PUSH_REFUSED.is_match(line) {
            refused = true;
        } else if refused {
            refused = PUSH_WENT
                .captures(line)
                .is_none_or(|m| m.get(2).is_some_and(|to| to.as_str().ends_with(&format!("/{}", &m[1]))));
        }
    }
    refused
}

/// `stationFor(tool, input = {})`.
pub fn station_for(tool: &str, input: &Value) -> String {
    let t = tool;
    if tools_of("microscope").contains(&t) {
        return "microscope".into();
    }
    if tools_of("computer").contains(&t) {
        return "computer".into();
    }
    if tools_of("flask").contains(&t) {
        return if t == "Bash" || t == "PowerShell" {
            bash_station(&text_or_empty(if truthy(Some(input)) { get(input, "command") } else { None }))
        } else {
            "flask".into()
        };
    }
    if tools_of("antenna").contains(&t) {
        return "antenna".into();
    }
    if tools_of("summon").contains(&t) {
        return "summon".into();
    }
    if tools_of("talk").contains(&t) {
        return "talk".into();
    }
    if t.starts_with("mcp__") {
        return "tube".into();
    }
    "console".into()
}

/// `promptSource(text)` → one of PROMPT_SOURCES (judged from the wrapper markup only).
pub fn prompt_source(text: &str) -> String {
    let s = utf16_prefix(text, 400);
    if s.starts_with("<task-notification>") {
        // a notice of Claude Code itself: a watch ran out, or it saw something / background work ended
        if RAN_OUT_RE.is_match(utf16_prefix(text, 2000)) { "watch" } else { "task" }.into()
    } else if TG_RE.is_match(s) {
        "telegram".into()
    } else if CHANNEL_RE.is_match(s) {
        "channel".into()
    } else {
        "terminal".into()
    }
}

/// `talkInfo(tool, input = {}, fromAid = 'main')` → `{talkTo, talkKind}` or None.
pub fn talk_info(tool: &str, input: &Value, from_aid: &str) -> Option<Value> {
    if !tools_of("talk").contains(&tool) {
        return None;
    }
    let mut m = Map::new();
    if from_aid == "main" {
        let to = first_truthy(input, &["to", "recipient", "agent_id", "agentId"]);
        m.insert("talkTo".into(), s(&if to.is_some() { short_value(to, 64) } else { String::new() }));
        m.insert("talkKind".into(), s("task"));
    } else {
        m.insert("talkTo".into(), s("main"));
        m.insert("talkKind".into(), s("report"));
    }
    Some(Value::Object(m))
}

/// `baseName(p)` (callers pass `String(p || '')`).
fn base_name(p: &str) -> String {
    let s = p.trim_end_matches(['\\', '/']);
    let last = s.rsplit(['\\', '/']).next().unwrap_or("");
    if last.is_empty() { s } else { last }.to_string()
}

const MULTI_WORD: &[&str] = &[
    "git", "npm", "pnpm", "yarn", "npx", "bun", "docker", "supabase", "deno", "cargo", "go", "gh", "kubectl", "dotnet",
    "pip", "uv",
];

/// `/^[A-Za-z][\w:.+-]{0,30}$/.test(w) && !/[=]/.test(w)`.
fn safe_word(w: &str) -> bool {
    let b = w.as_bytes();
    !b.is_empty()
        && b.len() <= 31
        && b[0].is_ascii_alphabetic()
        && b[1..].iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b':' | b'.' | b'+' | b'-'))
}

/// `/^[A-Za-z_][A-Za-z0-9_]*=/`.
fn is_env_assign(w: &str) -> bool {
    let b = w.as_bytes();
    if b.is_empty() || !(b[0].is_ascii_alphabetic() || b[0] == b'_') {
        return false;
    }
    match b.iter().position(|c| !(c.is_ascii_alphanumeric() || *c == b'_')) {
        Some(i) => b[i] == b'=',
        None => false,
    }
}

/// `commandHead(command)`: first word(s) of a shell command, never arguments that could hold data.
pub fn command_head(command: &str) -> String {
    let segs = segments(command);
    let seg = segs
        .iter()
        .find(|x| !SKIP_HEAD.is_match(x.split(is_js_ws).next().unwrap_or("")))
        .or(segs.first())
        .map(String::as_str)
        .unwrap_or("");
    let words: Vec<&str> = seg.split(is_js_ws).filter(|w| !w.is_empty()).collect();
    let mut i = 0;
    while i < words.len() && is_env_assign(words[i]) {
        i += 1;
    }
    let w_i = words.get(i).copied().unwrap_or("");
    if ["npx", "bunx", "pnpx"].iter().any(|x| x.eq_ignore_ascii_case(w_i))
        && words.get(i + 1).is_some_and(|w| !w.starts_with('-'))
    {
        i += 1;
    }
    let mut first: String = words.get(i).copied().unwrap_or("").to_string();
    if let Some(q) = first.chars().next().filter(|c| *c == '"' || *c == '\'') {
        let whole = words[i..].join(" ");
        if let Some(end) = whole[1..].find(q).map(|e| e + 1) {
            first = whole[1..end].to_string();
        }
    }
    // .replace(/^["']|["']$/g, '')
    let mut f: &str = &first;
    if let Some(r) = f.strip_prefix(['"', '\'']) {
        f = r;
    }
    if let Some(r) = f.strip_suffix(['"', '\'']) {
        f = r;
    }
    let mut first = base_name(f);
    if first.len() >= 4
        && first.is_char_boundary(first.len() - 4)
        && first[first.len() - 4..].eq_ignore_ascii_case(".exe")
    {
        first.truncate(first.len() - 4);
    }
    if !safe_word(&first) {
        return "shell".into();
    }
    let mut out: Vec<String> = vec![first.clone()];
    if MULTI_WORD.contains(&first.to_lowercase().as_str()) {
        let mut j = i + 1;
        while j < words.len() && out.len() < 3 {
            let w = words[j];
            if w == "-C" {
                j += 2;
                continue;
            }
            if w.starts_with('-') {
                j += 1;
                continue;
            }
            if !safe_word(w) || w.contains('/') || w.contains('\\') {
                break;
            }
            out.push(w.to_string());
            if !["run", "functions", "release", "db", "repo", "pr"].contains(&w) {
                break;
            }
            j += 1;
        }
    }
    out.join(" ")
}

fn host_of(url: &str) -> String {
    HOST_RE.captures(url).and_then(|c| c.get(1)).map(|m| m.as_str().to_string()).unwrap_or_else(|| "web".into())
}

/// `summarize(tool, input = {})`: short, redacted, human-readable summary of a tool call.
pub fn summarize(tool: &str, input: &Value) -> String {
    let t = tool;
    let i = input; // non-objects behave as {} through `get`
    match t {
        "Read" | "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "NotebookRead" => {
            let r = short(&base_name(&text_or_empty(first_truthy(i, &["file_path", "notebook_path", "path"]))), 32);
            if r.is_empty() {
                t.to_string()
            } else {
                r
            }
        }
        "Grep" => {
            let p = text_or_empty(get(i, "pattern"));
            short(&format!("/{}/", utf16_prefix(&p, 24)), 30)
        }
        "Glob" => short(&text_or_empty(get(i, "pattern")), 30),
        "LS" => short(&base_name(&text_or_empty(get(i, "path"))), 30),
        "Bash" | "PowerShell" => command_head(&text_or_empty(get(i, "command"))),
        "BashOutput" | "Monitor" => "output".into(),
        "WebSearch" => short_or(first_truthy(i, &["query"]), "search", 32),
        "WebFetch" => host_of(&text_or_empty(get(i, "url"))),
        "Agent" | "Task" => short_or(first_truthy(i, &["description", "subagent_type"]), "sub-agent", NAME_MAX),
        "TodoWrite" => "todo".into(),
        "SendMessage" | "SubagentHandback" => String::new(),
        "Skill" => short_or(first_truthy(i, &["skill"]), "skill", 30),
        _ => {
            if t.starts_with("mcp__") {
                let parts: Vec<&str> = t.split("__").collect();
                let server = parts.get(1).copied().unwrap_or("");
                let server = strip_prefix_ci(server, "claude_ai_")
                    .or_else(|| strip_prefix_ci(server, "plugin_"))
                    .unwrap_or(server);
                let rest = if parts.len() > 2 { parts[2..].join("_") } else { String::new() };
                short(&format!("{server}:{rest}"), 40)
            } else {
                short(t, 30)
            }
        }
    }
}

fn strip_prefix_ci<'a>(s: &'a str, p: &str) -> Option<&'a str> {
    (s.len() >= p.len() && s.is_char_boundary(p.len()) && s[..p.len()].eq_ignore_ascii_case(p)).then(|| &s[p.len()..])
}

/// `short(v || fallback, max)`.
fn short_or(v: Option<&Value>, fallback: &str, max: usize) -> String {
    match v {
        Some(v) if truthy(Some(v)) => short_value(Some(v), max),
        _ => short(fallback, max),
    }
}

fn count_lines(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::String(s)) if !s.is_empty() => (s.matches('\n').count() + 1) as f64,
        _ => 0.0,
    }
}

fn lines_value(add: f64, del: f64) -> Value {
    let mut m = Map::new();
    m.insert("add".into(), jnum(add));
    m.insert("del".into(), jnum(del));
    Value::Object(m)
}

/// `lineDelta(tool, input = {})` → `{add, del}` or None.
pub fn line_delta(tool: &str, input: &Value) -> Option<Value> {
    let i = input;
    match tool {
        "Write" => Some(lines_value(count_lines(get(i, "content")), 0.0)),
        "Edit" => Some(lines_value(count_lines(get(i, "new_string")), count_lines(get(i, "old_string")))),
        "MultiEdit" => {
            let (mut add, mut del) = (0.0, 0.0);
            if let Some(Value::Array(edits)) = get(i, "edits") {
                for e in edits {
                    add += count_lines(get(e, "new_string"));
                    del += count_lines(get(e, "old_string"));
                }
            }
            Some(lines_value(add, del))
        }
        _ => None,
    }
}

/// `isAgentTool(tool)`.
pub fn is_agent_tool(tool: &str) -> bool {
    tools_of("summon").contains(&tool)
}

// ---------------------------------------------------------------------------------------------
// normalizeHook

/// Sub-agent meta lookup for [`normalize_hook`] (`opts.readMeta(agentId, payload)`).
pub type ReadMeta<'a> = &'a dyn Fn(&str, &Value) -> Option<crate::meta::AgentMeta>;

/// A JS object literal under construction: `None` = a key that holds `undefined`
/// (it keeps its position when set later, and is dropped from the output like JSON.stringify).
#[derive(Default)]
struct Obj(IndexMap<String, Option<Value>>);

impl Obj {
    fn set(&mut self, k: &str, v: Option<Value>) {
        if let Some(slot) = self.0.get_mut(k) {
            *slot = v;
        } else {
            self.0.insert(k.to_string(), v);
        }
    }
    fn put(mut self, k: &str, v: Option<Value>) -> Self {
        self.set(k, v);
        self
    }
    fn get(&self, k: &str) -> Option<&Value> {
        self.0.get(k).and_then(Option::as_ref)
    }
    fn truthy(&self, k: &str) -> bool {
        truthy(self.get(k))
    }
    fn into_value(self) -> Value {
        Value::Object(self.0.into_iter().filter_map(|(k, v)| v.map(|v| (k, v))).collect())
    }
}

/// `normalizeHook(p, opts)`: a Claude Code hook payload → raw lab events (parity + future native hook).
/// `ts` is the wall clock; see [`normalize_hook_at`].
pub fn normalize_hook(p: &Value, read_meta: Option<ReadMeta<'_>>) -> Vec<Value> {
    use crate::clock::Clock;
    normalize_hook_at(p, read_meta, crate::clock::RealClock.now_ms())
}

/// `normalizeHook(p, {now, readMeta})`.
pub fn normalize_hook_at(p: &Value, read_meta: Option<ReadMeta<'_>>, now: f64) -> Vec<Value> {
    let mut evs = normalize_hook_raw(p, read_meta, now);
    // every hook payload carries the session's permission mode
    if let Some(pm) = perm_mode(get(p, "permission_mode")) {
        for e in evs.iter_mut() {
            e.set("perm", Some(Value::String(pm.clone())));
        }
    }
    if truthy(get(p, "agent_id")) && !evs.is_empty() {
        let agent_id = js_string(get(p, "agent_id").unwrap());
        let mut meta = None;
        if let Some(rm) = read_meta {
            if evs.iter().any(|e| e.get("type").and_then(Value::as_str) != Some("agent_start") || !e.truthy("label")) {
                meta = rm(&agent_id, p);
            }
        }
        let p_agent_type = get(p, "agent_type").filter(|v| truthy(Some(v)));
        for e in evs.iter_mut() {
            if e.get("aid").and_then(Value::as_str) == Some("main") {
                continue;
            }
            if let Some(m) = &meta {
                if !e.truthy("label") && !m.description.is_empty() {
                    e.set("label", Some(s(&short(&m.description, NAME_MAX))));
                }
            }
            let meta_type = meta.as_ref().map(|m| m.agent_type.as_str()).filter(|t| !t.is_empty());
            if !e.truthy("agentType") && (p_agent_type.is_some() || meta_type.is_some()) {
                let v = match p_agent_type {
                    Some(v) => short_value(Some(v), 30),
                    None => short(meta_type.unwrap(), 30),
                };
                e.set("agentType", Some(s(&v)));
            }
            if let Some(m) = &meta {
                if let Some(id) = m.tool_use_id.as_deref().filter(|x| !x.is_empty()) {
                    if !e.truthy("parentToolUseId") {
                        e.set("parentToolUseId", Some(s(&short(id, 80))));
                    }
                }
                if !e.truthy("phase") && !m.phase.is_empty() {
                    e.set("phase", Some(s(&short(&m.phase, 24))));
                }
                if !e.truthy("batch") && !m.batch.is_empty() {
                    e.set("batch", Some(s(&short(&m.batch, 24))));
                }
            }
        }
    }
    evs.into_iter().map(Obj::into_value).collect()
}

fn normalize_hook_raw(p: &Value, read_meta: Option<ReadMeta<'_>>, now: f64) -> Vec<Obj> {
    if !p.is_object() {
        return Vec::new(); // arrays fall through to `default` in JS as well (no hook_event_name)
    }
    let sid = if truthy(get(p, "session_id")) { js_string(get(p, "session_id").unwrap()) } else { "session".into() };
    let name = text_or_empty(get(p, "hook_event_name"));
    let aid = if truthy(get(p, "agent_id")) { js_string(get(p, "agent_id").unwrap()) } else { "main".into() };
    let cwd = truthy(get(p, "cwd")).then(|| s(&base_name(&js_string(get(p, "cwd").unwrap()))));
    let base = || {
        Obj::default()
            .put("ts", Some(jnum(now)))
            .put("sid", Some(s(&sid)))
            .put("aid", Some(s(&aid)))
            .put("cwd", cwd.clone())
    };
    let tool: Option<String> = truthy(get(p, "tool_name")).then(|| js_string(get(p, "tool_name").unwrap()));
    let tool_s = tool.clone().unwrap_or_default();
    let tool_v = tool.as_deref().map(s);
    let tool_input = get(p, "tool_input");
    let input = input_or_empty(tool_input);
    let tool_use_id = get(p, "tool_use_id").cloned();
    let agent_or = || if truthy(get(p, "agent_id")) { js_string(get(p, "agent_id").unwrap()) } else { "agent".into() };
    let short_or_field = |k: &str, fb: &str, max: usize| short_or(get(p, k).filter(|v| truthy(Some(v))), fb, max);
    match name.as_str() {
        "SessionStart" => vec![base()
            .put("aid", Some(s("main")))
            .put("type", Some(s("session")))
            .put("summary", Some(s(&short_or_field("source", "start", 20))))],
        "UserPromptSubmit" => vec![base()
            .put("aid", Some(s("main")))
            .put("type", Some(s("prompt")))
            .put("summary", Some(s("")))
            .put("source", Some(s(&prompt_source(&text_or_empty(get(p, "prompt"))))))],
        "PreToolUse" => {
            let mut ev = base()
                .put("type", Some(s("tool_start")))
                .put("tool", tool_v.clone())
                .put("station", Some(s(&station_for(&tool_s, input))))
                .put("summary", Some(s(&summarize(&tool_s, input))))
                .put("toolUseId", tool_use_id);
            if is_agent_tool(&tool_s) {
                ev.set("spawnLabel", Some(s(&summarize(&tool_s, input))));
                let st = tool_input.filter(|v| truthy(Some(v))).and_then(|v| get(v, "subagent_type"));
                if truthy(st) {
                    ev.set("spawnType", Some(s(&short_value(st, 30))));
                }
            }
            if let Some(ld) = line_delta(&tool_s, input) {
                ev.set("lines", Some(ld));
            }
            if let Some(Value::Object(talk)) = talk_info(&tool_s, input, &aid) {
                for (k, v) in talk {
                    ev.set(&k, Some(v));
                }
                // a sub-agent's SendMessage target (talkTo is always 'main' for it): only used by
                // the server to spot messages to other sessions, dropped by sanitize
                if aid != "main" && tool_input.is_some_and(|v| v.is_object() || v.is_array()) {
                    let ti = tool_input.unwrap();
                    let xto = first_truthy(ti, &["to"]).or_else(|| get(ti, "recipient"));
                    if let Some(x) = xto.and_then(Value::as_str).filter(|x| !x.is_empty() && *x != "main") {
                        ev.set("_xto", Some(s(&short(x, 64))));
                    }
                }
            }
            vec![ev]
        }
        "PostToolUse" | "PostToolUseFailure" => {
            let station = station_for(&tool_s, input);
            let r = get(p, "tool_response").filter(|r| r.is_object() || r.is_array());
            let failed = name == "PostToolUseFailure"
                || r.is_some_and(|r| {
                    let is = |k: &str, b: bool| get(r, k) == Some(&Value::Bool(b));
                    let said = |k: &str| text_or_empty(get(r, k));
                    is("is_error", true)
                        || is("isError", true)
                        || is("success", false)
                        || get(r, "exit_code").and_then(num).is_some_and(|c| c != 0.0)
                        || is("interrupted", true)
                        || (station == "rocket" && push_refused(&format!("{}\n{}", said("stdout"), said("stderr"))))
                });
            // a call that goes on in the background is over, its command is not: nobody knows yet how that ends
            let goes_on = !failed && truthy(r.and_then(|r| get(r, "backgroundTaskId")));
            let mut evs = vec![base()
                .put("type", Some(s("tool_end")))
                .put("tool", tool_v)
                .put("station", Some(s(&station)))
                .put("summary", Some(s(&summarize(&tool_s, input))))
                .put("ok", (!goes_on).then_some(Value::Bool(!failed)))
                .put("toolUseId", tool_use_id)];
            // the answer to a workflow launch names the run
            let of = |k: &str| get(p, "tool_response").and_then(|r| get(r, k)).filter(|v| truthy(Some(v)));
            if let (true, Some(run), Some(label)) =
                (name == "PostToolUse" && tool_s == "Workflow", of("runId"), of("workflowName"))
            {
                evs.push(
                    base()
                        .put("aid", Some(s("main")))
                        .put("type", Some(s("workflow")))
                        .put("batch", Some(s(&short_value(Some(run), 24))))
                        .put("label", Some(s(&short_value(Some(label), 48)))),
                );
            }
            evs
        }
        "PermissionRequest" => {
            let summary = if tool.is_some() { summarize(&tool_s, input) } else { String::new() };
            vec![base().put("type", Some(s("wait"))).put("tool", tool_v).put("summary", Some(s(&summary)))]
        }
        "Notification" => {
            let nt = text_or_empty(get(p, "notification_type"));
            let msg = text_or_empty(get(p, "message"));
            if nt == "idle_prompt" || WAITING_RE.is_match(&msg) {
                vec![base()
                    .put("aid", Some(s("main")))
                    .put("type", Some(s("stop")))
                    .put("summary", Some(s("")))
                    .put("silent", Some(Value::Bool(true)))]
            } else {
                vec![base()
                    .put("aid", Some(s("main")))
                    .put("type", Some(s("wait")))
                    .put("summary", Some(s(&short(&msg, 48))))]
            }
        }
        "SubagentStart" => {
            let id = agent_or();
            let mut label: Option<String> = None;
            let mut phase: Option<String> = None;
            let mut batch: Option<String> = None;
            let mut agent_type: Option<Value> =
                get(p, "agent_type").filter(|v| truthy(Some(v))).map(|v| s(&js_string(v)));
            if let Some(rm) = read_meta {
                if let Some(m) = rm(&id, p) {
                    label = Some(m.description.clone());
                    if agent_type.is_none() && !m.agent_type.is_empty() {
                        agent_type = Some(s(&m.agent_type));
                    }
                    phase = Some(m.phase.clone());
                    batch = Some(m.batch.clone());
                }
            }
            let sh = |x: Option<String>, n: usize| x.filter(|x| !x.is_empty()).map(|x| s(&short(&x, n)));
            vec![base()
                .put("aid", Some(s(&id)))
                .put("type", Some(s("agent_start")))
                .put("label", sh(label, NAME_MAX))
                .put("agentType", agent_type.map(|v| s(&short_value(Some(&v), 30))))
                .put("phase", sh(phase, 24))
                .put("batch", sh(batch, 24))]
        }
        "SubagentStop" => vec![base().put("aid", Some(s(&agent_or()))).put("type", Some(s("agent_stop")))],
        "StopFailure" => {
            vec![base().put("aid", Some(s("main"))).put("type", Some(s("stop"))).put("ok", Some(Value::Bool(false)))]
        }
        "Stop" => vec![base().put("aid", Some(s("main"))).put("type", Some(s("stop")))],
        "PreCompact" => vec![base()
            .put("aid", Some(s("main")))
            .put("type", Some(s("compact")))
            .put("summary", Some(s(&short_or_field("trigger", "", 12))))],
        "SessionEnd" => vec![base()
            .put("aid", Some(s("main")))
            .put("type", Some(s("session_end")))
            .put("summary", Some(s(&short_or_field("reason", "", 20))))],
        _ => Vec::new(),
    }
}

// ---------------------------------------------------------------------------------------------
// statuslineFields / sanitizeEvent

/// `g(o, ...ks)`: nested property lookup through objects only.
fn g<'a>(o: &'a Value, ks: &[&str]) -> Option<&'a Value> {
    let mut v = o;
    for k in ks {
        v = get(v, k)?;
    }
    Some(v)
}

/// `Number.isFinite(x) ? x : undefined`.
fn fin(x: Option<&Value>) -> Option<Value> {
    x.filter(|v| is_finite(v)).cloned()
}

/// `x + y` on JSON values, as a number (None when JS would concatenate strings).
fn js_add(x: &Value, y: &Value) -> Option<f64> {
    let prim = |v: &Value| match v {
        Value::Number(n) => n.as_f64(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        _ => None, // strings, arrays and objects become strings: the sum is a string
    };
    Some(prim(x)? + prim(y)?)
}

/// `lim(w)`: `{pct, resets?}` when `w.used_percentage` is a finite number.
fn lim(pct: Option<&Value>, resets: Option<&Value>) -> Option<Value> {
    let pct = fin(pct)?;
    let mut m = Map::new();
    m.insert("pct".into(), pct);
    if let Some(r) = fin(resets) {
        m.insert("resets".into(), r);
    }
    Some(Value::Object(m))
}

/// `lim(g(d, 'rate_limits', k)) || (d[short] && lim({used_percentage: d[short].pct, resets_at: d[short].resets}))`.
fn limit(d: &Value, long: &[&str], short_key: &str) -> Option<Value> {
    if let Some(w) = g(d, long) {
        if let Some(v) = lim(get(w, "used_percentage"), get(w, "resets_at")) {
            return Some(v);
        }
    }
    match get(d, short_key) {
        None => None,
        Some(x) if !truthy(Some(x)) => Some(x.clone()), // `d.five && …` keeps a falsy d.five (0, '', false, null)
        Some(x) => lim(get(x, "pct"), get(x, "resets")),
    }
}

/// `/^[\w-]{1,24}$/` (ASCII \w, as in JS): a mode name from `agent_lab`.
static MODE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{1,24}$").unwrap());

/// `statuslineFields(d)`: keep only the shown status line fields (always an object).
pub fn statusline_fields(d: &Value) -> Value {
    let mut out = Map::new();
    if !(d.is_object() || d.is_array()) {
        return Value::Object(out);
    }
    let str_ = |x: Option<&Value>, n: usize| match x {
        Some(Value::String(t)) if !t.is_empty() => Some(s(&short(t, n))),
        _ => None,
    };
    let cwd = g(d, &["workspace", "current_dir"])
        .filter(|v| truthy(Some(v)))
        .or_else(|| get(d, "cwd").filter(|v| truthy(Some(v))))
        .or_else(|| get(d, "folder").filter(|v| truthy(Some(v))));
    let ctx_used = {
        let zero = jnum(0.0);
        let a = nullish(g(d, &["context_window", "total_input_tokens"]), Some(&zero)).unwrap();
        let b = nullish(g(d, &["context_window", "total_output_tokens"]), Some(&zero)).unwrap();
        match js_add(a, b).filter(|x| x.is_finite() && *x != 0.0) {
            Some(x) => Some(jnum(x)),
            None => fin(get(d, "ctxUsed")),
        }
    };
    // ultracode / permission mode / workflow size / token rate: `agent_lab`, added by scripts/statusline-tee.mjs
    let mode = |x: Option<&Value>| match x {
        Some(Value::String(t)) if MODE_RE.is_match(t) => Some(s(t)),
        _ => None,
    };
    let ultra =
        g(d, &["agent_lab", "ultracode"]) == Some(&Value::Bool(true)) || get(d, "ultra") == Some(&Value::Bool(true));
    let fields: [(&str, Option<Value>); 20] = [
        ("folder", cwd.map(|c| s(&short(&base_name(&js_string(c)), 40)))),
        ("model", str_(nullish(g(d, &["model", "display_name"]), get(d, "model")), 40)),
        ("effort", str_(nullish(g(d, &["effort", "level"]), get(d, "effort")), 20)),
        (
            "fast",
            (get(d, "fast_mode") == Some(&Value::Bool(true)) || get(d, "fast") == Some(&Value::Bool(true)))
                .then_some(Value::Bool(true)),
        ),
        ("agent", str_(nullish(g(d, &["agent", "name"]), get(d, "agent")), 40)),
        ("vim", str_(nullish(g(d, &["vim", "mode"]), get(d, "vim")), 12)),
        ("ctxPct", fin(nullish(g(d, &["context_window", "used_percentage"]), get(d, "ctxPct")))),
        ("ctxUsed", ctx_used),
        ("ctxSize", fin(nullish(g(d, &["context_window", "context_window_size"]), get(d, "ctxSize")))),
        ("five", limit(d, &["rate_limits", "five_hour"], "five")),
        ("seven", limit(d, &["rate_limits", "seven_day"], "seven")),
        ("fable", limit(d, &["agent_lab", "fable_week"], "fable")),
        ("cost", fin(nullish(g(d, &["cost", "total_cost_usd"]), get(d, "cost")))),
        ("durationMs", fin(nullish(g(d, &["cost", "total_duration_ms"]), get(d, "durationMs")))),
        ("added", fin(nullish(g(d, &["cost", "total_lines_added"]), get(d, "added")))),
        ("removed", fin(nullish(g(d, &["cost", "total_lines_removed"]), get(d, "removed")))),
        ("ultra", ultra.then_some(Value::Bool(true))),
        ("perm", mode(nullish(g(d, &["agent_lab", "permission_mode"]), get(d, "perm")))),
        ("wfSize", mode(nullish(g(d, &["agent_lab", "workflow_size"]), get(d, "wfSize")))),
        ("rate", token_rate(nullish(g(d, &["agent_lab", "token_rate"]), get(d, "rate")))),
    ];
    for (k, v) in fields {
        if let Some(v) = v {
            out.insert(k.into(), v);
        }
    }
    Value::Object(out)
}

/// `/^[\w.:\-[\] ]{1,60}$/`.
/// `permMode(x)`: a permission mode word (default, acceptEdits, plan, auto, bypassPermissions,
/// dontAsk or any newer one); anything that is not a short word is dropped.
pub fn perm_mode(x: Option<&Value>) -> Option<String> {
    let s = x?.as_str()?;
    let b = s.as_bytes();
    let ok = !b.is_empty()
        && b.len() <= 24
        && b[0].is_ascii_alphabetic()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-');
    ok.then(|| s.to_string())
}

/// `tokenRate(x)`: `{tps, at}` with sane numbers (tps to one decimal), else None.
pub fn token_rate(x: Option<&Value>) -> Option<Value> {
    let f = |k: &str| get(x?, k).filter(|v| is_finite(v)).and_then(num);
    let (tps, at) = (f("tps")?, f("at")?);
    ((0.1..=1e5).contains(&tps) && at > 0.0).then(|| {
        let mut m = Map::new();
        m.insert("tps".into(), jnum(js_round(tps * 10.0) / 10.0));
        m.insert("at".into(), jnum(at));
        Value::Object(m)
    })
}

fn model_ok(m: &str) -> bool {
    (1..=60).contains(&m.len())
        && m.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-' | b'[' | b']' | b' '))
}

/// `jobNews(b)`: the id of a background job, its numbers and its last line, else None.
fn job_news(b: Option<&Value>) -> Option<JobNews> {
    let id = get(b?, "id")?.as_str().filter(|k| safe_key(k))?;
    let f = |k: &str| get(b?, k).filter(|v| is_finite(v)).and_then(num);
    let mut p = Progress { said: f("said").filter(|s| *s > 0.0).map(|s| JsNum(js_round(s))), ..Default::default() };
    if let (Some(n), Some(of)) = (f("n"), f("of")) {
        if n.fract() == 0.0 && of.fract() == 0.0 && n >= 0.0 && n <= of && of > 0.0 && of <= 1e9 {
            (p.n, p.of) = (Some(JsNum(n)), Some(JsNum(of)));
        }
    }
    p.pct = f("pct").filter(|x| (0.0..=100.0).contains(x)).map(|x| JsNum(js_round(x * 10.0) / 10.0));
    let last = get(b?, "last").and_then(Value::as_str).map(short_line).filter(|l| !l.is_empty());
    Some(JobNews { id: id.into(), progress: p, last })
}

/// `sanitizeEvent(ev)`: validate + re-redact; None for anything that is not a known event.
/// `now` is the fallback for a missing / non-finite `ts`.
pub fn sanitize(ev: &Value, now: f64) -> Option<LabEvent> {
    let kind = get(ev, "type")?.as_str()?;
    if !EVENT_TYPES.contains(&kind) {
        return None;
    }
    let f = |k: &str| get(ev, k);
    let t = |k: &str| truthy(f(k));
    let sh = |k: &str, n: usize| t(k).then(|| short_value(f(k), n));
    let mut out = LabEvent {
        ts: JsNum(f("ts").filter(|v| is_finite(v)).and_then(num).unwrap_or(now)),
        sid: short_or(f("sid"), "session", 64),
        aid: short_or(f("aid"), "main", 64),
        kind: kind.to_string(),
        ..Default::default()
    };
    out.tool = sh("tool", 80);
    out.station = f("station").and_then(Value::as_str).filter(|x| STATIONS.contains(x)).map(str::to_string);
    out.summary = f("summary").map(|v| short_value(Some(v), 60));
    out.label = sh("label", NAME_MAX);
    out.spawn_label = sh("spawnLabel", NAME_MAX);
    out.spawn_type = sh("spawnType", 30);
    out.parent_tool_use_id = sh("parentToolUseId", 80);
    out.talk_to = f("talkTo").and_then(Value::as_str).map(|x| short(x, 64));
    out.talk_kind =
        f("talkKind").and_then(Value::as_str).filter(|x| ["task", "report", "chat"].contains(x)).map(str::to_string);
    out.agent_type = sh("agentType", 30);
    out.phase = sh("phase", 24);
    out.batch = sh("batch", 24);
    if kind == "workflow" || kind == "background" {
        out.run_state = f("runState")
            .and_then(Value::as_str)
            .filter(|x| ["running", "done", "failed", "stopped"].contains(x))
            .map(str::to_string);
    }
    out.cwd = sh("cwd", 40);
    out.ok = f("ok").and_then(Value::as_bool);
    out.silent = f("silent").and_then(Value::as_bool).filter(|b| *b);
    out.source = f("source").and_then(Value::as_str).filter(|x| PROMPT_SOURCES.contains(x)).map(str::to_string);
    out.model = f("model").and_then(Value::as_str).filter(|m| model_ok(m)).map(str::to_string);
    out.branch = f("branch").and_then(Value::as_str).map(|x| short(x, 60));
    out.perm = perm_mode(f("perm"));
    out.rate = token_rate(f("rate"));
    if let Some(l) = f("lines").filter(|v| v.is_object() || v.is_array()) {
        let n = |x: Option<&Value>| match x.and_then(num) {
            Some(x) if x.is_finite() && x >= 0.0 => JsNum(js_round(x).min(1e6)),
            _ => JsNum(0.0),
        };
        out.lines = Some(Lines { add: n(get(l, "add")), del: n(get(l, "del")) });
    }
    if let Some(sl) = f("sl").filter(|v| v.is_object() || v.is_array()) {
        out.sl = Some(statusline_fields(sl));
    }
    out.tool_use_id = sh("toolUseId", 80);
    if let Some(tk) = f("tokens").filter(|v| v.is_object() || v.is_array()) {
        let n = |x: Option<&Value>| match x.and_then(num) {
            Some(x) if x.is_finite() && x >= 0.0 => Some(JsNum(js_round(x))),
            _ => None,
        };
        out.tokens = Some(Tokens { ctx: n(get(tk, "ctx")), out: n(get(tk, "out")), out_delta: n(get(tk, "outDelta")) });
    }
    out.agent = f("agent").and_then(Value::as_str).filter(|k| agent_kind(k)).map(str::to_string);
    match kind {
        "repo" => {
            // { key (hash), name (folder), branch, kind } only: absolute paths (paths/_paths) never pass
            let r = f("repo").filter(|v| v.is_object() || v.is_array())?;
            let key = get(r, "key").and_then(Value::as_str).filter(|k| safe_key(k))?;
            let rk = get(r, "kind").and_then(Value::as_str).filter(|k| REPO_KINDS.contains(k))?;
            out.repo = Some(RepoRef {
                key: key.into(),
                name: short(&text_or_empty(get(r, "name")), 40),
                branch: short(&text_or_empty(get(r, "branch")), 60),
                kind: rk.into(),
            });
            if f("home") == Some(&Value::Bool(true)) {
                out.home = Some(true);
            }
        }
        "country" => {
            // { name (display name, <=32), key (hashed project folder) }: never a path
            let key = f("key").and_then(Value::as_str).filter(|k| safe_key(k))?;
            out.key = Some(key.into());
            out.name = Some(short(&text_or_empty(f("name")), 32));
            out.by = f("by").and_then(Value::as_str).filter(|k| safe_key(k)).map(str::to_string);
            out.cwd = None;
        }
        "xmsg" => {
            // a message between agents / sessions: ids + kind only, never the message
            let k = f("k").and_then(Value::as_str).filter(|k| xmsg_key(k))?;
            let to_sid = f("toSid").and_then(Value::as_str).filter(|k| safe_key(k))?;
            let xk = f("kind").and_then(Value::as_str).filter(|k| XMSG_KINDS.contains(k))?;
            out.k = Some(k.into());
            out.to_sid = Some(to_sid.into());
            out.xkind = Some(xk.into());
            out.to_aid = Some(f("toAid").and_then(Value::as_str).filter(|k| safe_key(k)).unwrap_or("main").into());
            out.summary = None;
            out.tool = None;
            out.station = None;
            out.cwd = None;
            out.label = None;
            out.talk_to = None;
            out.talk_kind = None;
        }
        "background" => {
            // { id, how far it is }: never its command or what it prints
            out.bg = Some(job_news(f("bg"))?);
            out.run_state.as_ref()?;
        }
        _ => {}
    }
    Some(out)
}

/// AGENT_KIND in lib/mapping.mjs: `/^[a-z][a-z0-9_-]{0,23}$/`.
pub fn agent_kind(k: &str) -> bool {
    k.len() <= 24
        && k.starts_with(|c: char| c.is_ascii_lowercase())
        && k.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// XMSG_KINDS in lib/mapping.mjs.
pub const XMSG_KINDS: &[&str] = &["send", "handback", "xsession"];
/// REPO_KINDS in lib/mapping.mjs.
pub const REPO_KINDS: &[&str] = &["repo", "submodule", "worktree"];

/// SAFE_KEY `/^[\w-]{1,64}$/` (also the repo key check).
pub fn safe_key(k: &str) -> bool {
    (1..=64).contains(&k.len()) && k.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

/// `/^[\w:.-]{1,80}$/` (xmsg dedupe key).
fn xmsg_key(k: &str) -> bool {
    (1..=80).contains(&k.len())
        && k.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b':' | b'.'))
}
