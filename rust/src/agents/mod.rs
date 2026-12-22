//! Every coding agent besides Claude Code. Two layers, both read-only:
//!   - native sources read an agent's own session log: Codex ([`codex`]) and Copilot ([`copilot`])
//!     as JSONL files ([`jsonl`]), Hermes ([`hermes`]) as a SQLite database;
//!   - [`herdr`] asks the Herdr multiplexer (when one runs) which agents sit in its panes. An agent
//!     that also has a native session is the same character; any other kind gets its own.
//!
//! Each source turns what it reads into the lab's raw events (the shape of the hook / transcript
//! ones) with `agent: "<kind>"`. Message text, tool output and full paths never leave this module:
//! only tool names, the head of a command, a file's base name and the working folder's name do.

pub mod codex;
pub mod copilot;
pub mod herdr;
pub mod hermes;
pub mod jsonl;

use crate::mapping::{station_for, summarize};
use crate::server::lab::{Cmd, LabHandle};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub const POLL_MS: u64 = 2_500;
/// Sessions active this recently are shown when the lab starts, and leave after being quiet this long.
pub const WINDOW_MS: f64 = 30.0 * 60.0 * 1000.0;
/// A finished session stays on the map this long (Claude Code's own are never removed).
pub const LINGER_MS: f64 = 2.0 * 60.0 * 1000.0;
/// "Working" with nothing logged for this long = the agent died without saying so.
pub const STUCK_MS: f64 = 20.0 * 60.0 * 1000.0;

/// One place agent sessions are read from.
pub trait Source: Send {
    /// New raw events since the last call. Missing folders give nothing.
    fn poll(&mut self, now: f64) -> Vec<Value>;
}

/// Where the agents keep their files (tests point these at a temp folder).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Roots {
    pub codex: Option<PathBuf>,
    pub copilot: Option<PathBuf>,
    pub hermes: Vec<PathBuf>,
    /// ask Herdr
    pub herdr: bool,
}

impl Roots {
    pub fn from_env() -> Self {
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        let home = home_dir();
        let under = |d: &str| home.as_ref().map(|h| h.join(d));
        let mut hermes: Vec<PathBuf> = match var("HERMES_HOME") {
            Some(h) => vec![h],
            None => var("LOCALAPPDATA").map(|d| d.join("hermes")).into_iter().chain(under(".hermes")).collect(),
        };
        hermes.dedup();
        Self {
            codex: var("CODEX_HOME").or_else(|| under(".codex")),
            copilot: var("COPILOT_HOME").or_else(|| under(".copilot")),
            hermes,
            herdr: true,
        }
    }

    /// The native sources: one line per agent.
    pub fn sources(&self) -> Vec<Box<dyn Source>> {
        let mut out: Vec<Box<dyn Source>> = Vec::new();
        if let Some(r) = &self.codex {
            out.push(Box::new(jsonl::Watcher::new(codex::Codex, r.clone())));
        }
        if let Some(r) = &self.copilot {
            out.push(Box::new(jsonl::Watcher::new(copilot::Copilot, r.clone())));
        }
        for r in &self.hermes {
            out.push(Box::new(hermes::Hermes::new(r.clone())));
        }
        out
    }
}

pub fn home_dir() -> Option<PathBuf> {
    let k = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Poll everything on a thread of its own (file and process I/O never blocks the lab) until the lab closes.
pub fn spawn(roots: Roots, lab: LabHandle, clock: crate::clock::SharedClock) {
    let run = move || {
        let mut sources = roots.sources();
        let mut herdr = roots.herdr.then(herdr::Client::default);
        while !lab.is_closed() {
            let t0 = Instant::now();
            for s in &mut sources {
                let evs = s.poll(clock.now_ms());
                if !evs.is_empty() {
                    lab.publish(evs);
                }
            }
            if let Some(list) = herdr.as_mut().and_then(herdr::Client::poll) {
                lab.send(Cmd::With(Box::new(move |l| l.herdr_seen(&list))));
            }
            while t0.elapsed() < Duration::from_millis(POLL_MS) && !lab.is_closed() {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    };
    let _ = std::thread::Builder::new().name("agents".into()).spawn(run);
}

/// The lab's id for an agent's session: its own ids are hashed, because a long one would be taken
/// for a secret and masked. `background` = it does not run in a terminal (never tied to a Herdr pane).
pub fn session_id(kind: &str, id: &str, background: bool) -> String {
    format!("{kind}-{}{}", if background { "bg-" } else { "" }, crate::xsession::country_key(id))
}

/// Last folder name of a Windows or Unix path.
pub fn base_name(p: &str) -> &str {
    p.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("")
}

/// What a tool call looks like in the lab.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tool {
    pub name: String,
    pub station: String,
    pub summary: String,
}

/// An agent's own tool name + arguments → the lab's tool (Claude Code's names, so stations, the
/// guide and the chips stay the same for everyone) with a short, safe summary. Unknown tools keep
/// their name.
pub fn tool_of(name: &str, args: &Value) -> Tool {
    let arg = |ks: &[&str]| ks.iter().find_map(|k| args.get(*k)).and_then(Value::as_str).unwrap_or("").to_string();
    let file = || json!({ "file_path": arg(&["path", "file_path", "filePath", "file"]) });
    let (tool, input) = match name {
        "Bash" | "bash" | "powershell" | "shell" | "shell_command" | "exec_command" | "local_shell" | "terminal" => {
            let cmd = args.get("cmd").or_else(|| args.get("command"));
            let cmd = match cmd {
                Some(Value::Array(a)) => a.last().and_then(Value::as_str).unwrap_or("").to_string(),
                Some(Value::String(s)) => s.clone(),
                _ => String::new(),
            };
            ("Bash", json!({ "command": cmd }))
        }
        "read_bash" | "read_powershell" | "write_bash" | "write_powershell" | "stop_bash" | "stop_powershell"
        | "write_stdin" | "wait" | "process_manage" => ("BashOutput", Value::Null),
        "view" | "read_file" | "view_image" | "vision_analyze" => ("Read", file()),
        "edit" | "apply_patch" | "patch" | "str_replace_editor" | "str_replace" => ("Edit", file()),
        "create" | "write_file" => ("Write", file()),
        "grep" | "rg" | "search_files" => ("Grep", Value::Null),
        "glob" => ("Glob", Value::Null),
        "web_search" | "web__run" => ("WebSearch", Value::Null),
        "web_fetch" | "web_extract" => ("WebFetch", json!({ "url": arg(&["url"]) })),
        "task" | "delegate_task" | "spawn_agent" => ("Agent", Value::Null),
        "update_plan" | "update_todo" => ("TodoWrite", Value::Null),
        _ => (name, Value::Null),
    };
    let summary = match tool {
        "Grep" | "Glob" | "WebSearch" => "search".to_string(),
        _ => summarize(tool, &input),
    };
    Tool { name: tool.into(), station: station_for(tool, &input), summary }
}

/// Raw event builder: `ev(ts, "think", json!({…extra fields}))`.
pub fn ev(ts: f64, kind: &str, extra: Value) -> Value {
    let mut o = json!({ "ts": ts, "type": kind });
    if let (Some(o), Value::Object(x)) = (o.as_object_mut(), extra) {
        o.extend(x);
    }
    o
}

pub fn tool_start(ts: f64, t: &Tool, id: &str) -> Value {
    ev(ts, "tool_start", json!({ "tool": t.name, "station": t.station, "summary": t.summary, "toolUseId": id }))
}

pub fn tool_end(ts: f64, t: &Tool, id: &str, ok: Option<bool>) -> Value {
    let mut e =
        ev(ts, "tool_end", json!({ "tool": t.name, "station": t.station, "summary": t.summary, "toolUseId": id }));
    if let Some(ok) = ok {
        e["ok"] = ok.into();
    }
    e
}

/// Address a session's events: session, agent, kind, and the working folder (its name, and the
/// path for the server's repo lookup only: `_paths` never reaches a browser).
pub fn address(evs: &mut [Value], sid: &str, aid: &str, kind: &str, cwd: &str) {
    for e in evs {
        let Some(o) = e.as_object_mut() else { continue };
        o.insert("sid".into(), sid.into());
        o.entry("aid").or_insert(aid.into());
        o.insert("agent".into(), kind.into());
        if cwd.is_empty() {
            continue;
        }
        if matches!(o["type"].as_str(), Some("session" | "agent_start" | "tool_start" | "prompt")) {
            o.insert("cwd".into(), base_name(cwd).into());
            o.insert("_paths".into(), json!([cwd]));
        }
    }
}

fn type_of(e: &Value) -> &str {
    e.get("type").and_then(Value::as_str).unwrap_or("")
}

/// The backlog of a session the lab has not shown yet, cut down to where it stands now (replaying
/// it would flood the log). Nothing when it has already ended; finished sub-agents are left out.
pub fn condense(evs: Vec<Value>) -> Vec<Value> {
    #[derive(Default)]
    struct Seen {
        start: Option<Value>,
        usage: Option<Value>,
        line: Option<Value>,
        now: Option<Value>,
    }
    let mut by: indexmap::IndexMap<String, Seen> = indexmap::IndexMap::new();
    for e in evs {
        let aid = e.get("aid").and_then(Value::as_str).unwrap_or("main").to_string();
        let s = by.entry(aid).or_default();
        match type_of(&e) {
            "session" | "agent_start" => {
                s.now = None;
                s.start.get_or_insert(e);
            }
            "usage" => s.usage = Some(merge_usage(s.usage.take(), e)),
            "statusline" => s.line = Some(e),
            "prompt" | "tool_end" => s.now = Some(retype(e, "think")),
            _ => s.now = Some(e),
        }
    }
    if by.get("main").and_then(|s| s.now.as_ref()).is_some_and(|e| type_of(e) == "session_end") {
        return Vec::new();
    }
    let mut out = Vec::new();
    for mut s in by.into_values() {
        if s.now.as_ref().is_some_and(|e| type_of(e) == "agent_stop") {
            continue;
        }
        if let Some(e) = s.now.as_mut().filter(|e| type_of(e) == "stop") {
            e["silent"] = true.into();
        }
        out.extend([s.start, s.usage, s.line, s.now].into_iter().flatten());
    }
    out
}

/// Keep the addressing of an event, drop what it was about.
fn retype(mut e: Value, kind: &str) -> Value {
    if let Some(o) = e.as_object_mut() {
        o.retain(|k, _| matches!(k.as_str(), "ts" | "sid" | "aid" | "agent"));
        o.insert("type".into(), kind.into());
    }
    e
}

/// Two `usage` events as one: the newer fields win, `outDelta`s add up.
fn merge_usage(old: Option<Value>, new: Value) -> Value {
    let Some(old) = old else { return new };
    let delta = |v: &Value| v["tokens"]["outDelta"].as_f64();
    let sum = delta(&old).unwrap_or(0.0) + delta(&new).unwrap_or(0.0);
    let had = delta(&old).is_some() || delta(&new).is_some();
    let mut out = old;
    if let (Some(o), Value::Object(n)) = (out.as_object_mut(), new) {
        for (k, v) in n {
            match (k.as_str(), o.get_mut(&k)) {
                ("tokens", Some(Value::Object(t))) => {
                    if let Value::Object(nt) = v {
                        t.extend(nt);
                    }
                }
                _ => {
                    o.insert(k, v);
                }
            }
        }
        if had {
            o["tokens"]["outDelta"] = json!(sum);
        }
    }
    out
}
