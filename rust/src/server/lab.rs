//! The lab actor (owner: server): one task owns State, the SSE clients, transcripts, sidRoot,
//! caches and timers. Everything else talks to it through a [`LabHandle`], so a snapshot and the
//! subscription that follows it happen in one actor step (no gap between snapshot and live frames).

use super::sse::{ClientId, Clients, SseBody};
use crate::clock::SharedClock;
use crate::event::{Assets, Handoff, Hello};
use crate::sources::Transcripts;
use crate::state::State;
use crate::workflow::JournalCache;
use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use std::path::PathBuf;
use tokio::sync::{mpsc, oneshot};

pub const MAX_SESSIONS: usize = 12;
pub const SWEEP_MS: f64 = 10_000.0;
pub const SYNC_MS: f64 = 5_000.0;
pub const HEARTBEAT_MS: f64 = 15_000.0;
pub const SYS_MS: f64 = 1_000.0;
pub const USAGE_THROTTLE_MS: f64 = 4_000.0;
pub const SID_ROOT_MAX: usize = 64;

/// What createLabServer(opts) needs (built from cli::Opts by main).
#[derive(Clone, Debug)]
pub struct LabOpts {
    pub root: PathBuf,
    pub projects_root: PathBuf,
    /// Some("default" | "swarm") in demo mode.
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
}

/// Messages to the actor.
pub enum Cmd {
    /// publish(raw events)
    Publish(Vec<Value>),
    /// POST /hook body (already parsed JSON)
    Hook(Value),
    /// POST /statusline body
    Statusline(Value),
    /// GET /stream: snapshot + subscribe in one step
    Subscribe(oneshot::Sender<(ClientId, SseBody)>),
    /// /stream client went away
    Unsubscribe(ClientId),
    /// GET /api/state
    Hello(oneshot::Sender<Hello>),
    /// dev: state for the next server process
    Handoff(oneshot::Sender<Handoff>),
    /// dev: pick up the previous process's state; replies true when restored
    Restore(Box<Handoff>, oneshot::Sender<bool>),
    /// dev: browser files changed
    AssetsChanged,
    /// timers
    Sweep,
    Sync,
    Heartbeat,
    SysTick,
    /// start backfill / demo / tailer; replies with the tailed project (or an error message)
    StartSources(oneshot::Sender<Result<Option<String>, String>>),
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
    pub async fn hello(&self) -> Option<Hello> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Hello(tx));
        rx.await.ok()
    }
    pub async fn subscribe(&self) -> Option<(ClientId, SseBody)> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Subscribe(tx));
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
    pub async fn start_sources(&self) -> Result<Option<String>, String> {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::StartSources(tx));
        rx.await.unwrap_or(Ok(None))
    }
    pub async fn close(&self) {
        let (tx, rx) = oneshot::channel();
        self.send(Cmd::Close(tx));
        let _ = rx.await;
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
    pub synced: IndexSet<String>,
    pub journals: JournalCache,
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
}

/// 12 random hex chars (`crypto.randomBytes(6).toString('hex')`).
pub fn boot_id() -> String {
    let mut b = [0u8; 6];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

impl Lab {
    pub fn new(opts: LabOpts, clock: SharedClock) -> Self {
        let mut modes = vec![if opts.demo.is_some() { "demo" } else { "hooks" }.to_string()];
        if opts.tail {
            modes.push("tail".into());
        }
        let assets = if opts.dev { Some(crate::dev::asset_versions(&opts.root)) } else { None };
        Self {
            opts,
            clock,
            state: State::new(),
            clients: Clients::new(),
            transcripts: Transcripts::new(),
            usage_throttle: IndexMap::new(),
            sid_root: IndexMap::new(),
            synced: IndexSet::new(),
            journals: JournalCache::new(),
            modes,
            boot: boot_id(),
            assets,
            last_sys: None,
            sampler: None,
            tailer: None,
            tail_project: None,
            resume_tail: None,
            demo: None,
            on_change: None,
        }
    }

    /// Spawn the actor (and its timers) on the current tokio runtime.
    pub fn spawn(self) -> LabHandle {
        let (tx, rx) = mpsc::unbounded_channel();
        let handle = LabHandle { tx };
        tokio::spawn(self.run(rx, handle.clone()));
        handle
    }

    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Cmd>, me: LabHandle) {
        let _ = me; // TODO(server): start the sweep / sync / heartbeat timers on self.clock, feeding `me`
        while let Some(cmd) = rx.recv().await {
            match cmd {
                Cmd::Publish(evs) => self.publish(evs),
                Cmd::Hook(j) => self.on_hook(j),
                Cmd::Statusline(j) => self.on_statusline(j),
                Cmd::Subscribe(reply) => {
                    let _ = reply.send(self.subscribe());
                }
                Cmd::Unsubscribe(id) => {
                    if self.clients.remove(id) {
                        self.sys_watch();
                    }
                }
                Cmd::Hello(reply) => {
                    let _ = reply.send(self.hello());
                }
                Cmd::Handoff(reply) => {
                    let _ = reply.send(self.handoff());
                }
                Cmd::Restore(h, reply) => {
                    let _ = reply.send(self.restore(*h));
                }
                Cmd::AssetsChanged => self.assets_changed(),
                Cmd::Sweep => self.sweep(),
                Cmd::Sync => self.sync(),
                Cmd::Heartbeat => {
                    self.clients.broadcast(crate::event::frame::HEARTBEAT);
                }
                Cmd::SysTick => self.sys_tick(),
                Cmd::StartSources(reply) => {
                    let _ = reply.send(self.start_sources());
                }
                Cmd::Close(reply) => {
                    self.close();
                    let _ = reply.send(());
                    return;
                }
            }
        }
    }

    /// `hello()`.
    pub fn hello(&self) -> Hello {
        Hello {
            state: crate::state::snapshot(&self.state),
            server_now: crate::js::JsNum(self.clock.now_ms()),
            modes: self.modes.clone(),
            boot: self.boot.clone(),
            dev: self.opts.dev,
            assets: self.assets.clone(),
        }
    }

    /// `/stream`: frames [retry (dev)], snapshot, [last sys], then live; runs sysWatch.
    pub fn subscribe(&mut self) -> (ClientId, SseBody) {
        let mut initial = Vec::new();
        if self.opts.dev {
            initial.push(crate::event::frame::RETRY.to_string());
        }
        initial.push(crate::event::frame::event("snapshot", &self.hello()));
        if let Some(s) = &self.last_sys {
            initial.push(crate::event::frame::event("sys", s));
        }
        let out = self.clients.add(initial);
        self.sys_watch();
        out
    }

    /// `publish(events)`: sanitize → apply → pruneSessions → broadcast `ev` (never empty) → onChange.
    pub fn publish(&mut self, raw: Vec<Value>) {
        let now = self.clock.now_ms();
        let mut out = Vec::new();
        for r in &raw {
            if let Some(ev) = crate::mapping::sanitize(r, now) {
                crate::state::apply(&mut self.state, &ev, now);
                out.push(ev);
            }
        }
        self.prune_sessions();
        if out.is_empty() {
            return;
        }
        if let Some(f) = self.on_change.as_mut() {
            f();
        }
        let frame = crate::event::frame::event("ev", &out);
        self.clients.broadcast(&frame);
    }

    /// `pruneSessions()`: keep the MAX_SESSIONS sessions with the highest lastAt (stable sort).
    pub fn prune_sessions(&mut self) {}

    /// POST /hook: publish `events.slice(0, 20)`, then hookUsage + learnRoot for `evs[0].sid`.
    pub fn on_hook(&mut self, j: Value) {
        let _ = j;
    }

    /// POST /statusline: publish a statusline event when `session_id` is a string.
    pub fn on_statusline(&mut self, j: Value) {
        let _ = j;
    }

    /// `hookUsage(sid, transcriptPath)`.
    pub fn hook_usage(&mut self, sid: &str, transcript_path: Option<&Value>) {
        let _ = (sid, transcript_path);
    }

    /// `learnRoot(sid, ppid)` (Linux only).
    pub fn learn_root(&mut self, sid: &str, ppid: Option<&Value>) {
        let _ = (sid, ppid);
    }

    /// `sysWatch()`: start the 1 s sampler on the first client (reset lastSys + baseline), stop on the last.
    pub fn sys_watch(&mut self) {}

    /// `sysTick()`.
    pub fn sys_tick(&mut self) {}

    /// `sweep(now)`.
    pub fn sweep(&mut self) {}

    /// `sync(now)`.
    pub fn sync(&mut self) {}

    /// `backfill(now, skipProject)`.
    pub fn backfill(&mut self, skip_project: Option<&str>) {
        let _ = skip_project;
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
        let _ = h;
        false
    }

    /// `assetsChanged()` (dev only): broadcast `assets` when the hashes moved.
    pub fn assets_changed(&mut self) {}

    /// `startSources()`: backfill (not demo) → demo → tailer (resume from the restored handoff).
    pub fn start_sources(&mut self) -> Result<Option<String>, String> {
        Ok(None)
    }

    /// `close()`.
    pub fn close(&mut self) {
        if let Some(t) = self.tailer.as_mut() {
            t.stop();
        }
        self.demo = None;
        self.clients.close_all();
    }
}
