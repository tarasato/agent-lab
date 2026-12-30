//! Shared reducer (owner: model). Port of lib/state.mjs — the browser runs the JS original on the
//! same `ev` arrays, so the serialised records must match Node key for key.

use crate::event::{LabEvent, Progress};
use crate::js::{JsMap, JsNum};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;

pub const FEED_MAX: usize = 300;
pub const AGENTS_MAX: usize = 120;
pub const DONE_KEEP_MS: f64 = 10.0 * 60.0 * 1000.0;
/// Repos remembered per session.
pub const REPOS_MAX: usize = 8;
/// Messages between agents / sessions remembered for the messenger.
pub const LINKS_MAX: usize = 40;
pub const LINK_KEEP_MS: f64 = 2.0 * 60.0 * 1000.0;
pub const LINK_KINDS: &[&str] = &["send", "handback", "xsession"];
/// Background jobs remembered per session.
pub const JOBS_MAX: usize = 64;

/// One end of a link: `{sid, aid}`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct End {
    pub sid: String,
    pub aid: String,
}

/// `state.links[]`: `{k, from, to, kind, at}` (k = dedupe key; `in:` prefix = the receiver's record).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Link {
    pub k: String,
    pub from: End,
    pub to: End,
    pub kind: String,
    pub at: JsNum,
}

/// `s.repos[key] = {name, branch, kind, at, first}` (`first` may be missing in an old handoff).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RepoEntry {
    pub name: String,
    pub branch: String,
    pub kind: String,
    pub at: JsNum,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub first: Option<JsNum>,
}

/// `s.country = {name, key}` (only present once a country event was seen).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Country {
    pub name: String,
    pub key: String,
    /// the session whose agent opened this one
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub by: Option<String>,
}

/// `a.result = {station, ok, at}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AgentResult {
    pub station: String,
    pub ok: bool,
    pub at: JsNum,
}

/// `s.background[]`: a command that runs, or ran until a moment ago, in the background.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    /// who started it
    pub aid: String,
    /// `shell` | `watch`
    #[serde(default)]
    pub kind: String,
    pub label: String,
    pub station: String,
    pub at: JsNum,
    pub ended_at: Option<JsNum>,
    /// `running` | `done` | `failed` | `stopped`
    pub state: String,
    #[serde(flatten)]
    pub progress: Progress,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub last: Option<String>,
}

/// Agent record. Key order = newAgent(); `parentToolUseId` / `toolAt` follow in first-set order (`extra`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub sid: String,
    pub kind: String,
    pub label: String,
    pub agent_type: String,
    pub phase: String,
    pub batch: String,
    pub status: String,
    pub station: String,
    pub summary: String,
    pub tool: String,
    pub since: JsNum,
    pub started_at: JsNum,
    pub ended_at: Option<JsNum>,
    pub last_at: JsNum,
    pub tools: JsMap<JsNum>,
    pub tool_total: JsNum,
    /// `{ctx, out}`
    pub tokens: Value,
    pub result: Option<AgentResult>,
    /// key of the repo it works in ('' = unknown)
    #[serde(default)]
    pub repo: String,
    pub waiting: bool,
    /// `parentToolUseId`, `toolAt` (and any later field) in the order they were first set.
    #[serde(flatten)]
    pub extra: IndexMap<String, Value>,
}

impl Agent {
    fn is_workflow(&self) -> bool {
        !self.batch.is_empty() || !self.phase.is_empty() || self.agent_type == "workflow-subagent"
    }
}

/// `s.status = {model, branch, add, del}` (+ `perm` once a permission mode was seen).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionStatus {
    pub model: String,
    pub branch: String,
    pub add: JsNum,
    pub del: JsNum,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub perm: Option<String>,
}

/// Session record (key order = session() in lib/state.mjs).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub label: String,
    pub started_at: JsNum,
    pub last_at: JsNum,
    pub ended: bool,
    #[serde(default)]
    pub has_activity: bool,
    pub agents: JsMap<Agent>,
    pub pending_labels: Vec<String>,
    /// toolUseId → `{label, type}`; eviction drops `keys[0]` past 300.
    pub spawns: JsMap<Value>,
    /// `{from, to, kind, at}` | null
    pub talk: Option<Value>,
    /// `{at, source}` | null
    pub mail: Option<Value>,
    pub status: SessionStatus,
    /// `{...sl, at}` | null
    pub sl: Option<Value>,
    /// repo key → entry (insertion order = JS object key order)
    #[serde(default)]
    pub repos: JsMap<RepoEntry>,
    #[serde(default)]
    pub home_repo: String,
    /// agent kind; absent = Claude Code
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub agent: Option<String>,
    /// set by a `country` event (appended last, like JS)
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub country: Option<Country>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workflow: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retired: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub background: Vec<Job>,
}

/// Feed entry: `{n, ts, sid, aid, label, type, station, summary, tool, ok?}` (ok omitted when undefined).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedEntry {
    pub n: JsNum,
    pub ts: JsNum,
    pub sid: String,
    pub aid: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub station: String,
    pub summary: String,
    pub tool: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub ok: Option<bool>,
}

/// `createState()`. `last_feed` mirrors state.lastFeed and is never serialised.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct State {
    pub sessions: JsMap<Session>,
    pub feed: Vec<FeedEntry>,
    pub seq: JsNum,
    pub links: Vec<Link>,
    #[serde(skip)]
    pub last_feed: Option<FeedEntry>,
}

impl State {
    pub fn new() -> Self {
        Self::default()
    }
}

/// `pruneLinks(state, now)`: drop links older than LINK_KEEP_MS, keep at most LINKS_MAX.
pub fn prune_links(state: &mut State, now: f64) -> &[Link] {
    state.links.retain(|l| now - l.at.0 <= LINK_KEEP_MS);
    if state.links.len() > LINKS_MAX {
        let over = state.links.len() - LINKS_MAX;
        state.links.drain(..over);
    }
    &state.links
}

/// `addLink(state, link)`: remember one message between agents. The same message seen from both
/// ends (the sender's tool call, then the receiver's inbound record: k starts with `in:`) is kept once.
pub fn add_link(state: &mut State, link: Link) -> bool {
    prune_links(state, link.at.0);
    let inb = |k: &str| k.starts_with("in:");
    let dup = state.links.iter().any(|l| {
        l.k == link.k
            || (inb(&l.k) != inb(&link.k)
                && l.from == link.from
                && l.to == link.to
                && (l.at.0 - link.at.0).abs() < 15000.0)
    });
    if dup {
        return false;
    }
    state.links.push(link);
    if state.links.len() > LINKS_MAX {
        let over = state.links.len() - LINKS_MAX;
        state.links.drain(..over);
    }
    true
}

/// `pruneRepos(s)`: keep at most REPOS_MAX repos (the oldest `at` goes first, never the home repo).
fn prune_repos(s: &mut Session) {
    let keys: Vec<String> = s.repos.keys().into_iter().map(str::to_string).collect();
    if keys.len() <= REPOS_MAX {
        return;
    }
    let at = |k: &str| s.repos.get(k).map(|r| r.at.0).unwrap_or(f64::NAN);
    let mut cand: Vec<(f64, String)> = keys.iter().filter(|k| **k != s.home_repo).map(|k| (at(k), k.clone())).collect();
    // Array.prototype.sort is stable; `at` is never NaN (ts = ev.ts || now)
    cand.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap_or(std::cmp::Ordering::Equal));
    let n = keys.len() - REPOS_MAX;
    for (_, k) in cand.into_iter().take(n) {
        s.repos.remove(&k);
        for a in s.agents.values_mut() {
            if a.repo == k {
                a.repo.clear();
            }
        }
    }
}

/// JS sort comparator result `x` read as `x || next`: 0 / NaN fall through.
fn js_cmp(d: f64) -> Option<std::cmp::Ordering> {
    if d == 0.0 || d.is_nan() {
        None
    } else {
        Some(if d < 0.0 { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater })
    }
}

/// `sessionRepos(s, max, order)` → `(list, more)`: home first, then the most recent (`order`
/// `"recent"`) or first-seen order (`"first"`, stable for the world map). List items are
/// `{key, name, branch, kind, at, first?, home}`.
pub fn session_repos(s: Option<&Session>, max: usize, order: &str) -> (Vec<Value>, usize) {
    let Some(s) = s else {
        return (Vec::new(), 0);
    };
    struct R<'a> {
        key: &'a str,
        r: &'a RepoEntry,
        home: bool,
    }
    let mut all: Vec<R<'_>> = s.repos.iter().map(|(k, r)| R { key: k, r, home: *k == s.home_repo }).collect();
    let first_of = |r: &RepoEntry| r.first.map(|f| f.0).filter(|f| f.is_finite()).unwrap_or(r.at.0);
    let by_first = order == "first";
    all.sort_by(|a, b| {
        let h = f64::from(u8::from(b.home)) - f64::from(u8::from(a.home));
        let t = if by_first { first_of(a.r) - first_of(b.r) } else { b.r.at.0 - a.r.at.0 };
        js_cmp(h).or_else(|| js_cmp(t)).unwrap_or(if a.key < b.key {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        })
    });
    let more = all.len().saturating_sub(max);
    let list = all
        .into_iter()
        .take(max)
        .map(|x| {
            let mut m = serde_json::Map::new();
            m.insert("key".into(), Value::String(x.key.into()));
            if let Ok(Value::Object(r)) = serde_json::to_value(x.r) {
                m.extend(r);
            }
            m.insert("home".into(), Value::Bool(x.home));
            Value::Object(m)
        })
        .collect();
    (list, more)
}

fn jnum(x: f64) -> Value {
    serde_json::to_value(JsNum(x)).unwrap_or(Value::Null)
}

fn obj(pairs: &[(&str, Value)]) -> Value {
    Value::Object(pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
}

/// `newAgent(sid, aid, ts)`.
fn new_agent(sid: &str, aid: &str, ts: f64) -> Agent {
    let main = aid == "main";
    Agent {
        id: aid.into(),
        sid: sid.into(),
        kind: if main { "head" } else { "researcher" }.into(),
        label: String::new(),
        agent_type: String::new(),
        phase: String::new(),
        batch: String::new(),
        status: if main { "idle" } else { "working" }.into(),
        station: if main { "coffee" } else { "console" }.into(),
        summary: String::new(),
        tool: String::new(),
        since: JsNum(ts),
        started_at: JsNum(ts),
        ended_at: None,
        last_at: JsNum(ts),
        tools: JsMap::new(),
        tool_total: JsNum(0.0),
        tokens: obj(&[("ctx", jnum(0.0)), ("out", jnum(0.0))]),
        result: None,
        repo: String::new(),
        waiting: false,
        extra: IndexMap::new(),
    }
}

/// `session(state, sid, ts)`: the session, created on first use.
fn session<'a>(state: &'a mut State, sid: &str, ts: f64) -> &'a mut Session {
    if !state.sessions.contains_key(sid) {
        state.sessions.insert(
            sid,
            Session {
                id: sid.into(),
                label: String::new(),
                started_at: JsNum(ts),
                last_at: JsNum(ts),
                ended: false,
                has_activity: false,
                agents: JsMap::new(),
                pending_labels: Vec::new(),
                spawns: JsMap::new(),
                talk: None,
                mail: None,
                status: SessionStatus::default(),
                sl: None,
                repos: JsMap::new(),
                home_repo: String::new(),
                agent: None,
                country: None,
                workflow: Vec::new(),
                retired: Vec::new(),
                background: Vec::new(),
            },
        );
    }
    state.sessions.get_mut(sid).unwrap()
}

/// `agent(s, aid, ts)`: a working copy of the agent, created (and the session pruned) on first use.
/// JS keeps mutating the object even when prune() just dropped it; [`put_back`] then writes nothing.
fn agent(s: &mut Session, aid: &str, ts: f64) -> Agent {
    if let Some(a) = s.agents.get(aid) {
        return a.clone();
    }
    let a = new_agent(&s.id, aid, ts);
    s.agents.insert(aid, a.clone());
    prune(s, ts);
    a
}

/// Write the working copy back (keeps its key position; nothing when it was pruned).
fn put_back(s: &mut Session, a: &Agent) {
    if let Some(slot) = s.agents.get_mut(&a.id) {
        *slot = a.clone();
    }
}

fn drop_pending(s: &mut Session, label: &str) {
    if let Some(k) = s.pending_labels.iter().position(|x| x == label) {
        s.pending_labels.remove(k);
    }
}

/// `summary` is `None` for an event without one: JS compares `a.summary !== undefined`, which is
/// always a change (a repeated tool_start without a summary moves `since`), then stores `''`.
fn set_activity(a: &mut Agent, station: &str, summary: Option<&str>, tool: &str, ts: f64) {
    if a.station != station || summary != Some(a.summary.as_str()) {
        a.since = JsNum(ts);
    }
    a.station = station.into();
    a.summary = summary.unwrap_or("").into();
    a.tool = tool.into();
}

/// `a[k] = v` for a field outside newAgent() (first set appends the key, later sets keep it).
fn set_extra(a: &mut Agent, k: &str, v: Value) {
    a.extra.insert(k.into(), v);
}

/// `x || ''` for an optional event string.
fn or_empty(x: &Option<String>) -> &str {
    x.as_deref().unwrap_or("")
}

/// `jobRank(a, b)`: which jobs are kept when there are too many: those that run, then those that ended last.
pub fn job_rank(a: &Job, b: &Job) -> Ordering {
    let last = |j: &Job| j.ended_at.unwrap_or(j.at).0;
    (a.ended_at.is_some().cmp(&b.ended_at.is_some()))
        .then_with(|| last(b).total_cmp(&last(a)))
        .then_with(|| b.at.0.total_cmp(&a.at.0))
        .then_with(|| a.id.cmp(&b.id))
}

/// `background(state, ev, ts)`: a background job started, got further or ended (its end also goes into
/// the event log). It belongs to a session that is known and wakes nobody up. What is over stays over,
/// and an end alone tells nothing.
fn background(state: &mut State, ev: &LabEvent, sid: &str, aid: &str, ts: f64) {
    let (Some(s), Some(bg), Some(run)) = (state.sessions.get_mut(sid), &ev.bg, ev.run_state.as_deref()) else {
        return;
    };
    let mut rows = s.background.clone();
    rows.retain(|j| j.ended_at.is_none_or(|e| ts - e.0 <= DONE_KEEP_MS));
    let (i, over) = (rows.iter().position(|j| j.id == bg.id), run != "running");
    if i.map_or(over, |i| rows[i].ended_at.is_some()) {
        return;
    }
    let mut job = i.map(|i| rows[i].clone()).unwrap_or_else(|| Job {
        id: bg.id.clone(),
        aid: aid.into(),
        kind: if ev.tool.as_deref() == Some("Monitor") { "watch" } else { "shell" }.into(),
        label: or_empty(&ev.label).into(),
        station: ev.station.clone().unwrap_or_else(|| "flask".into()),
        at: JsNum(ts),
        ..Default::default()
    });
    let said = bg.progress.said.or(job.progress.said);
    if !over || bg.progress.n.is_some() || bg.progress.pct.is_some() {
        job.progress = bg.progress; // else it ended there
    }
    job.progress.said = said;
    if !over || bg.last.is_some() {
        job.last = bg.last.clone();
    }
    job.ended_at = over.then(|| JsNum(ts.max(job.at.0)));
    job.state = run.into();
    match i {
        Some(i) => rows[i] = job.clone(),
        None => rows.push(job.clone()),
    }
    if rows.len() > JOBS_MAX {
        let mut order: Vec<usize> = (0..rows.len()).collect();
        order.sort_by(|a, b| job_rank(&rows[*a], &rows[*b]));
        rows.remove(order[JOBS_MAX]);
    }
    s.background = rows;
    if !over {
        return;
    }
    let label = s.agents.get(&job.aid).map(|a| a.label.clone()).unwrap_or_default();
    state.seq = JsNum(state.seq.0 + 1.0);
    let entry = FeedEntry {
        n: state.seq,
        ts: JsNum(ts),
        sid: sid.into(),
        aid: job.aid,
        label,
        kind: ev.kind.clone(),
        station: job.station,
        summary: job.label,
        tool: or_empty(&ev.tool).into(),
        ok: (run != "stopped").then_some(run == "done"),
    };
    feed(state, entry);
}

fn feed(state: &mut State, entry: FeedEntry) {
    state.feed.push(entry.clone());
    if state.feed.len() > FEED_MAX {
        let over = state.feed.len() - FEED_MAX;
        state.feed.drain(..over);
    }
    state.last_feed = Some(entry);
}

/// `applyEvent(state, ev)` (mutates). `now` stands in for `Date.now()` when `ev.ts` is 0 / NaN.
pub fn apply(state: &mut State, ev: &LabEvent, now: f64) {
    if ev.kind.is_empty() {
        return;
    }
    let ts = if ev.ts.0 != 0.0 && !ev.ts.0.is_nan() { ev.ts.0 } else { now };
    let sid = if ev.sid.is_empty() { "session" } else { ev.sid.as_str() };
    let aid = if ev.aid.is_empty() { "main" } else { ev.aid.as_str() };
    state.last_feed = None;
    // country / xmsg: no activity, so they never wake a sleeping session up (lastAt stays)
    if ev.kind == "country" {
        if let (Some(cs), Some(key)) = (state.sessions.get_mut(sid), ev.key.as_deref().filter(|k| !k.is_empty())) {
            cs.country = Some(Country { name: or_empty(&ev.name).into(), key: key.into(), by: ev.by.clone() });
        }
        return;
    }
    if ev.kind == "background" {
        return background(state, ev, sid, aid, ts);
    }
    if ev.kind == "session_gone"
        || (ev.kind == "session_end" && !state.sessions.get(sid).is_some_and(|s| s.has_activity))
    {
        state.sessions.remove(sid);
        return;
    }
    if ev.kind == "xmsg" {
        let (Some(k), Some(to_sid), Some(xk)) = (
            ev.k.as_deref().filter(|x| !x.is_empty()),
            ev.to_sid.as_deref().filter(|x| !x.is_empty()),
            ev.xkind.as_deref().filter(|x| LINK_KINDS.contains(x)),
        ) else {
            return;
        };
        let from = End { sid: sid.into(), aid: aid.into() };
        let to_aid = ev.to_aid.as_deref().filter(|x| !x.is_empty()).unwrap_or("main");
        let to = End { sid: to_sid.into(), aid: to_aid.into() };
        let added =
            add_link(state, Link { k: k.into(), from: from.clone(), to: to.clone(), kind: xk.into(), at: JsNum(ts) });
        // same session: the talk animation, but only for a message the tool call has not shown
        // already (a duplicate of the SendMessage link keeps its talk), with talkInfo()'s kinds
        if added && to.sid == from.sid {
            if let Some(fses) = state.sessions.get_mut(&from.sid).filter(|f| f.agents.contains_key(&from.aid)) {
                let kind = if xk == "handback" || (from.aid != "main" && to.aid == "main") {
                    "report"
                } else if from.aid == "main" {
                    "task"
                } else {
                    "chat"
                };
                fses.talk = Some(obj(&[
                    ("from", Value::String(from.aid.clone())),
                    ("to", Value::String(to.aid.clone())),
                    ("kind", Value::String(kind.into())),
                    ("at", jnum(ts)),
                ]));
            }
        }
        return;
    }
    let s = session(state, sid, ts);
    if ev.kind == "workflow" {
        if let Some(batch) = ev.batch.as_deref().filter(|b| !b.is_empty()) {
            let mut row = obj(&[("ts", jnum(ts)), ("batch", batch.into())]);
            for (k, v) in [("label", &ev.label), ("phase", &ev.phase), ("runState", &ev.run_state)] {
                if let Some(x) = v {
                    row[k] = x.clone().into();
                }
            }
            s.workflow.push(row);
            if s.workflow.len() > 256 {
                s.workflow.remove(0);
            }
        }
        return;
    }
    // Opening a session and receiving metadata are not work. Backfill may have only usage.
    s.has_activity |=
        matches!(ev.kind.as_str(), "prompt" | "think" | "tool_start" | "tool_end" | "wait" | "agent_start" | "compact")
            || (ev.kind == "usage"
                && ev
                    .tokens
                    .as_ref()
                    .is_some_and(|t| [t.ctx, t.out, t.out_delta].into_iter().flatten().any(|n| n.0 > 0.0)));
    s.last_at = JsNum(s.last_at.0.max(ts));
    if let Some(cwd) = ev.cwd.as_deref().filter(|c| !c.is_empty()) {
        if s.label.is_empty() {
            s.label = cwd.into();
        }
    }
    // a sub-agent may run in a mode of its own: it only speaks for the session while nothing else has
    if let Some(pm) = ev.perm.as_deref().filter(|p| !p.is_empty()) {
        if aid == "main" || s.status.perm.is_none() {
            s.status.perm = Some(pm.into());
        }
    }
    if let Some(k) = ev.agent.as_deref().filter(|k| !k.is_empty()) {
        s.agent = Some(k.into());
    }

    if ev.kind == "statusline" {
        if let Some(sl) = &ev.sl {
            let mut m = match sl {
                Value::Object(m) => m.clone(),
                _ => serde_json::Map::new(),
            };
            m.insert("at".into(), jnum(ts));
            s.sl = Some(Value::Object(m));
        }
        return;
    }
    if ev.kind == "repo" {
        let Some(r) = ev.repo.as_ref().filter(|r| !r.key.is_empty()) else {
            return;
        };
        let first = match s.repos.get(&r.key) {
            Some(was) => was.first.filter(|f| f.0.is_finite()).unwrap_or(was.at),
            None => JsNum(ts),
        };
        s.repos.insert(
            r.key.clone(),
            RepoEntry {
                name: r.name.clone(),
                branch: r.branch.clone(),
                kind: if r.kind.is_empty() { "repo".into() } else { r.kind.clone() },
                at: JsNum(ts),
                first: Some(first),
            },
        );
        if ev.home == Some(true) {
            s.home_repo = r.key.clone();
        } else {
            let mut a = agent(s, aid, ts);
            a.repo = r.key.clone();
            put_back(s, &a);
        }
        prune_repos(s);
        return;
    }
    if ev.kind == "usage" {
        if aid == "main" {
            if let Some(m) = ev.model.as_deref().filter(|m| !m.is_empty()) {
                s.status.model = m.into();
            }
            if let Some(b) = ev.branch.as_deref().filter(|b| !b.is_empty()) {
                s.status.branch = b.into();
            }
        }
        let mut a = agent(s, aid, ts);
        if let Some(t) = &ev.tokens {
            let fin = |x: &Option<JsNum>| x.map(|n| n.0).filter(|n| n.is_finite());
            let cur = |a: &Agent, k: &str| a.tokens.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
            if let Some(c) = fin(&t.ctx) {
                a.tokens["ctx"] = jnum(c);
            }
            if let Some(o) = fin(&t.out) {
                a.tokens["out"] = jnum(o);
            }
            if let Some(d) = fin(&t.out_delta) {
                let o = cur(&a, "out") + d;
                a.tokens["out"] = jnum(o);
            }
        }
        if let Some(r) = &ev.rate {
            let at = |r: &Value| r.get("at").and_then(Value::as_f64).unwrap_or(f64::NAN);
            if !a.extra.get("rate").is_some_and(|was| at(was) > at(r)) {
                set_extra(&mut a, "rate", r.clone());
            }
        }
        put_back(s, &a);
        return;
    }

    let mut a = agent(s, aid, ts);
    a.last_at = JsNum(a.last_at.0.max(ts));
    if aid != "main" {
        if let Some(pm) = ev.perm.as_deref().filter(|p| !p.is_empty()) {
            set_extra(&mut a, "perm", pm.into());
        }
        if let Some(pid) = ev.parent_tool_use_id.as_deref().filter(|p| !p.is_empty()) {
            set_extra(&mut a, "parentToolUseId", Value::String(pid.into()));
            if let Some(sp) = s.spawns.get(pid).cloned() {
                let sp_label = sp.get("label").and_then(Value::as_str).unwrap_or("").to_string();
                let sp_type = sp.get("type").and_then(Value::as_str).unwrap_or("").to_string();
                if a.label.is_empty() && or_empty(&ev.label).is_empty() {
                    a.label = sp_label.clone();
                    drop_pending(s, &sp_label);
                }
                if a.agent_type.is_empty() && !sp_type.is_empty() {
                    a.agent_type = sp_type;
                }
            }
        }
        if let Some(l) = ev.label.as_deref().filter(|l| !l.is_empty()) {
            if a.label.is_empty() {
                a.label = l.into();
                drop_pending(s, l);
            }
        }
        if let Some(t) = ev.agent_type.as_deref().filter(|t| !t.is_empty()) {
            if a.agent_type.is_empty() {
                a.agent_type = t.into();
            }
        }
        if let Some(p) = ev.phase.as_deref().filter(|p| !p.is_empty()) {
            if a.phase.is_empty() {
                a.phase = p.into();
            }
        }
        if let Some(b) = ev.batch.as_deref().filter(|b| !b.is_empty()) {
            if a.batch.is_empty() {
                a.batch = b.into();
            }
        }
    }

    // addLink() from a talk tool_start (state.links is untouched by the rest of the reducer)
    let mut new_link: Option<Link> = None;
    let ev_summary = or_empty(&ev.summary);
    let ev_tool = or_empty(&ev.tool);
    if ev.ok == Some(false) && matches!(ev.kind.as_str(), "stop" | "agent_stop" | "session_end") {
        a.result = Some(AgentResult { station: a.station.clone(), ok: false, at: JsNum(ts) });
    }

    match ev.kind.as_str() {
        "session" => {
            s.ended = false;
            a.status = "idle".into();
            set_activity(&mut a, "coffee", Some(""), "", ts);
        }
        "prompt" => {
            let src = ev.source.as_deref().filter(|x| !x.is_empty()).unwrap_or("terminal");
            if src != "watch" {
                a.extra.shift_remove("watch");
            } else if a.status == "idle" {
                set_extra(&mut a, "watch", "over".into());
            }
            if src != "watch" && src != "task" {
                s.mail = Some(obj(&[("at", jnum(ts)), ("source", Value::String(src.into()))]));
            }
            a.status = "working".into();
            a.waiting = false;
            set_activity(&mut a, "console", Some(""), "", ts);
        }
        "think" => {
            if a.status != "done" {
                a.status = "working".into();
                a.waiting = false;
                set_activity(&mut a, "console", Some(""), "", ts);
            }
        }
        "tool_start" => {
            if a.status != "done" {
                a.status = "working".into();
                a.waiting = false;
                let st = ev.station.as_deref().filter(|x| !x.is_empty()).unwrap_or("console");
                set_activity(&mut a, st, ev.summary.as_deref(), ev_tool, ts);
                set_extra(&mut a, "toolAt", jnum(ts));
                if !ev_tool.is_empty() {
                    let n = a.tools.get(ev_tool).map(|n| n.0).filter(|n| *n != 0.0 && !n.is_nan()).unwrap_or(0.0);
                    a.tools.insert(ev_tool, JsNum(n + 1.0));
                    a.tool_total = JsNum(a.tool_total.0 + 1.0);
                }
                if ev_tool == "Monitor" && a.extra.contains_key("watch") {
                    set_extra(&mut a, "watch", "again".into());
                }
                if let Some(l) = &ev.lines {
                    let z = |x: JsNum| if x.0 != 0.0 && !x.0.is_nan() { x.0 } else { 0.0 };
                    s.status.add = JsNum(s.status.add.0 + z(l.add));
                    s.status.del = JsNum(s.status.del.0 + z(l.del));
                }
                if let Some(kind) = ev.talk_kind.as_deref().filter(|k| !k.is_empty()) {
                    put_back(s, &a); // resolveAgent sees this event's label
                    let to = resolve_agent(s, ev.talk_to.as_deref()).unwrap_or_default();
                    if let Some(tu) = ev.tool_use_id.as_deref().filter(|x| !x.is_empty() && !to.is_empty() && to != aid)
                    {
                        new_link = Some(Link {
                            k: tu.into(),
                            from: End { sid: s.id.clone(), aid: aid.into() },
                            to: End { sid: s.id.clone(), aid: to.clone() },
                            kind: if kind == "report" { "handback" } else { "send" }.into(),
                            at: JsNum(ts),
                        });
                    }
                    s.talk = Some(obj(&[
                        ("from", Value::String(aid.into())),
                        ("to", Value::String(to)),
                        ("kind", Value::String(kind.into())),
                        ("at", jnum(ts)),
                    ]));
                }
                let sl = or_empty(&ev.spawn_label);
                if !sl.is_empty() || (aid != "main" && st == "summon") {
                    if !sl.is_empty() {
                        s.pending_labels.push(sl.into());
                        if s.pending_labels.len() > 64 {
                            s.pending_labels.remove(0);
                        }
                    }
                    if let Some(tu) = ev.tool_use_id.as_deref().filter(|x| !x.is_empty()) {
                        let ty = or_empty(&ev.spawn_type);
                        let mut spawn = obj(&[("label", Value::String(sl.into())), ("type", Value::String(ty.into()))]);
                        if aid != "main" {
                            spawn["parent"] = Value::String(aid.into());
                        }
                        s.spawns.insert(tu, spawn);
                        if s.spawns.len() > 300 {
                            let k0 = s.spawns.keys()[0].to_string();
                            s.spawns.remove(&k0);
                        }
                    }
                }
            }
        }
        "tool_end" => {
            a.waiting = false;
            if a.status == "waiting" {
                a.status = "working".into();
            }
            if let (Some(ok), Some(st)) = (ev.ok, ev.station.as_deref().filter(|x| !x.is_empty())) {
                a.result = Some(AgentResult { station: st.into(), ok, at: JsNum(ts) });
            }
        }
        "wait" => {
            if a.status != "done" {
                a.status = "waiting".into();
                a.waiting = true;
                let summary = if ev_summary.is_empty() { a.summary.clone() } else { ev_summary.into() };
                let tool = if ev_tool.is_empty() { a.tool.clone() } else { ev_tool.into() };
                set_activity(&mut a, "waiting", Some(&summary), &tool, ts);
            }
        }
        "agent_start" => {
            if a.ended_at.is_some() && a.is_workflow() {
                a.started_at = JsNum(ts);
                a.result = None;
                a.waiting = false;
                a.extra.shift_remove("outcome");
            }
            a.status = "working".into();
            a.ended_at = None;
            if let Some(l) = ev.label.as_deref().filter(|l| !l.is_empty()) {
                a.label = l.into();
                drop_pending(s, l);
            } else if a.label.is_empty() && !s.pending_labels.is_empty() {
                a.label = s.pending_labels.remove(0);
            }
            if let Some(t) = ev.agent_type.as_deref().filter(|t| !t.is_empty()) {
                a.agent_type = t.into();
            }
            if let Some(p) = ev.phase.as_deref().filter(|p| !p.is_empty()) {
                if a.phase.is_empty() {
                    a.phase = p.into();
                }
            }
            if let Some(b) = ev.batch.as_deref().filter(|b| !b.is_empty()) {
                if a.batch.is_empty() {
                    a.batch = b.into();
                }
            }
            set_activity(&mut a, "console", Some(""), "", ts);
        }
        "agent_stop" => {
            if a.is_workflow() {
                if ev.ok == Some(false) {
                    set_extra(&mut a, "outcome", "failed".into());
                } else if ev.silent == Some(true) && a.status != "done" {
                    set_extra(&mut a, "outcome", "stopped".into());
                } else if ev.ok == Some(true) {
                    a.extra.shift_remove("outcome");
                }
            }
            a.status = "done".into();
            a.waiting = false;
            a.ended_at = Some(JsNum(ts));
            set_activity(&mut a, "console", Some(""), "", ts);
        }
        "stop" => {
            a.status = "idle".into();
            a.waiting = false;
            a.extra.shift_remove("watch");
            set_activity(&mut a, "coffee", Some(""), "", ts);
        }
        "compact" => {
            a.status = "working".into();
            set_activity(&mut a, "recycle", Some(ev_summary), "", ts);
        }
        "session_end" => {
            s.ended = true;
            a.status = "idle".into();
            set_activity(&mut a, "coffee", Some(""), "", ts);
            put_back(s, &a);
            for o in s.agents.values_mut() {
                if o.id != "main" && o.status != "done" {
                    o.status = "done".into();
                    o.ended_at = Some(JsNum(ts));
                    if o.is_workflow() {
                        set_extra(o, "outcome", "stopped".into());
                    }
                }
            }
            if let Some(cur) = s.agents.get(&a.id) {
                a = cur.clone();
            }
            // they end with their session
            for j in s.background.iter_mut().filter(|j| j.ended_at.is_none()) {
                (j.ended_at, j.state) = (Some(JsNum(ts)), "stopped".into());
            }
        }
        _ => {
            put_back(s, &a);
            return;
        }
    }
    put_back(s, &a);
    let feed_sid = s.id.clone();
    if let Some(l) = new_link {
        add_link(state, l);
    }

    if ev.kind != "think" {
        let entry = FeedEntry {
            n: JsNum(0.0),
            ts: JsNum(ts),
            sid: feed_sid,
            aid: aid.into(),
            label: if a.kind == "head" { String::new() } else { a.label.clone() },
            kind: ev.kind.clone(),
            station: ev.station.clone().filter(|x| !x.is_empty()).unwrap_or_else(|| a.station.clone()),
            summary: ev_summary.into(),
            tool: ev_tool.into(),
            ok: ev.ok,
        };
        state.seq = JsNum(state.seq.0 + 1.0);
        let entry = FeedEntry { n: state.seq, ..entry };
        if !(ev.kind == "tool_end" && ev.ok != Some(false)) {
            feed(state, entry);
        }
    }
}

/// Preserve only the timeline fields of a completed workflow job leaving the roster.
fn retire(s: &mut Session, id: &str) {
    let Some(a) = s.agents.remove(id) else { return };
    if a.status != "done" || !a.is_workflow() {
        return;
    }
    let mut row = serde_json::json!({"id":a.id,"batch":a.batch,"phase":a.phase,"label":a.label,
        "startedAt":a.started_at,"endedAt":a.ended_at});
    if let Some(v) = a.extra.get("outcome") {
        row["outcome"] = v.clone();
    }
    let parent = a
        .extra
        .get("parentToolUseId")
        .and_then(Value::as_str)
        .and_then(|k| s.spawns.get(k))
        .and_then(|p| p.get("parent"));
    if let Some(v) = a.extra.get("parentId").or(parent) {
        row["parentId"] = v.clone();
    }
    s.retired.push(row);
    if s.retired.len() > AGENTS_MAX * 10 {
        s.retired.remove(0);
    }
}

pub fn prune(s: &mut Session, ts: f64) {
    let expired: Vec<_> = s
        .agents
        .values()
        .filter(|a| {
            a.id != "main" && a.status == "done" && a.ended_at.is_some_and(|e| e.0 != 0.0 && ts - e.0 > DONE_KEEP_MS)
        })
        .map(|a| a.id.clone())
        .collect();
    for id in expired {
        retire(s, &id);
    }
    let mut left: Vec<_> =
        s.agents.values().filter(|a| a.id != "main").map(|a| (a.status != "done", a.last_at.0, a.id.clone())).collect();
    if left.len() <= AGENTS_MAX {
        return;
    }
    // Array.prototype.sort is stable (lastAt is never NaN / -0: ts = ev.ts || now)
    left.sort_by(|x, y| x.0.cmp(&y.0).then_with(|| x.1.total_cmp(&y.1)));
    let drop = left.len() - AGENTS_MAX;
    for (_, _, id) in left.into_iter().take(drop) {
        retire(s, &id);
    }
}

/// `resolveAgent(s, ref)`: agent id for an id, id suffix or display label (first match in JS order).
pub fn resolve_agent(s: &Session, r: Option<&str>) -> Option<String> {
    let r = r.filter(|r| !r.is_empty())?;
    if r == "main" {
        return Some("main".into());
    }
    if s.agents.contains_key(r) {
        return Some(r.into());
    }
    s.agents
        .values()
        .filter(|a| a.id != "main")
        .find(|a| a.id.ends_with(r) || r.ends_with(a.id.as_str()) || (!a.label.is_empty() && a.label == r))
        .map(|a| a.id.clone())
}

/// `latestSession(state)`.
pub fn latest_session(state: &State) -> Option<String> {
    let mut best: Option<&Session> = None;
    for s in state.sessions.values() {
        if best.is_none_or(|b| s.last_at.0 > b.last_at.0) {
            best = Some(s);
        }
    }
    best.map(|s| s.id.clone())
}

/// `snapshot(state)` = `JSON.parse(JSON.stringify({sessions, feed, seq, links}))`.
pub fn snapshot(state: &State) -> Value {
    serde_json::json!({
        "sessions": serde_json::to_value(&state.sessions).unwrap_or_default(),
        "feed": serde_json::to_value(&state.feed).unwrap_or_default(),
        "seq": serde_json::to_value(state.seq).unwrap_or_default(),
        "links": serde_json::to_value(&state.links).unwrap_or_default(),
    })
}

/// Restore `state` from a handoff `state` value (dev restart). Returns false when the shape is wrong
/// (`sessions` not an object or `feed` not an array). `seq = Number(seq) || 0`.
/// Divergence: a session / feed record that does not fit the typed shape also gives false
/// (Node would take any JSON; handoffs only ever carry this server's own snapshot()).
pub fn restore(state: &mut State, v: &Value) -> bool {
    let (Some(sessions), Some(feed)) =
        (v.get("sessions").filter(|x| x.is_object()), v.get("feed").filter(|x| x.is_array()))
    else {
        return false;
    };
    let Ok(sessions) = serde_json::from_value::<JsMap<Session>>(sessions.clone()) else {
        return false;
    };
    let Ok(feed) = serde_json::from_value::<Vec<FeedEntry>>(feed.clone()) else {
        return false;
    };
    let seq = match v.get("seq") {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(t)) => {
            let t = t.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Some(_) => f64::NAN,
    };
    state.sessions = sessions;
    state.feed = feed;
    state.seq = JsNum(if seq.is_nan() || seq == 0.0 { 0.0 } else { seq });
    // `Array.isArray(h.state.links) ? h.state.links : []` (a record that is not a link is dropped)
    state.links = match v.get("links") {
        Some(Value::Array(l)) => l.iter().filter_map(|x| serde_json::from_value::<Link>(x.clone()).ok()).collect(),
        _ => Vec::new(),
    };
    state.last_feed = None;
    true
}
