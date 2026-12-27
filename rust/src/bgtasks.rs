//! What Claude Code runs in the background (owner: files). Port of lib/bgtasks.mjs: where a job starts
//! and ends, and how far it says it is, is documented there. Read-only; only an id, a masked
//! description, times, a state, numbers and the last line of its output (masked, cut) leave this module.

use crate::event::{JobNews, Progress};
use crate::js::{date_parse, js_regex, js_round, mtime_ms, truthy, utf16_len, JsNum};
use crate::mapping::{command_head, push_refused, safe_key, station_for};
use crate::redact::{redact_text, short_line, short_value, NAME_MAX};
use crate::state::{job_rank, Job, Session, DONE_KEEP_MS, JOBS_MAX};
use crate::workflow::{field, num_value, parse_line, read_from, read_tail_text, READ_CHUNK_MAX};
use indexmap::IndexMap;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

/// Bytes read per update over all transcripts: the first look at a long one takes more than one update.
pub const JOB_BUDGET: u64 = 256 * 1024 * 1024;
/// Calls of a transcript that may still get their result, and ends remembered per session.
const CALLS_MAX: usize = 64;
const ENDS_MAX: usize = 5000;
/// The notice of a job that ended with its sub-agent can come a little later than the end of the agent.
const GRACE_MS: f64 = 30_000.0;
const TOOLS: [&str; 3] = ["Bash", "PowerShell", "Monitor"];

// ------------------------------------------------------------ how far

/// The end of an output file that is looked at. A number further up is about something that is over.
const TAIL_BYTES: u64 = 4096;
const TAIL_LINES: usize = 20;
/// No progress line is longer.
const LINE_MAX: usize = 400;

/// The patterns of lib/bgtasks.mjs with their shared parts filled in.
fn pattern(src: &str) -> Regex {
    let doing = "step|epoch|stage|phase|layer|frame|chunk|batch|round|iteration|shard|block|progress|executed|building|compiling|processing|downloading|uploading|rendering|encoding|copying|installing|converting";
    let parts = [
        ("{THINGS}", "test|tests|case|cases|file|files|item|items|page|pages|task|tasks|image|images|clip|clips|package|packages|module|modules|target|targets|processed|downloaded|uploaded|rendered|encoded|copied|installed|converted|completed|complete|finished|done"),
        ("{SHARE}", "{DOING}|processed|downloaded|uploaded|rendered|encoded|copied|installed|converted|completed|complete|finished|done|download|upload|extracting|exporting|importing|training|loading|fetching|objects|deltas|files"),
        ("{DOING}", doing),
        ("{WORD}", "(?:^|[^A-Za-z])"),
        ("{END}", "(?:$|[^0-9/.,]|[.,](?:$|[^0-9]))"),
        ("{BLOCKS}", "█▓▒░━■▰▱▉▊▋▌▍▎▏╸╺"),
        ("{N}", "([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,9})"),
        ("{P}", r"([0-9]{1,3}(?:\.[0-9]+)?) ?%"),
    ];
    js_regex(&parts.iter().fold(src.to_string(), |s, (k, v)| s.replace(k, v)), "i")
}

static ANSI: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-Z\\^-~]", ""));
static VERDICT: LazyLock<Regex> = LazyLock::new(|| {
    pattern("{WORD}(?:pass|passed|passing|ok|fail|failed|failing|failure|failures|succeeded|skipped|correct)(?:[^A-Za-z]|$)")
});
/// `n of m`: (pattern, not when a verdict follows).
static COUNTS: LazyLock<Vec<(Regex, bool)>> = LazyLock::new(|| {
    [
        (r"[0-9]{1,3}% \({N}/{N}\)", false),
        (r"{N}/{N} \[[0-9:]+<", false),
        (r"\[(?:[A-Za-z0-9_.-]+ +)? *{N} ?/ ?{N} *\]", true),
        (r"\( *{N} ?/ ?{N} *\)", true),
        (r"[=#>. -]\] ?{N}/{N}{END}", false),
        ("{WORD}(?:{DOING})[: #]+{N} ?(?:/| of | out of ) ?{N}{END}", false),
        ("^ *{N} ?/ ?{N}(?: *$|:? +[^0-9 /])", true),
        ("{WORD}(?:{THINGS})[: #]+{N} ?(?:/| of | out of ) ?{N}{END}", true),
    ]
    .map(|(re, strict)| (pattern(re), strict))
    .into()
});
static SHARES: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\[ *{P} *\]",
        r"{P}\|",
        r"[\[<|][=#>. -]{3,}[\]>|] *{P}",
        "#{5}[# ]*{P}",
        r"[{BLOCKS}]{3}[{BLOCKS} |\])]*{P}",
        r"{P} *[\[<|][=#>. -]{3}",
        "{P} *[{BLOCKS}]{3}",
        r"{WORD}(?:{SHARE})\]?[: ]+{P}",
        "^ *{P} *(?:$|complete|done)",
    ]
    .map(pattern)
    .into()
});

fn progress_in(line: &str) -> Option<Progress> {
    for (re, strict) in COUNTS.iter() {
        let Some(m) = re.captures(line) else { continue };
        if *strict && VERDICT.is_match(&line[m.get(2)?.end()..]) {
            continue;
        }
        let int = |i: usize| m.get(i)?.as_str().replace(',', "").parse::<f64>().ok();
        let (n, of) = (int(1)?, int(2)?);
        if of > 1.0 && n <= of {
            return Some(Progress { n: Some(JsNum(n)), of: Some(JsNum(of)), ..Default::default() });
        }
    }
    let share = |re: &Regex| re.captures(line)?.get(1)?.as_str().parse::<f64>().ok().filter(|pct| *pct <= 100.0);
    SHARES.iter().find_map(share).map(|pct| Progress { pct: Some(JsNum(pct)), ..Default::default() })
}

/// `progressOf(text)`: how far a program says it is at the end of its output (`n` + `of`, or `pct`).
pub fn progress_of(text: &str) -> Option<Progress> {
    let text = ANSI.replace_all(text, "");
    let lines: Vec<&str> =
        text.split(['\r', '\n', '\u{8}']).filter(|l| !l.is_empty() && utf16_len(l) <= LINE_MAX).collect();
    let p = lines.into_iter().rev().take(TAIL_LINES).find_map(progress_in)?;
    let more = |n: Option<JsNum>, of: f64| n.is_some_and(|n| n.0 < of);
    p.of.map_or(more(p.pct, 100.0), |of| more(p.n, of.0)).then_some(p)
}

/// A date with a time, or a time in brackets or with AM / PM, in front of a line: the lab knows when it came.
static STAMP: LazyLock<Regex> = LazyLock::new(|| {
    let src = r"^\s*(?:[\[(]?[0-9]{4}[-/][0-9]{2}[-/][0-9]{2}[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:[.,][0-9]+)?(?:Z| ?[+-][0-9]{2}:?[0-9]{2})?[\])]?|[\[(][0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:[.,][0-9]+)?(?: ?[AP]M)?[\])]|[0-9]{1,2}:[0-9]{2}:[0-9]{2} ?[AP]M)[\s:|,-]*";
    js_regex(src, "")
});
static HOME: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r#"(?:\/home|\/Users|[A-Za-z]:\\Users)[\\/][^\\/\s:"']+"#, ""));
static CONTROL: LazyLock<Regex> = LazyLock::new(|| js_regex(r"[\x00-\x1f\x7f]+", ""));
static WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]").unwrap());
/// Claude Code closes the output file of a command that is over with a line like this.
static CLOSING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\[(?:exited with code -?[0-9]+|killed)\]$").unwrap());

/// `lastLine(text)`: the last line of an output with something to read in it, masked and cut, else "".
/// A spinner or a ruler says nothing.
pub fn last_line(text: &str) -> String {
    let all = redact_text(&ANSI.replace_all(text, "")); // a key can take several lines
    let line = all.rsplit(['\r', '\n', '\u{8}']).find(|l| WORDS.is_match(l) && !CLOSING.is_match(l)).unwrap_or("");
    let bare = STAMP.replace(line, "");
    let line = if WORDS.is_match(&bare) { &bare } else { line };
    short_line(&CONTROL.replace_all(&HOME.replace_all(line, "~"), " "))
}

// ------------------------------------------------------------ what the lab does not know yet

/// A job as the files tell it.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Found {
    pub tool: String,
    #[serde(flatten)]
    pub job: Job,
    #[serde(skip)]
    file: Option<PathBuf>,
    /// size and time of its output file when it was last read
    #[serde(skip)]
    seen: Option<(u64, f64)>,
    /// a push that git did not let through
    #[serde(skip)]
    refused: bool,
}

/// `jobEvents(ses, jobs, now)`: the events that bring the list of a session up to date with its files.
pub fn job_events<'a>(ses: &Session, jobs: impl IntoIterator<Item = &'a Found>, now: f64) -> Vec<Value> {
    let jobs: Vec<&Found> = jobs.into_iter().collect();
    let mut kept = jobs.clone();
    kept.retain(|j| j.job.ended_at.is_none_or(|e| now - e.0 <= DONE_KEEP_MS));
    kept.sort_by(|a, b| job_rank(&a.job, &b.job));
    kept.truncate(JOBS_MAX);
    let mut out: Vec<(f64, Value)> = Vec::new();
    for Found { tool, job, .. } in kept {
        let row = ses.background.iter().find(|r| r.id == job.id);
        if row.is_some_and(|r| r.ended_at.is_some()) {
            continue;
        }
        let mut tell = |ts: f64, run: &str| {
            let bg = JobNews { id: job.id.clone(), progress: job.progress, last: job.last.clone() };
            out.push((
                ts,
                json!({ "ts": num_value(ts), "sid": ses.id, "aid": job.aid, "type": "background", "tool": tool,
                    "station": job.station, "label": job.label, "runState": run, "bg": bg }),
            ));
        };
        if row.is_none() {
            tell(job.at.0, "running");
        }
        let said = |p: &Progress| p.said.map_or(0.0, |s| s.0);
        let (new, was) = (job.progress, row.map(|r| r.progress));
        if let Some(end) = job.ended_at {
            tell(end.0, &job.state);
        } else if was.is_some_and(|w| (w.n, w.of, w.pct) != (new.n, new.of, new.pct) || said(&new) > said(&w)) {
            tell(now, "running");
        }
    }
    // one that the files do not know (any more) cannot be followed
    for r in ses.background.iter().filter(|r| r.ended_at.is_none() && !jobs.iter().any(|j| j.job.id == r.id)) {
        let ev = json!({ "ts": num_value(now), "sid": ses.id, "aid": r.aid, "type": "background", "runState": "stopped",
            "bg": { "id": r.id } });
        out.push((now, ev));
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out.into_iter().map(|(_, ev)| ev).collect()
}

// ------------------------------------------------------------ the files

static NEEDLES: LazyLock<regex::bytes::Regex> = LazyLock::new(|| {
    let tools = TOOLS.join("|");
    let src = format!(
        r#""name":"(?:{tools})"|"backgroundTaskId":"|"toolUseResult":\{{"taskId":"|<task-notification>|"task_type":""#
    );
    regex::bytes::Regex::new(&src).unwrap()
});

/// The lines of `buf` (whole lines) that can tell something about a background job.
fn marked(buf: &[u8], mut each: impl FnMut(&[u8])) {
    let nl = |b: &u8| *b == b'\n';
    let mut at = 0;
    while let Some(m) = NEEDLES.find_at(buf, at) {
        let from = buf[at..m.start()].iter().rposition(nl).map_or(at, |i| at + i + 1);
        let to = buf[m.end()..].iter().position(nl).map_or(buf.len(), |i| m.end() + i);
        each(&buf[from..to]);
        at = buf.len().min(to + 1);
    }
}

struct Call {
    tool: String,
    label: String,
    station: String,
    at: f64,
}

/// A transcript that is followed: how far it is read, a line that is not complete yet, the latest calls.
#[derive(Default)]
struct Log {
    pos: u64,
    rest: Vec<u8>,
    calls: IndexMap<String, Call>,
}

/// What the transcripts of a session told.
#[derive(Default)]
struct Jobs {
    jobs: IndexMap<String, Found>,
    /// id → state and time
    ends: IndexMap<String, (&'static str, f64)>,
    /// where the output files are
    dir: Option<PathBuf>,
}

fn text<'a>(j: &'a Value, k: &str) -> &'a str {
    field(j, k).and_then(Value::as_str).unwrap_or("")
}

impl Jobs {
    fn over(&mut self, id: &str, state: &'static str, at: f64) {
        if self.ends.contains_key(id) {
            return;
        }
        self.ends.insert(id.into(), (state, at));
        if self.ends.len() > ENDS_MAX {
            self.ends.shift_remove_index(0);
        }
    }

    /// The end of one or more tasks. What a watch saw is a notice too, but it ends nothing, until its time is up.
    fn notice(&mut self, text: &str, at: f64) {
        static ID: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<task-id>([\w-]{1,64})<\/task-id>", ""));
        static STATUS: LazyLock<Regex> = LazyLock::new(|| js_regex(r"<status>([a-z]+)<\/status>", ""));
        if !text.starts_with("<task-notification>") {
            return;
        }
        let head = text.split("<summary>").next().unwrap_or("");
        let state = match STATUS.captures(head).map(|m| m[1].to_string()).as_deref() {
            Some("completed") => "done",
            Some("failed") => "failed",
            Some("killed" | "stopped") => "stopped",
            None if text.contains("<event>[Monitor expired") => "stopped",
            _ => return,
        };
        for m in ID.captures_iter(head) {
            self.over(&m[1], state, at);
        }
    }

    /// One record of a transcript: a call that may go on in the background, its result, or the end of a job.
    fn take(&mut self, calls: &mut IndexMap<String, Call>, aid: &str, line: &[u8]) {
        let Some(j) = parse_line(line) else { return };
        let at = date_parse(text(&j, "timestamp"));
        if truthy(field(&j, "forkedFrom")) || !at.is_finite() {
            return; // copied from another session: its jobs run there
        }
        let blocks = field(&j, "message").and_then(|m| field(m, "content")).and_then(Value::as_array);
        let blocks = blocks.map_or(&[][..], |b| b);
        match text(&j, "type") {
            "queue-operation" if text(&j, "operation") == "enqueue" => self.notice(text(&j, "content"), at),
            "assistant" => {
                for b in blocks {
                    let (id, tool) = (text(b, "id"), text(b, "name"));
                    if text(b, "type") != "tool_use" || !TOOLS.contains(&tool) || id.is_empty() {
                        continue;
                    }
                    let input = field(b, "input").unwrap_or(&Value::Null);
                    let mut label = short_value(field(input, "description"), NAME_MAX);
                    if label.is_empty() {
                        label = command_head(text(input, "command"));
                    }
                    calls.insert(id.into(), Call { tool: tool.into(), label, station: station_for(tool, input), at });
                    if calls.len() > CALLS_MAX {
                        calls.shift_remove_index(0);
                    }
                }
            }
            "user" => {
                let Some(t) = field(&j, "toolUseResult").filter(|t| t.is_object()) else { return };
                if !text(t, "task_id").is_empty() && truthy(field(t, "task_type")) {
                    return self.over(text(t, "task_id"), "stopped", at);
                }
                let watch = field(t, "timeoutMs").is_some() && !text(t, "taskId").is_empty();
                let id = text(t, if watch { "taskId" } else { "backgroundTaskId" });
                if !safe_key(id) || self.jobs.contains_key(id) {
                    return;
                }
                let answer = blocks.iter().find(|b| text(b, "type") == "tool_result");
                let call = answer.and_then(|b| calls.get(text(b, "tool_use_id")));
                let out = Path::new(text(t, "backgroundOutputPath"));
                let dir = out.parent().filter(|d| d.file_name().is_some_and(|n| n == "tasks"));
                let file = dir.filter(|_| out.file_name().is_some_and(|n| n == format!("{id}.output").as_str()));
                if file.is_some() {
                    self.dir = dir.map(Path::to_path_buf);
                }
                let job = Job {
                    id: id.into(),
                    aid: aid.into(),
                    label: call.map(|c| c.label.clone()).unwrap_or_default(),
                    station: call.map_or("flask".into(), |c| c.station.clone()),
                    at: JsNum(call.map_or(at, |c| c.at)),
                    state: "running".into(),
                    ..Default::default()
                };
                let tool = call.map_or(if watch { "Monitor" } else { "Bash" }.into(), |c| c.tool.clone());
                let file = file.map(|_| out.to_path_buf());
                self.jobs.insert(id.into(), Found { tool, job, file, seen: None, refused: false });
            }
            _ => {}
        }
    }
}

/// When a job last wrote something, and how far it says it is, else what it wrote.
fn look(dir: Option<&Path>, found: &mut Found) {
    let watch = found.tool == "Monitor";
    let own = || dir.map(|d| d.join(format!("{}.output", found.job.id)));
    let Some(file) = (if watch { own() } else { found.file.clone() }) else { return };
    let Some(st) = std::fs::metadata(&file).ok().filter(|m| m.is_file() && m.len() > 0) else { return };
    let now = Some((st.len(), mtime_ms(&st)));
    if now == found.seen {
        return;
    }
    found.seen = now;
    let said = Some(JsNum(js_round(mtime_ms(&st))));
    found.job.progress.said = said;
    let Some((text, from, _)) = read_tail_text(&file, TAIL_BYTES) else { return };
    // not half a line
    let text = &text[if from > 0 { text.find(['\r', '\n', '\u{8}']).unwrap_or(text.len()) } else { 0 }..];
    let far = if watch { None } else { progress_of(text) }; // the lines of a watch are news, not progress
    found.job.last = if far.is_some() { None } else { Some(last_line(text)).filter(|l| !l.is_empty()) };
    found.job.progress = Progress { said, ..far.unwrap_or_default() };
    found.refused = found.job.station == "rocket" && push_refused(text);
}

/// The transcripts of the head and of the sub-agents at work of a session (a job ends with the agent
/// that started it). `gone`: its Claude Code process is not there any more.
pub struct Work<'a> {
    pub ses: &'a Session,
    pub files: Vec<(String, PathBuf)>,
    pub gone: bool,
}

/// `JobReader`: follows the transcripts of the sessions: whole files once, then what was appended.
pub struct JobReader {
    pub budget: u64,
    sessions: IndexMap<String, (IndexMap<PathBuf, Log>, Jobs)>,
}

impl Default for JobReader {
    fn default() -> Self {
        Self { budget: JOB_BUDGET, sessions: IndexMap::new() }
    }
}

/// Read what is new in a transcript. False: there is more than this update may read.
fn follow(log: &mut Log, jobs: &mut Jobs, left: &mut u64, aid: &str, file: &Path) -> bool {
    let size = std::fs::metadata(file).map_or(0, |m| m.len());
    if size < log.pos {
        *log = Log::default();
    }
    while log.pos < size {
        if *left == 0 {
            return false;
        }
        let to = size.min(log.pos + READ_CHUNK_MAX.min(*left));
        let Some(new) = read_from(file, log.pos, to).filter(|b| !b.is_empty()) else { break };
        log.pos += new.len() as u64;
        *left -= new.len() as u64;
        let mut all = std::mem::take(&mut log.rest);
        all.extend(new);
        let end = all.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        marked(&all[..end], |line| jobs.take(&mut log.calls, aid, line));
        log.rest = all[end..].to_vec();
    }
    true
}

impl JobReader {
    /// `update(list, now)`: `background` events. A session tells nothing before its files are read to the end.
    pub fn update(&mut self, list: &[Work<'_>], now: f64) -> Vec<Value> {
        let (mut left, mut out) = (self.budget, Vec::new());
        for Work { ses, files, gone } in list {
            if ses.ended && !self.sessions.contains_key(&ses.id) {
                continue;
            }
            let (logs, r) = self.sessions.entry(ses.id.clone()).or_default();
            let mut whole = true;
            for (aid, file) in files {
                whole &= follow(logs.entry(file.clone()).or_default(), r, &mut left, aid, file);
            }
            if !whole {
                continue;
            }
            logs.retain(|f, _| files.iter().any(|(_, x)| x == f));
            let dead = ses.ended || *gone || r.dir.as_ref().is_some_and(|d| !d.exists());
            let left = |aid: &str| match ses.agents.get(aid) {
                _ if aid == "main" => false,
                Some(a) => a.status == "done" && a.ended_at.is_some_and(|e| now - e.0 > GRACE_MS),
                None => true,
            };
            let lost: Vec<String> =
                r.jobs.values().filter(|j| dead || left(&j.job.aid)).map(|j| j.job.id.clone()).collect();
            for id in lost {
                r.over(&id, "stopped", now);
            }
            let Jobs { jobs, ends, dir } = r;
            jobs.retain(|id, _| ends.get(id).is_none_or(|(_, at)| now - at <= DONE_KEEP_MS)); // nobody asks for it any more
            for (id, found) in jobs.iter_mut().filter(|(_, j)| j.job.ended_at.is_none()) {
                look(dir.as_deref(), found);
                if let Some((state, at)) = ends.get(id) {
                    found.job.ended_at = Some(JsNum(at.max(found.job.at.0)));
                    found.job.state = if *state == "done" && found.refused { "failed" } else { state }.to_string();
                }
            }
            out.extend(job_events(ses, jobs.values(), now));
        }
        self.sessions.retain(|sid, _| list.iter().any(|w| w.ses.id == *sid));
        out
    }
}
