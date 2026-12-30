//! The lab actor (owner: server): one task owns State, the SSE clients, transcripts, sidRoot,
//! caches and timers. Everything else talks to it through a [`LabHandle`], so a snapshot and the
//! subscription that follows it happen in one actor step (no gap between snapshot and live frames).

use super::sse::{ClientId, Clients, SseBody};
use crate::bgtasks::{JobReader, Work};
use crate::clock::SharedClock;
use crate::event::LabEvent;
use crate::event::{frame, Assets, Handoff, Hello};
use crate::js::{js_string, truthy};
use crate::sources::Transcripts;
use crate::state::State;
use crate::transcript::TailerOpts;
use crate::workflow::JournalCache;
use indexmap::{IndexMap, IndexSet};
use serde_json::{json, Map, Value};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

pub const MAX_SESSIONS: usize = 12;
pub const SWEEP_MS: f64 = 10_000.0;
pub const SYNC_MS: f64 = 5_000.0;
pub const HEARTBEAT_MS: f64 = 15_000.0;
pub const SYS_MS: f64 = 1_000.0;
pub const USAGE_THROTTLE_MS: f64 = 4_000.0;
pub const SID_ROOT_MAX: usize = 64;
/// `events.slice(0, 20)` on POST /hook.
pub const HOOK_EVENTS_MAX: usize = 20;

/// Most `/stream` clients at once (Node has no cap; each queue is capped by
/// `sse::MAX_QUEUED_BYTES`, so a flood of never-reading clients stays bounded).
pub const MAX_STREAM_CLIENTS: usize = 128;

/// `repoLast`: at most one repo resolve per agent every REPO_EVERY_MS, at most REPO_LAST_MAX agents.
pub const REPO_EVERY_MS: f64 = 500.0;
pub const REPO_LAST_MAX: usize = 2000;
/// `p.length <= 4096` for a path the hook / parser sent.
pub const REPO_PATH_MAX: usize = 4096;

/// What createLabServer(opts) needs (built from cli::Opts by main).
#[derive(Clone, Debug)]
pub struct LabOpts {
    pub root: PathBuf,
    pub projects_root: PathBuf,
    /// Some("default" | "swarm" | "world") in demo mode.
    pub demo: Option<String>,
    pub tail: bool,
    pub project: Option<String>,
    pub dev: bool,
    pub lan: bool,
    pub sync_ms: f64,
    pub agent_idle_ms: f64,
    pub proc_root: PathBuf,
    pub sys_root: PathBuf,
    /// false = no sampler (tests)
    pub sysmon: bool,
    /// `opts.repos !== false`: repo detection (a test may swap [`Lab::repo_res`] before spawn,
    /// as Node's `opts.repoResolver`; the resolver reads the lab clock, as `opts.now`)
    pub repos: bool,
    /// the other coding agents (None = Claude Code only: demo, tests, `--no-agents`)
    pub agents: Option<crate::agents::Roots>,
}

/// Run a closure inside the actor (tests, and anything that needs to read the lab in one step).
pub type LabFn = Box<dyn FnOnce(&mut Lab) + Send>;

/// Messages to the actor.
pub enum Cmd {
    /// publish(raw events)
    Publish(Vec<Value>),
    /// POST /hook body (already parsed JSON)
    Hook(Value),
    /// POST /statusline body
    Statusline(Value),
    /// GET /stream: snapshot + subscribe in one step; with what background jobs wrote last?
    Subscribe(oneshot::Sender<(ClientId, SseBody)>, bool),
    /// /stream client went away
    Unsubscribe(ClientId),
    /// GET /api/state; with what background jobs wrote last?
    Hello(oneshot::Sender<Hello>, bool),
    /// dev: state for the next server process
    Handoff(oneshot::Sender<Handoff>),
    /// dev: pick up the previous process's state; replies true when restored
    Restore(Box<Handoff>, oneshot::Sender<bool>),
    /// dev: browser files changed
    AssetsChanged,
    /// dev: browser files changed, reply with `assetsChanged()`'s return value
    AssetsChangedReply(oneshot::Sender<Option<Assets>>),
    /// timers
    Sweep,
    Sync,
    Heartbeat,
    SysTick,
    /// tailer poll interval
    TailPoll,
    /// start backfill / demo / tailer; replies with the tailed project (or an error message)
    StartSources(oneshot::Sender<Result<Option<String>, String>>),
    /// run a closure on the lab
    With(LabFn),
    /// close(): end streams, stop timers and sources
    Close(oneshot::Sender<()>),
}

/// Cloneable address of the lab actor.
#[derive(Clone)]
pub struct LabHandle {
    tx: mpsc::UnboundedSender<Cmd>,
}

impl LabHandle {
    pub fn send(&self, c: Cmd) {
        let _ = self.tx.send(c);
    }
    pub fn publish(&self, evs: Vec<Value>) {
        self.send(Cmd::Publish(evs));
    }
    pub async fn hello(&self, output: bool) -> Option<Hello> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Hello(tx, output));
        rx.await.ok()
    }
    pub async fn subscribe(&self, output: bool) -> Option<(ClientId, SseBody)> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Subscribe(tx, output));
        rx.await.ok()
    }
    pub async fn handoff(&self) -> Option<Handoff> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Handoff(tx));
        rx.await.ok()
    }
    pub async fn restore(&self, h: Handoff) -> bool {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Restore(Box::new(h), tx));
        rx.await.unwrap_or(false)
    }
    /// `assetsChanged()`: None outside dev mode, else the current versions.
    pub async fn assets_changed(&self) -> Option<Assets> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::AssetsChangedReply(tx));
        rx.await.ok().flatten()
    }
    pub async fn start_sources(&self) -> Result<Option<String>, String> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::StartSources(tx));
        rx.await.unwrap_or(Ok(None))
    }
    /// Run `f` inside the actor and return its result (None once the lab is closed).
    pub async fn with<R: Send + 'static>(&self, f: impl FnOnce(&mut Lab) -> R + Send + 'static) -> Option<R> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::With(Box::new(move |lab| {
            let _ = tx.send(f(lab));
        })));
        rx.await.ok()
    }
    pub async fn close(&self) {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Close(tx));
        let _ = rx.await;
    }
    /// The actor has stopped.
    pub fn is_closed(&self) -> bool {
        self.tx.is_closed()
    }
    /// Resolves once the actor has stopped (after close()); the HTTP listener stops accepting then.
    pub async fn closed(&self) {
        self.tx.closed().await
    }
}

/// Actor state (createLabServer's closure variables).
pub struct Lab {
    pub opts: LabOpts,
    pub clock: SharedClock,
    pub state: State,
    pub clients: Clients,
    pub transcripts: Transcripts,
    pub usage_throttle: IndexMap<String, f64>,
    /// sid → Claude Code pid (Linux only), at most SID_ROOT_MAX (oldest dropped)
    pub sid_root: IndexMap<String, i64>,
    /// Windows: hook ppids not found in a helper snapshot yet: sid → (ppid, retry until ms)
    pub win_pending: IndexMap<String, (i64, f64)>,
    pub synced: IndexSet<String>,
    pub journals: JournalCache,
    pub rates: crate::tokrate::RateCache,
    pub jobs: JobReader,
    pub modes: Vec<String>,
    /// 12 hex chars, random per process
    pub boot: String,
    pub assets: Option<Assets>,
    pub last_sys: Option<Value>,
    pub sampler: Option<crate::sysmon::Sampler>,
    pub tailer: Option<crate::transcript::Tailer>,
    pub tail_project: Option<String>,
    pub resume_tail: Option<crate::event::TailHandoff>,
    pub demo: Option<crate::demo::StopHandle>,
    /// dev: called after every non-empty publish (schedules the throttled handoff)
    pub on_change: Option<Box<dyn FnMut() + Send>>,
    /// `opts.sysEveryMs` (tests shorten it)
    pub sys_every_ms: f64,
    /// `opts.tailerOpts`
    pub tailer_opts: TailerOpts,
    /// `opts.backfill !== false`
    pub backfill_on_start: bool,
    /// repo detection (None with `repos: false`)
    pub repo_res: Option<crate::repos::RepoResolver>,
    /// sid \0 aid → last resolve time (oldest first)
    pub repo_last: IndexMap<String, f64>,
    /// country names: agent-name / custom-title of the main transcripts
    pub name_cache: crate::xsession::NameCache,
    /// cross-session messages appended to the main transcripts (`server.scanner`)
    pub scanner: crate::xsession::Scanner,
    /// xmsg keys already published
    pub xseen: crate::xsession::SeenSet,
    /// session index, built lazily once per publish() batch
    x_index: Option<crate::xsession::SessionIndex>,
    /// Herdr panes ↔ sessions
    herdr: crate::agents::herdr::Merge,
    me: Option<LabHandle>,
    timers: Vec<JoinHandle<()>>,
    sys_timer: Option<JoinHandle<()>>,
    /// batches the tailer emitted during start / poll_all, published right after
    tail_out: Arc<Mutex<Vec<Vec<Value>>>>,
}

/// An unresolved marker from the parser / scanner: `type: 'xmsg'` with `_xto` or a truthy `_xin`.
fn is_marker(r: &Value) -> bool {
    r.get("type").and_then(Value::as_str) == Some("xmsg") && (r.get("_xto").is_some() || truthy(r.get("_xin")))
}

/// `path.isAbsolute(p)` for a path sent by the hook / parser.
fn is_abs(p: &str) -> bool {
    p.starts_with('/')
        || (cfg!(windows)
            && (p.starts_with('\\') || {
                let b = p.as_bytes();
                b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'/' || b[2] == b'\\')
            }))
}

/// `countryFile(sid)` over the lab's fields.
pub fn country_file(
    transcripts: &Transcripts,
    tail_project: Option<&str>,
    projects_root: &Path,
    sid: &str,
) -> Option<PathBuf> {
    transcripts.get(sid).cloned().or_else(|| tail_project.map(|p| projects_root.join(p).join(format!("{sid}.jsonl"))))
}

/// `sessionNames()` over the lab's fields.
fn session_names(
    state: &State,
    transcripts: &Transcripts,
    tail_project: Option<&str>,
    projects_root: &Path,
    cache: &mut crate::xsession::NameCache,
) -> IndexMap<String, crate::xsession::Names> {
    let mut m = IndexMap::new();
    for sid in state.sessions.keys() {
        let Some(f) = country_file(transcripts, tail_project, projects_root, sid) else { continue };
        if let Some(n) = cache.get(&f) {
            m.insert(sid.to_string(), n);
        }
    }
    m
}

/// 12 random hex chars (`crypto.randomBytes(6).toString('hex')`).
pub fn boot_id() -> String {
    let mut b = [0u8; 6];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `path.resolve(p)`: absolute against the cwd, `.` / `..` / repeated separators folded (lexical).
pub fn js_resolve(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")).join(p)
    };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if out.parent().is_some() {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase())` (a string prefix, as Node).
pub fn under_root(p: &Path, root: &Path) -> bool {
    let r = crate::transcript::root_for(p, &js_resolve(root)).to_string_lossy().to_lowercase();
    let p = p.to_string_lossy().to_lowercase();
    p.starts_with(&r)
}

/// `path.basename(p)` (posix): last segment after trailing slashes are dropped.
pub fn js_basename(p: &str) -> &str {
    let t = p.trim_end_matches('/');
    if t.is_empty() {
        return "";
    }
    t.rsplit('/').next().unwrap_or("")
}

impl Lab {
    pub fn new(opts: LabOpts, clock: SharedClock) -> Self {
        let mut modes = vec![if opts.demo.is_some() { "demo" } else { "hooks" }.to_string()];
        if opts.tail {
            modes.push("tail".into());
        }
        let assets = if opts.dev { Some(crate::dev::asset_versions(&opts.root)) } else { None };
        let sampler = opts.sysmon.then(|| {
            let mut so = crate::sysmon::SamplerOpts {
                proc_root: opts.proc_root.clone(),
                sys_root: opts.sys_root.clone(),
                ..Default::default()
            };
            // a --proc-root other than /proc is a Linux fixture (tests), whatever this machine runs
            if opts.proc_root != std::path::Path::new("/proc") {
                so.platform = "linux".into();
            }
            crate::sysmon::Sampler::new(so)
        });
        let repo_res = opts.repos.then(|| crate::repos::RepoResolver::new(clock.clone()));
        let scanner =
            crate::xsession::Scanner::new(crate::xsession::SCAN_BUDGET, crate::xsession::SEEN_MAX, clock.clone());
        Self {
            repo_res,
            repo_last: IndexMap::new(),
            name_cache: crate::xsession::NameCache::default(),
            scanner,
            xseen: crate::xsession::SeenSet::default(),
            x_index: None,
            herdr: Default::default(),
            opts,
            clock,
            state: State::new(),
            clients: Clients::new(),
            transcripts: Transcripts::new(),
            usage_throttle: IndexMap::new(),
            sid_root: IndexMap::new(),
            win_pending: IndexMap::new(),
            synced: IndexSet::new(),
            journals: JournalCache::new(),
            rates: Default::default(),
            jobs: Default::default(),
            modes,
            boot: boot_id(),
            assets,
            last_sys: None,
            sampler,
            tailer: None,
            tail_project: None,
            resume_tail: None,
            demo: None,
            on_change: None,
            sys_every_ms: SYS_MS,
            tailer_opts: TailerOpts::default(),
            backfill_on_start: true,
            me: None,
            timers: Vec::new(),
            sys_timer: None,
            tail_out: Arc::new(Mutex::new(Vec::new())),
        }
    }

    /// Spawn the actor (and its timers) on the current tokio runtime.
    /// The timers are armed before this returns (as createLabServer's setInterval calls), so a
    /// virtual clock moved right after sees them.
    pub fn spawn(mut self) -> LabHandle {
        let (tx, rx) = mpsc::unbounded_channel();
        let handle = LabHandle { tx };
        self.me = Some(handle.clone());
        // sweeper (always), syncer (not in demo), heartbeat
        self.timers.extend(self.interval(SWEEP_MS, || Cmd::Sweep));
        if self.opts.demo.is_none() {
            let ms = if self.opts.sync_ms > 0.0 { self.opts.sync_ms } else { SYNC_MS };
            self.timers.extend(self.interval(ms, || Cmd::Sync));
        }
        self.timers.extend(self.interval(HEARTBEAT_MS, || Cmd::Heartbeat));
        tokio::spawn(self.run(rx));
        handle
    }

    /// `setInterval(() => me.send(cmd()), ms)` on the lab clock. The first sleep is registered
    /// now (a virtual clock orders timers by creation), the next ones right after each fire.
    fn interval(&self, ms: f64, cmd: fn() -> Cmd) -> Option<JoinHandle<()>> {
        let me = self.me.clone()?;
        let clock = self.clock.clone();
        let first = clock.sleep(ms);
        Some(tokio::spawn(async move {
            first.await;
            loop {
                me.send(cmd());
                clock.sleep(ms).await;
            }
        }))
    }

    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Cmd>) {
        while let Some(cmd) = rx.recv().await {
            match cmd {
                Cmd::Publish(evs) => self.publish(evs),
                Cmd::Hook(j) => self.on_hook(j),
                Cmd::Statusline(j) => self.on_statusline(j),
                Cmd::Subscribe(reply, output) => {
                    if self.clients.len() >= MAX_STREAM_CLIENTS {
                        continue; // reply dropped: the route answers 503
                    }
                    if let Err((id, _body)) = reply.send(self.subscribe(output)) {
                        // the request went away before it got its stream
                        if self.clients.remove(id) {
                            self.sys_watch();
                        }
                    }
                }
                Cmd::Unsubscribe(id) => {
                    if self.clients.remove(id) {
                        self.sys_watch();
                    }
                }
                Cmd::Hello(reply, output) => {
                    let _ = reply.send(self.hello(output));
                }
                Cmd::Handoff(reply) => {
                    let _ = reply.send(self.handoff());
                }
                Cmd::Restore(h, reply) => {
                    let _ = reply.send(self.restore(*h));
                }
                Cmd::AssetsChanged => {
                    self.assets_changed();
                }
                Cmd::AssetsChangedReply(reply) => {
                    let _ = reply.send(self.assets_changed());
                }
                Cmd::Sweep => {
                    self.sweep();
                }
                Cmd::Sync => {
                    self.sync();
                }
                Cmd::Heartbeat => self.broadcast(frame::HEARTBEAT),
                Cmd::SysTick => self.sys_tick(),
                Cmd::TailPoll => self.tail_poll(),
                Cmd::StartSources(reply) => {
                    let _ = reply.send(self.start_sources());
                }
                Cmd::With(f) => f(&mut self),
                Cmd::Close(reply) => {
                    self.close();
                    let _ = reply.send(());
                    return;
                }
            }
        }
    }

    /// `hello()`.
    /// What a job wrote last is text of a program: a browser on another device gets everything else.
    pub fn hello(&self, output: bool) -> Hello {
        let mut state = crate::state::snapshot(&self.state);
        if !output {
            let sessions = state.get_mut("sessions").and_then(Value::as_object_mut);
            for s in sessions.into_iter().flat_map(|m| m.values_mut()) {
                for j in s.get_mut("background").and_then(Value::as_array_mut).into_iter().flatten() {
                    j.as_object_mut().and_then(|j| j.shift_remove("last"));
                }
            }
        }
        Hello {
            state,
            server_now: crate::js::JsNum(self.clock.now_ms()),
            modes: self.modes.clone(),
            boot: self.boot.clone(),
            dev: self.opts.dev,
            assets: self.assets.clone(),
        }
    }

    /// `/stream`: frames [retry (dev)], snapshot, [last sys], then live; runs sysWatch.
    pub fn subscribe(&mut self, output: bool) -> (ClientId, SseBody) {
        let mut initial = Vec::new();
        if self.opts.dev {
            initial.push(frame::RETRY.to_string());
        }
        initial.push(frame::event("snapshot", &self.hello(output)));
        if let Some(s) = &self.last_sys {
            initial.push(frame::event("sys", s));
        }
        let out = self.clients.add(initial, output);
        self.sys_watch();
        out
    }

    /// Write a frame to every client; a client found gone counts as a close (sysWatch).
    fn broadcast(&mut self, data: &str) {
        self.broadcast_both(data, None);
    }

    /// What a page says to all the others.
    pub fn tell(&mut self, frame: &str) {
        self.broadcast(frame);
    }

    /// The same with another frame for those that do not get the output of jobs.
    fn broadcast_both(&mut self, data: &str, less: Option<&str>) {
        if !self.clients.broadcast(data, less).is_empty() {
            self.sys_watch();
        }
    }

    /// `sysActive()`: the 1 s sampler is running.
    pub fn sys_active(&self) -> bool {
        self.sys_timer.is_some()
    }

    /// `publish(events)`: sanitize → apply → pruneSessions → broadcast `ev` (never empty) → onChange.
    /// Unresolved xmsg markers become `xmsg` events (or nothing); `_paths` add `repo` events and a
    /// message to another session adds its `xmsg`, both applied before the event itself.
    pub fn publish(&mut self, raw: Vec<Value>) {
        let now = self.clock.now_ms();
        let mut out = Vec::new();
        self.x_index = None;
        for r in &raw {
            if is_marker(r) {
                // unresolved marker from the parser / scanner: becomes an xmsg event or nothing
                let mut t = r.clone();
                if let Some(o) = t.as_object_mut() {
                    o.insert("type".into(), "think".into());
                }
                let x = crate::mapping::sanitize(&t, now).and_then(|base| self.xmsg_of(r, &base, now));
                if let Some(x) = x {
                    crate::state::apply(&mut self.state, &x, now);
                    out.push(x);
                }
                continue;
            }
            let Some(ev) = crate::mapping::sanitize(r, now) else { continue };
            if let Some(paths) = r.get("_paths").filter(|p| truthy(Some(p))) {
                for re in self.repo_events(&ev, paths) {
                    if let Some(re) = crate::mapping::sanitize(&re, now) {
                        crate::state::apply(&mut self.state, &re, now);
                        out.push(re);
                    }
                }
            }
            // a message to another session: its link goes in first (the reducer then keeps the
            // tool call's own in-session link out, same key)
            if ev.kind == "tool_start"
                && (ev.talk_kind.as_deref().is_some_and(|k| !k.is_empty()) || truthy(r.get("_xto")))
            {
                if let Some(x) = self.xmsg_of(r, &ev, now) {
                    crate::state::apply(&mut self.state, &x, now);
                    out.push(x);
                }
            }
            crate::state::apply(&mut self.state, &ev, now);
            out.push(ev);
        }
        self.prune_sessions();
        if out.is_empty() {
            return;
        }
        self.changed();
        let data = frame::event("ev", &out);
        let mut told = false;
        for bg in out.iter_mut().filter_map(|e| e.bg.as_mut()) {
            told |= bg.last.take().is_some();
        }
        let less = told.then(|| frame::event("ev", &out));
        self.broadcast_both(&data, less.as_deref());
    }

    /// `countryFile(sid)`: the learnt main transcript, else (tail mode) `<root>/<tailed project>/<sid>.jsonl`.
    pub fn country_file(&self, sid: &str) -> Option<PathBuf> {
        country_file(&self.transcripts, self.tail_project.as_deref(), &self.opts.projects_root, sid)
    }

    /// `repoEvents(ev, paths)`: `repo` events for an event's absolute paths (tool paths first, the
    /// session cwd last). Home = the head's cwd; the first tool path in a repo moves the agent; the
    /// cwd alone only places an agent that has no repo yet. Throttled per agent (REPO_EVERY_MS).
    pub fn repo_events(&mut self, ev: &LabEvent, paths: &Value) -> Vec<Value> {
        let Some(res) = self.repo_res.as_mut() else { return Vec::new() };
        let Some(arr) = paths.as_array() else { return Vec::new() };
        let list: Vec<&str> = arr
            .iter()
            .filter_map(Value::as_str)
            .filter(|p| crate::js::utf16_len(p) <= REPO_PATH_MAX && is_abs(p))
            .take(crate::repos::PATHS_MAX)
            .collect();
        let Some(&cwd) = list.last() else { return Vec::new() };
        let k = format!("{}\0{}", ev.sid, ev.aid);
        let t = self.clock.now_ms();
        // `repoLast.get(k) || -Infinity`
        let last = self.repo_last.get(&k).copied().filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(f64::NEG_INFINITY);
        if t - last < REPO_EVERY_MS {
            return Vec::new();
        }
        self.repo_last.shift_remove(&k);
        self.repo_last.insert(k, t);
        if self.repo_last.len() > REPO_LAST_MAX {
            self.repo_last.shift_remove_index(0);
        }
        let ses = self.state.sessions.get(&ev.sid);
        let known = |r: &crate::repos::RepoInfo| {
            ses.and_then(|s| s.repos.get(&r.key)).is_some_and(|e| e.branch == r.branch && e.kind == r.kind)
        };
        let a = ses.and_then(|s| s.agents.get(&ev.aid));
        let cwd_repo = res.repo_of(cwd);
        let mut first = None;
        for p in &list[..list.len() - 1] {
            first = res.repo_of(p);
            if first.is_some() {
                break;
            }
        }
        if first.is_none() && a.is_none_or(|a| a.repo.is_empty()) {
            first = cwd_repo.clone();
        }
        let mut out = Vec::new();
        let base = |repo: &crate::repos::RepoInfo, home: bool| {
            let mut o = Map::new();
            o.insert("ts".into(), json!(ev.ts.0));
            o.insert("sid".into(), json!(ev.sid));
            o.insert("aid".into(), json!(ev.aid));
            o.insert("type".into(), json!("repo"));
            o.insert("repo".into(), json!(repo));
            if home {
                o.insert("home".into(), json!(true));
            }
            Value::Object(o)
        };
        if ev.aid == "main" {
            if let Some(home) = &cwd_repo {
                if ses.is_none_or(|s| s.home_repo != home.key) || !known(home) {
                    out.push(base(home, true));
                }
            }
        }
        if let Some(f) = &first {
            if a.is_none_or(|a| a.repo != f.key) || !known(f) {
                out.push(base(f, false));
            }
        }
        out
    }

    /// `sessionNames()`: sid → names of every session whose main transcript is known.
    pub fn session_names(&mut self) -> IndexMap<String, crate::xsession::Names> {
        session_names(
            &self.state,
            &self.transcripts,
            self.tail_project.as_deref(),
            &self.opts.projects_root,
            &mut self.name_cache,
        )
    }

    /// `xmsgOf(raw, ev)`: the `xmsg` event of a marker (or of a tool_start talking to another
    /// session), sanitized, once per key; None otherwise.
    fn xmsg_of(&mut self, raw: &Value, ev: &LabEvent, now: f64) -> Option<LabEvent> {
        let mut m = if is_marker(raw) {
            raw.clone()
        } else if ev.kind == "tool_start" && ev.tool_use_id.as_deref().is_some_and(|t| !t.is_empty()) {
            let to = match raw.get("_xto") {
                Some(Value::String(x)) => x.clone(),
                _ if ev.talk_kind.as_deref() == Some("task") => ev.talk_to.clone().unwrap_or_default(),
                _ => String::new(),
            };
            if to.is_empty() {
                return None;
            }
            json!({ "ts": ev.ts.0, "sid": ev.sid, "aid": ev.aid, "type": "xmsg", "_xto": to, "k": ev.tool_use_id })
        } else {
            return None;
        };
        let k = if truthy(m.get("k")) { js_string(&m["k"]) } else { String::new() };
        let o = m.as_object_mut()?;
        o.insert("sid".into(), json!(ev.sid));
        o.insert("aid".into(), json!(ev.aid));
        o.insert("ts".into(), json!(ev.ts.0));
        o.insert("k".into(), json!(k));
        // lazily: a message to an agent of the sender's own session (most of them) needs no index
        let Lab { state, transcripts, tail_project, opts, name_cache, x_index, .. } = self;
        let mut build = || {
            let names = session_names(state, transcripts, tail_project.as_deref(), &opts.projects_root, name_cache);
            crate::xsession::session_index(state, &names)
        };
        let x = crate::xsession::resolve_marker(state, x_index, &mut build, &m)?;
        let xk = x.get("k").map(js_string).unwrap_or_default();
        if !self.xseen.add(&xk) {
            return None;
        }
        crate::mapping::sanitize(&x, now)
    }

    /// After a /clear the same process has a new session: who opened the old one opened this one too.
    fn same_process(&mut self, sid: &str) {
        let Some(pid) = self.sid_root.get(sid).filter(|_| !self.jobs.starts.contains_key(sid)) else { return };
        let mut others = self.sid_root.iter().filter(|(other, p)| *p == pid && *other != sid);
        let start = others.find_map(|(other, _)| self.jobs.starts.get(other).filter(|(by, _)| by != sid)).cloned();
        if let Some(start) = start {
            self.jobs.starts.insert(sid.to_string(), start);
        }
    }

    /// `countryEvents(now, only)`: `country` events for sessions whose name / key changed.
    pub fn country_events(&mut self, now: f64, only: Option<&str>) -> Vec<Value> {
        let mut out = Vec::new();
        let ids: Vec<String> = self.state.sessions.keys().into_iter().map(str::to_string).collect();
        for sid in ids {
            if only.is_some_and(|o| o != sid) {
                continue;
            }
            if self.state.sessions.get(&sid).is_some_and(|s| s.agent.is_some()) {
                continue; // another agent's session has no Claude Code transcript
            }
            let Some(f) = self.country_file(&sid) else { continue };
            let dir =
                f.parent().and_then(Path::file_name).map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            let names = self.name_cache.get(&f);
            self.same_process(&sid);
            let Some(s) = self.state.sessions.get(&sid) else { continue };
            let c = crate::xsession::country_of(&dir, names.as_ref(), &s.label);
            let start = self.jobs.starts.get(&sid);
            let given = start.map(|(_, name)| crate::redact::short(name, 32)).filter(|n| !n.is_empty());
            let (name, by) = (given.unwrap_or(c.name), start.map(|(by, _)| by.clone()));
            if s.country.as_ref().is_none_or(|x| x.name != name || x.key != c.key || x.by != by) {
                let mut ev =
                    json!({ "ts": now, "sid": sid, "aid": "main", "type": "country", "name": name, "key": c.key });
                if let Some(by) = by {
                    ev["by"] = by.into();
                }
                out.push(ev);
            }
        }
        out
    }

    /// `opts.onChange()` (dev: cli-dev's hook arms the throttled handoff).
    fn changed(&mut self) {
        if let Some(f) = self.on_change.as_mut() {
            f();
        }
    }

    /// Empty placeholders cannot evict a country. Within each group, newest first (stable).
    pub fn prune_sessions(&mut self) {
        if self.state.sessions.len() <= MAX_SESSIONS {
            return;
        }
        let mut list: Vec<_> =
            self.state.sessions.values().map(|s| (s.id.clone(), s.has_activity, s.last_at.0)).collect();
        list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.total_cmp(&a.2)));
        for (id, _, _) in list.into_iter().skip(MAX_SESSIONS) {
            self.state.sessions.remove(&id);
        }
    }

    /// POST /hook: publish `events.slice(0, 20)`, then hookUsage + learnRoot for `evs[0].sid`.
    /// Divergence: a `null` body (Node throws) is a no-op here.
    /// Events that are not objects are dropped; `_paths` / `_xin` (and `_xto`, except a string on a
    /// tool_start) are stripped, then the body's `paths` (≤ PATHS_MAX) go on the first event.
    pub fn on_hook(&mut self, j: Value) {
        let mut evs: Vec<Value> = j
            .get("events")
            .and_then(Value::as_array)
            .map(|a| a.iter().take(HOOK_EVENTS_MAX).filter(|e| e.is_object() || e.is_array()).cloned().collect())
            .unwrap_or_default();
        for e in evs.iter_mut() {
            let Some(o) = e.as_object_mut() else { continue };
            o.shift_remove("_paths");
            let keep = o.get("_xto").is_some_and(Value::is_string)
                && o.get("type").and_then(Value::as_str) == Some("tool_start");
            if !keep {
                o.shift_remove("_xto");
            }
            o.shift_remove("_xin");
        }
        if let (Some(Value::Object(o)), Some(Value::Array(p))) = (evs.first_mut(), j.get("paths")) {
            o.insert("_paths".into(), Value::Array(p.iter().take(crate::repos::PATHS_MAX).cloned().collect()));
        }
        let sid = evs.first().and_then(|e| e.get("sid")).filter(|s| truthy(Some(s))).map(js_string);
        self.publish(evs);
        if let Some(sid) = sid.filter(|s| self.state.sessions.contains_key(s)) {
            self.hook_usage(&sid, j.get("transcriptPath"));
            self.learn_root(&sid, j.get("ppid"));
        }
    }

    /// POST /statusline: publish a statusline event when `session_id` is a string.
    pub fn on_statusline(&mut self, j: Value) {
        let Some(sid) = j.get("session_id").and_then(Value::as_str) else { return };
        let ev = json!({
            "ts": self.clock.now_ms(),
            "sid": sid,
            "aid": "main",
            "type": "statusline",
            "sl": crate::mapping::statusline_fields(&j),
        });
        self.publish(vec![ev]);
    }

    /// `hookUsage(sid, transcriptPath)`.
    pub fn hook_usage(&mut self, sid: &str, transcript_path: Option<&Value>) {
        if !truthy(transcript_path) {
            return;
        }
        let tp = PathBuf::from(js_string(transcript_path.unwrap_or(&Value::Null)));
        let now = self.clock.now_ms();
        let p = js_resolve(&tp);
        let inside = under_root(&p, &self.opts.projects_root);
        if !self.transcripts.contains_key(sid) && inside {
            self.transcripts.insert(sid.to_string(), p.clone());
            let ce = self.country_events(now, Some(sid));
            if !ce.is_empty() {
                self.publish(ce);
            }
        }
        if now - self.usage_throttle.get(sid).copied().unwrap_or(0.0) < USAGE_THROTTLE_MS {
            return;
        }
        self.usage_throttle.insert(sid.to_string(), now);
        if !inside {
            return;
        }
        let Some(u) = crate::transcript::read_latest_usage(&p) else { return };
        let mut ev = Map::new();
        ev.insert("ts".into(), json!(now));
        ev.insert("sid".into(), json!(sid));
        ev.insert("aid".into(), json!("main"));
        ev.insert("type".into(), json!("usage"));
        ev.insert("tokens".into(), json!({ "ctx": u.ctx }));
        if let Some(m) = u.model {
            ev.insert("model".into(), json!(m));
        }
        if let Some(b) = u.branch {
            ev.insert("branch".into(), json!(b));
        }
        if let Some(pm) = u.perm {
            ev.insert("perm".into(), json!(pm));
        }
        self.publish(vec![Value::Object(ev)]);
    }

    /// `learnRoot(sid, ppid)` (Linux: /proc; Windows: the helper's process snapshots).
    pub fn learn_root(&mut self, sid: &str, ppid: Option<&Value>) {
        let Some(pid) = ppid.and_then(Value::as_f64).filter(|p| p.is_finite() && p.fract() == 0.0) else { return };
        if pid <= 1.0 {
            return;
        }
        if let Some(s) = self.sampler.as_mut().filter(|s| s.windows) {
            if self.sid_root.get(sid).is_some_and(|k| s.win_alive(*k)) {
                return;
            }
            let root = s.claude_ancestor_win(pid as i64);
            if root != 0 {
                self.win_pending.shift_remove(sid);
                self.sid_root.insert(sid.to_string(), root);
                if self.sid_root.len() > SID_ROOT_MAX {
                    self.sid_root.shift_remove_index(0);
                }
            } else {
                // not in a snapshot yet: a quick one was asked for, retried on the next ticks
                self.win_pending.insert(sid.to_string(), (pid as i64, self.clock.now_ms() + 5000.0));
            }
            return;
        }
        if !self.sampler.as_ref().is_some_and(|s| s.linux) {
            return;
        }
        let proc_root = self.opts.proc_root.clone();
        if let Some(known) = self.sid_root.get(sid) {
            if proc_root.join(known.to_string()).exists() {
                return; // a resumed session gets a new pid
            }
        }
        let root = crate::sysmon::claude_ancestor(pid as i64, &proc_root);
        if root != 0 {
            self.sid_root.insert(sid.to_string(), root);
            if self.sid_root.len() > SID_ROOT_MAX {
                self.sid_root.shift_remove_index(0);
            }
        }
    }

    /// `sysWatch()`: start the 1 s sampler on the first client (reset lastSys + baseline), stop on the last.
    pub fn sys_watch(&mut self) {
        if self.sampler.is_none() {
            return;
        }
        if !self.clients.is_empty() && self.sys_timer.is_none() {
            // timer first: the baseline tick below may find every client gone and stop it again
            self.sys_timer =
                Some(self.interval(self.sys_every_ms, || Cmd::SysTick).unwrap_or_else(|| tokio::spawn(async {})));
            self.last_sys = None;
            self.sys_tick();
        } else if self.clients.is_empty() {
            if let Some(t) = self.sys_timer.take() {
                t.abort();
            }
        }
    }

    /// `sysTick()`.
    pub fn sys_tick(&mut self) {
        let now = self.clock.now_ms();
        if !self.win_pending.is_empty() {
            let pend: Vec<(String, (i64, f64))> = self.win_pending.drain(..).collect();
            for (sid, (pid, until)) in pend {
                let root = self.sampler.as_mut().map(|s| s.claude_ancestor_win(pid)).unwrap_or(0);
                if root != 0 {
                    self.sid_root.insert(sid, root);
                    if self.sid_root.len() > SID_ROOT_MAX {
                        self.sid_root.shift_remove_index(0);
                    }
                } else if now < until {
                    self.win_pending.insert(sid, (pid, until));
                }
            }
        }
        let agents = crate::sources::lab_agents(&self.state);
        let Some(sampler) = self.sampler.as_mut() else { return };
        let sid_root = &self.sid_root;
        let d = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sampler.sample(now, &agents, sid_root)))
            .ok()
            .flatten();
        let Some(d) = d else { return };
        let data = frame::event("sys", &d);
        self.last_sys = Some(d);
        self.broadcast(&data);
    }

    /// `sweep(now)`: returns the number of agents stopped.
    pub fn sweep(&mut self) -> usize {
        let now = self.clock.now_ms();
        let out =
            crate::sources::sweep(&self.state, &self.transcripts, &mut self.journals, self.opts.agent_idle_ms, now);
        let n = out.len();
        if n > 0 {
            self.publish(out);
        }
        n
    }

    /// `sync(now)` with the clock's now.
    pub fn sync(&mut self) -> usize {
        let now = self.clock.now_ms();
        self.sync_at(now)
    }

    /// `sync(now)`: returns the number of events published.
    pub fn sync_at(&mut self, now: f64) -> usize {
        // country names come first (agent-name / custom-title can change)
        let names = self.country_events(now, None);
        if !names.is_empty() {
            self.publish(names);
        }
        // Tail sessions have no hook transcript entry. Include their workflow journals
        // for terminal status and late failures, leaving plain discovery to the tailer.
        let mut files = self.transcripts.clone();
        if self.tail_project.is_some() {
            for sid in self.state.sessions.keys() {
                if !files.contains_key(sid) {
                    if let Some(file) = self.country_file(sid) {
                        files.insert(sid.to_string(), file);
                        self.synced.insert(sid.to_string());
                    }
                }
            }
        }
        let out = crate::sources::sync(
            &self.state,
            &files,
            &mut self.synced,
            &mut self.journals,
            self.opts.agent_idle_ms,
            now,
        );
        let n = out.len();
        if n > 0 {
            self.publish(out);
        }
        // messages appended since the last tick
        let list: Vec<(String, PathBuf)> = self
            .state
            .sessions
            .keys()
            .into_iter()
            .filter_map(|sid| self.transcripts.get(sid).map(|f| (sid.to_string(), f.clone())))
            .collect();
        let mut extra = self.scanner.scan(&list);
        extra.extend(self.work_events(now));
        if !extra.is_empty() {
            self.publish(extra);
        }
        n
    }

    /// sync(): token rates of the session heads and of the sub-agents at work (files that grew), and
    /// what they run in the background.
    fn work_events(&mut self, now: f64) -> Vec<Value> {
        let (mut out, mut work) = (Vec::new(), Vec::new());
        for ses in self.state.sessions.values() {
            let Some(main) = self.country_file(&ses.id) else { continue };
            let dir = main.parent().map(Path::to_path_buf).unwrap_or_default();
            let opts =
                crate::thoughts::TranscriptOpts { root: self.opts.projects_root.clone(), main: Some(main.clone()) };
            let mut files = Vec::new();
            for a in ses.agents.values().filter(|a| a.status != "done") {
                let is_main = a.id == "main";
                let file = if is_main {
                    Some(main.clone())
                } else {
                    crate::thoughts::agent_transcript(&dir, &ses.id, &a.id, &opts)
                };
                let Some(file) = file else { continue };
                if let Some(r) = self.rates.fresh(&file, is_main) {
                    out.push(
                        json!({ "ts": now.min(r.at), "sid": ses.id, "aid": a.id, "type": "usage", "rate": r.value() }),
                    );
                }
                files.push((a.id.clone(), file));
            }
            let linux = self.sampler.as_ref().is_some_and(|s| s.linux);
            let gone = linux
                && self.sid_root.get(&ses.id).is_some_and(|pid| !self.opts.proc_root.join(pid.to_string()).exists());
            work.push(Work { ses, files, gone });
        }
        out.extend(self.jobs.update(&work, now));
        out
    }

    /// `backfill(now, skipProject)`: returns the number of sessions rebuilt.
    pub fn backfill(&mut self, skip_project: Option<&str>) -> usize {
        let now = self.clock.now_ms();
        let evs =
            crate::sources::backfill(&self.opts.projects_root, skip_project, &self.state, &mut self.transcripts, now);
        let n = evs.len();
        if n > 0 {
            self.publish(evs);
        }
        self.sync_at(now);
        n
    }

    /// What Herdr sees in its panes (see [`crate::agents::herdr`]).
    pub fn herdr_seen(&mut self, panes: &[crate::agents::herdr::Pane]) {
        let evs = self.herdr.update(&self.state, panes, self.clock.now_ms());
        if !evs.is_empty() {
            self.publish(evs);
        }
    }

    /// `handoff()`.
    pub fn handoff(&self) -> Handoff {
        Handoff {
            state: crate::state::snapshot(&self.state),
            transcripts: self.transcripts.iter().map(|(k, v)| (k.clone(), v.to_string_lossy().into_owned())).collect(),
            tail: self
                .tailer
                .as_ref()
                .zip(self.tail_project.as_ref())
                .map(|(t, p)| crate::event::TailHandoff { project: p.clone(), pos: t.position() }),
        }
    }

    /// `restore(h)`: refused in demo; in tail mode only with a valid tail.pos; transcripts re-checked.
    pub fn restore(&mut self, h: Handoff) -> bool {
        if self.opts.demo.is_some() {
            return false;
        }
        let shape_ok =
            h.state.get("sessions").is_some_and(Value::is_object) && h.state.get("feed").is_some_and(Value::is_array);
        if !shape_ok {
            return false;
        }
        let mut resume = None;
        if self.opts.tail {
            let Some(t) = h.tail.as_ref() else { return false };
            let want = self.opts.project.as_deref().filter(|p| !p.is_empty());
            let ok =
                !t.project.is_empty() && js_basename(&t.project) == t.project && want.is_none_or(|p| p == t.project);
            if !ok {
                return false;
            }
            resume = Some(t.clone());
        }
        if !crate::state::restore(&mut self.state, &h.state) {
            return false;
        }
        if resume.is_some() {
            self.resume_tail = resume;
        }
        for (sid, p) in &h.transcripts {
            let rp = js_resolve(Path::new(p));
            if under_root(&rp, &self.opts.projects_root) {
                self.transcripts.insert(sid.clone(), rp);
            }
        }
        self.prune_sessions();
        true
    }

    /// `assetsChanged()` (dev only): broadcast `assets` when the hashes moved. None outside dev.
    pub fn assets_changed(&mut self) -> Option<Assets> {
        if !self.opts.dev {
            return None;
        }
        let next = crate::dev::asset_versions(&self.opts.root);
        if self.assets.as_ref() == Some(&next) {
            return Some(next);
        }
        self.assets = Some(next.clone());
        let data = frame::event("assets", &next);
        self.broadcast(&data);
        Some(next)
    }

    /// Publish what the tailer emitted (backlog / live batches), in order.
    fn drain_tail(&mut self, replay: bool) {
        let batches = std::mem::take(&mut *self.tail_out.lock().unwrap_or_else(|e| e.into_inner()));
        for mut b in batches {
            if replay {
                for e in &mut b {
                    e["silent"] = true.into();
                }
            }
            self.publish(b);
        }
    }

    fn tail_poll(&mut self) {
        if let Some(t) = self.tailer.as_mut() {
            t.poll_all();
        }
        self.drain_tail(false);
    }

    /// `startSources()`: backfill (not demo) → demo → tailer (resume from the restored handoff).
    pub fn start_sources(&mut self) -> Result<Option<String>, String> {
        // tail mode: the tailed project (the restored one after a dev restart) is rebuilt by the tailer
        let project = if self.opts.tail {
            self.opts
                .project
                .clone()
                .filter(|p| !p.is_empty())
                .or_else(|| self.resume_tail.as_ref().map(|r| r.project.clone()))
                .or_else(|| crate::transcript::latest_project(&self.opts.projects_root))
        } else {
            None
        };
        if self.opts.demo.is_none() && self.backfill_on_start {
            self.backfill(project.as_deref());
        }
        if let (Some(scenario), Some(me)) = (self.opts.demo.clone(), self.me.clone()) {
            self.demo = Some(crate::demo::start_demo(&scenario, self.clock.clone(), move |evs| me.publish(evs)));
        }
        if let (Some(roots), Some(me)) = (self.opts.agents.take(), self.me.clone()) {
            crate::agents::spawn(roots, me, self.clock.clone());
        }
        if !self.opts.tail {
            return Ok(None);
        }
        let Some(project) = project else {
            return Err(format!(
                "no Claude Code project transcripts found under {}",
                self.opts.projects_root.to_string_lossy()
            ));
        };
        let sink = self.tail_out.clone();
        let emit: crate::transcript::Emit =
            Box::new(move |evs| sink.lock().unwrap_or_else(|e| e.into_inner()).push(evs));
        let mut t = crate::transcript::Tailer::new(
            self.opts.projects_root.join(&project),
            self.tailer_opts.clone(),
            self.clock.clone(),
            emit,
        );
        let resume = self.resume_tail.take().filter(|r| r.project == project);
        t.start(resume.as_ref().map(|r| &r.pos));
        self.tailer = Some(t);
        self.tail_project = Some(project.clone());
        self.drain_tail(true);
        let poll = if self.tailer_opts.poll_ms > 0.0 { self.tailer_opts.poll_ms } else { 600.0 };
        self.timers.extend(self.interval(poll, || Cmd::TailPoll));
        Ok(Some(project))
    }

    /// `close()`.
    pub fn close(&mut self) {
        for t in self.timers.drain(..) {
            t.abort();
        }
        if let Some(t) = self.sys_timer.take() {
            t.abort();
        }
        if let Some(s) = self.sampler.as_mut() {
            s.stop();
        }
        if let Some(t) = self.tailer.as_mut() {
            t.stop();
        }
        if let Some(mut d) = self.demo.take() {
            d.stop();
        }
        self.clients.close_all();
        self.me = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basename_like_node() {
        assert_eq!(js_basename("proj"), "proj");
        assert_eq!(js_basename("../etc"), "etc");
        assert_eq!(js_basename("proj/"), "proj");
        assert_eq!(js_basename(".."), "..");
        assert_eq!(js_basename(""), "");
    }

    #[cfg(unix)]
    #[test]
    fn resolve_is_lexical() {
        assert_eq!(js_resolve(Path::new("/a/./b/../c//d/")), PathBuf::from("/a/c/d"));
        assert_eq!(js_resolve(Path::new("/../x")), PathBuf::from("/x"));
        assert!(js_resolve(Path::new("rel")).is_absolute());
        assert!(under_root(Path::new("/Home/U/.claude/projects/x.jsonl"), Path::new("/home/u/.claude/projects")));
        assert!(!under_root(Path::new("/home/u/other.jsonl"), Path::new("/home/u/.claude/projects")));
        // another profile beside it
        let root = Path::new("/home/u/.claude/projects");
        assert!(under_root(Path::new("/home/u/.claude-work/projects/p/x.jsonl"), root));
        assert!(!under_root(Path::new("/home/u/.claude-work/other/x.jsonl"), root));
        assert!(!under_root(Path::new("/home/v/.claude-work/projects/p/x.jsonl"), root));
        assert!(!under_root(Path::new("/srv/.claude-work/projects/x.jsonl"), Path::new("/srv/logs")));
    }

    #[test]
    fn boot_ids_are_12_hex_and_differ() {
        let (a, b) = (boot_id(), boot_id());
        assert_eq!(a.len(), 12);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
