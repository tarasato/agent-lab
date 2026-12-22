//! Herdr (terminal multiplexer): `herdr agent list` names the agent in every pane and whether it is
//! working, idle, blocked or done. Nothing is ever sent to a pane. Pane titles are only compared
//! with names the lab already shows: they can hold prompt text and are never published.

use super::{base_name, ev, home_dir};
use crate::state::{Session, State};
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The command answers in about 50 ms; give up after this.
const TIMEOUT: Duration = Duration::from_secs(3);
/// No Herdr, or no server running: ask again this much later.
const BACKOFF: Duration = Duration::from_secs(15);
/// Failures in a row before the panes count as closed (one slow answer must not empty the map).
const FAILS_GONE: u32 = 3;
/// A working agent is confirmed this often (the page calls 75 s of silence a break).
const BEAT_MS: f64 = 30_000.0;
/// Session ids of agents only Herdr knows.
const SID: &str = "herdr-";

/// One agent in a pane.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Pane {
    pub id: String,
    pub kind: String,
    /// `working` | `idle` | `blocked` | `done` | `unknown`
    pub status: String,
    /// the name its owner gave it
    pub name: String,
    /// folder names (never paths)
    pub folders: Vec<String>,
    pub title: String,
    /// the agent's own session id, when Herdr's integration reports it
    pub session: String,
}

/// `herdr agent list` output → panes. None when it is not that.
pub fn parse(text: &str) -> Option<Vec<Pane>> {
    let v: Value = serde_json::from_str(text).ok()?;
    let home = home_dir().map(|h| h.to_string_lossy().trim_end_matches(['/', '\\']).to_lowercase());
    let list = v["result"]["agents"].as_array()?;
    let pane = |a: &Value| {
        let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
        let kind: String = s("agent").to_lowercase().replace(' ', "-");
        let folders = ["foreground_cwd", "cwd"]
            .iter()
            .map(|k| s(k))
            .filter(|p| Some(p.trim_end_matches(['/', '\\']).to_lowercase()) != home) // says nothing
            .map(|p| base_name(&p).to_string())
            .filter(|p| !p.is_empty())
            .collect();
        Some(Pane {
            id: Some(s("pane_id")).filter(|x| !x.is_empty())?,
            kind: Some(kind).filter(|k| crate::mapping::agent_kind(k))?,
            status: s("agent_status"),
            name: s("name"),
            folders,
            title: s("terminal_title_stripped"),
            session: a["agent_session"]["value"].as_str().unwrap_or("").into(),
        })
    };
    Some(list.iter().filter_map(pane).collect())
}

/// Runs `herdr agent list`, with a pause after failures.
#[derive(Default)]
pub struct Client {
    exe: Option<PathBuf>,
    wait_until: Option<Instant>,
    fails: u32,
}

fn find_exe() -> Option<PathBuf> {
    let file = if cfg!(windows) { "herdr.exe" } else { "herdr" };
    let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let known = if cfg!(windows) {
        var("LOCALAPPDATA").map(|d| d.join("Programs").join("Herdr").join("bin"))
    } else {
        home_dir().map(|h| h.join(".local").join("bin"))
    };
    let path = var("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
    known.into_iter().chain(path).map(|d| d.join(file)).find(|f| f.is_file())
}

fn run(exe: &PathBuf) -> Option<String> {
    let mut c = Command::new(exe);
    c.args(["agent", "list"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = c.spawn().ok()?;
    let mut pipe = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        pipe.read_to_string(&mut s).map(|_| s).ok()
    });
    let t0 = Instant::now();
    let ok = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.success(),
            Ok(None) if t0.elapsed() < TIMEOUT => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let text = reader.join().ok().flatten()?;
    ok.then_some(text)
}

impl Client {
    /// The panes now; an empty list once Herdr is gone; None = nothing new to say.
    pub fn poll(&mut self) -> Option<Vec<Pane>> {
        if self.wait_until.is_some_and(|t| Instant::now() < t) {
            return None;
        }
        self.wait_until = None;
        self.exe = self.exe.take().filter(|e| e.is_file()).or_else(find_exe);
        if let Some(list) = self.exe.as_ref().and_then(run).as_deref().and_then(parse) {
            self.fails = 0;
            return Some(list);
        }
        self.fails = self.fails.saturating_add(1);
        if self.fails < FAILS_GONE {
            return None;
        }
        self.wait_until = Some(Instant::now() + BACKOFF);
        (self.fails == FAILS_GONE).then(Vec::new)
    }
}

/// How a pane is shown.
#[derive(Clone, Debug)]
struct Shown {
    kind: String,
    sid: String,
    status: String,
    beat: f64,
}

/// Ties panes to the sessions the lab already shows; the others get a character of their own.
#[derive(Default)]
pub struct Merge {
    panes: IndexMap<String, Shown>,
    /// own characters whose pane closed: sid → when they leave the map
    leaving: IndexMap<String, f64>,
}

fn kind_of(s: &Session) -> &str {
    s.agent.as_deref().unwrap_or("claude")
}

/// A session read from an agent's own log that may be running in a terminal.
fn pairable(s: &Session, kind: &str) -> bool {
    kind_of(s) == kind && !s.ended && !s.id.starts_with(SID) && !s.id.starts_with(&format!("{kind}-bg-"))
}

fn own_sid(p: &Pane) -> String {
    let id: String = p.id.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    format!("{SID}{}-{id}", p.kind)
}

/// The lab's name for a session (country name, else its folder).
fn title_of(s: &Session) -> &str {
    s.country.as_ref().map(|c| c.name.as_str()).filter(|n| !n.is_empty()).unwrap_or(&s.label)
}

impl Merge {
    /// The raw events that bring the lab in line with what Herdr sees.
    pub fn update(&mut self, state: &State, list: &[Pane], now: f64) -> Vec<Value> {
        let mut out = Vec::new();
        let mut push = |sid: &str, kind: &str, what: &str, x: Value| {
            let mut e = ev(now, what, x);
            e["sid"] = sid.into();
            e["aid"] = "main".into();
            if kind != "claude" || sid.starts_with(SID) {
                e["agent"] = kind.into();
            }
            out.push(e);
        };
        let own = |sid: &str| sid.starts_with(SID);

        // panes that closed or hold another agent now
        let before = std::mem::take(&mut self.panes);
        for (id, sh) in before {
            if list.iter().any(|p| p.id == id && p.kind == sh.kind) {
                // a tie to a session that ended or left the map is void
                if own(&sh.sid) || state.sessions.get(&sh.sid).is_some_and(|s| pairable(s, &sh.kind)) {
                    self.panes.insert(id, sh);
                }
                continue;
            }
            if own(&sh.sid) {
                push(&sh.sid, &sh.kind, "session_end", json!({}));
                self.leaving.insert(sh.sid, now + super::LINGER_MS);
            } else if sh.kind != "claude" && state.sessions.get(&sh.sid).is_some_and(|s| !s.ended) {
                push(&sh.sid, &sh.kind, "session_end", json!({}));
            }
        }
        self.leaving.retain(|sid, at| {
            let stay = now < *at;
            if !stay {
                push(sid, "agent", "session_gone", json!({}));
            }
            stay
        });

        // tie the rest: the exact session first, then the same folder or title, then any one left
        type Fits = fn(&Pane, &Session) -> bool;
        let passes: [Fits; 3] = [
            |p, s| {
                !p.session.is_empty() && (s.id == p.session || s.id == super::session_id(&p.kind, &p.session, false))
            },
            |p, s| {
                let t = title_of(s);
                p.folders.contains(&s.label) || (t.chars().count() >= 3 && p.title.starts_with(t))
            },
            |_, _| true,
        ];
        for fits in passes {
            for p in list {
                if self.panes.get(&p.id).is_some_and(|sh| !own(&sh.sid)) {
                    continue;
                }
                let taken = |sid: &str| self.panes.values().any(|sh| sh.sid == sid);
                let best = state
                    .sessions
                    .values()
                    .filter(|s| pairable(s, &p.kind) && !taken(&s.id) && fits(p, s))
                    .max_by(|a, b| a.last_at.0.total_cmp(&b.last_at.0));
                let Some(s) = best else { continue };
                let sh = Shown { kind: p.kind.clone(), sid: s.id.clone(), status: String::new(), beat: now };
                if let Some(old) = self.panes.insert(p.id.clone(), sh) {
                    push(&old.sid, &old.kind, "session_gone", json!({})); // it has a log after all
                }
            }
        }

        for p in list {
            let sh = self.panes.entry(p.id.clone()).or_insert_with(|| {
                let sid = own_sid(p);
                let folder = p.folders.first().map(String::as_str).unwrap_or("");
                let label = if p.name.is_empty() { folder } else { &p.name };
                let label = if label.is_empty() { &p.kind } else { label };
                push(&sid, &p.kind, "session", json!({ "cwd": label }));
                Shown { kind: p.kind.clone(), sid, status: "idle".into(), beat: now }
            });
            if own(&sh.sid) {
                self.leaving.shift_remove(&sh.sid);
            }
            let known = matches!(p.status.as_str(), "working" | "idle" | "done" | "blocked");
            let status = match p.status.as_str() {
                "done" => "idle",
                _ if !known => sh.status.as_str(),
                s => s,
            }
            .to_string();
            let what = match status.as_str() {
                "working" => "think",
                "blocked" => "wait",
                _ => "stop",
            };
            if own(&sh.sid) {
                if status != sh.status || (status == "working" && now - sh.beat >= BEAT_MS) {
                    push(&sh.sid, &sh.kind, what, json!({}));
                    sh.beat = now;
                }
            } else if sh.kind != "claude" && status != sh.status && (status == "blocked" || sh.status == "blocked") {
                // its own log says everything but this (Claude Code's hooks do)
                push(&sh.sid, &sh.kind, what, json!({}));
            }
            sh.status = status;
        }
        out
    }
}
