//! server.mjs's file-driven event producers (owner: files): backfill, sync, sweep, labAgents.
//! Pure over (state, transcripts, caches, now): they return raw events; the server publishes them.

use crate::js::{num, truthy};
use crate::meta::safe_readdir;
use crate::state::State;
use crate::transcript::read_latest_usage;
use crate::workflow::{
    agent_finished, last_write, num_value, recent_sessions, run_phases, session_agents, start_event, AgentRec,
    JournalCache,
};
use indexmap::{IndexMap, IndexSet};
use serde_json::{Map, Value};
use std::path::{Component, Path, PathBuf};

pub const MAX_SESSIONS: usize = 12;
/// Sessions whose main transcript changed this recently are backfilled.
pub const BACKFILL_WINDOW_MS: f64 = 30.0 * 60.0 * 1000.0;
pub const AGENT_IDLE_MS: f64 = 20.0 * 60.0 * 1000.0;
/// `synced` is cleared past this size.
pub const SYNCED_MAX: usize = 200;

/// sid → transcript path (insertion ordered, as the JS Map).
pub type Transcripts = IndexMap<String, PathBuf>;

/// `Math.min(a, b)` (NaN wins, unlike f64::min).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `path.resolve(p)`: absolute (against the cwd) and lexically normalised (`.` / `..` folded).
pub fn js_resolve(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().unwrap_or_default().join(p) };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `path.dirname(p)`.
fn dirname(p: &Path) -> PathBuf {
    p.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."))
}

fn agent_stop(now: f64, sid: &str, aid: &str) -> Value {
    serde_json::json!({ "ts": num_value(now), "sid": sid, "aid": aid, "type": "agent_stop" })
}

/// The stop of an agent that finished on disk, with its result when it failed.
fn finished(ts: f64, sid: &str, rec: &AgentRec) -> Value {
    let mut e = agent_stop(ts, sid, &rec.aid);
    if rec.failed {
        e["ok"] = false.into();
    }
    e
}

/// `sync(now)`: start on-disk sub-agents the lab does not know, stop the finished ones.
/// An unknown agent that has already finished comes in too while its run goes on: the board of a run
/// shows every agent of every step.
/// Returns events sorted by ts (stable). `synced` = sessions whose plain agents were backfilled once.
pub fn sync(
    state: &State,
    transcripts: &Transcripts,
    synced: &mut IndexSet<String>,
    journals: &mut JournalCache,
    idle_ms: f64,
    now: f64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for ses in state.sessions.values() {
        let Some(tp) = transcripts.get(&ses.id) else { continue };
        let first = !synced.contains(&ses.id);
        synced.insert(ses.id.clone());
        let mut announced = IndexSet::new();
        for rec in session_agents(&dirname(tp), &ses.id, journals, idle_ms, now, first) {
            match ses.agents.get(&rec.aid) {
                None => {
                    let back = rec.done
                        && rec.run_state == "running"
                        && !ses.retired.iter().any(|r| r["id"] == rec.aid.as_str());
                    let born = js_min(now, rec.birth);
                    if back || (!rec.done && !rec.stale) {
                        out.push(start_event(&ses.id, &rec, born));
                    }
                    if back {
                        out.push(finished(born.max(js_min(now, rec.mtime)), &ses.id, &rec));
                    }
                }
                Some(a) => {
                    if rec.done
                        && (a.status != "done"
                            || (rec.failed && a.extra.get("outcome").and_then(Value::as_str) != Some("failed")))
                    {
                        out.push(finished(a.ended_at.map_or(now, |t| t.0), &ses.id, &rec));
                    }
                    if !a.batch.is_empty() && !rec.run.is_empty() && announced.insert(&a.batch) {
                        let last = |k: &str| {
                            let mut rows = ses.workflow.iter().rev().filter(|v| v["batch"] == a.batch);
                            rows.find_map(|v| v[k].as_str().filter(|x| !x.is_empty()))
                        };
                        let dir = dirname(tp).join(&ses.id);
                        let run = serde_json::json!({"ts": num_value(now), "sid": ses.id, "aid": "main", "type": "workflow", "batch": a.batch});
                        let mut e = run.clone();
                        if last("label").is_none() {
                            let name = journals.run_name(&dir, &rec.run);
                            if !name.is_empty() {
                                e["label"] = name.into();
                            }
                        }
                        // the steps still to come, so that the map can show them waiting: one event each
                        let open = rec.run_state == "running" && last("phase").is_none();
                        let mut phases = if open { run_phases(&dir, &rec.run) } else { Vec::new() }.into_iter();
                        if let Some(p) = phases.next() {
                            e["phase"] = p.into();
                        }
                        if last("runState") != Some(rec.run_state) {
                            e["runState"] = rec.run_state.into();
                        }
                        if e != run {
                            out.push(e);
                        }
                        for p in phases {
                            let mut e = run.clone();
                            e["phase"] = p.into();
                            out.push(e);
                        }
                    }
                }
            }
        }
    }
    if synced.len() > SYNCED_MAX {
        synced.clear();
    }
    let ts = |v: &Value| v.get("ts").and_then(Value::as_f64).unwrap_or(f64::NAN);
    out.sort_by(|x, y| ts(x).partial_cmp(&ts(y)).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// `sweep(now)`: agent_stop for agents finished on disk, or idle for `idle_ms`: no event and nothing
/// new in the transcript (one still at work may have sent no event since a restart).
pub fn sweep(
    state: &State,
    transcripts: &Transcripts,
    journals: &mut JournalCache,
    idle_ms: f64,
    now: f64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for ses in state.sessions.values() {
        for a in ses.agents.values() {
            if a.id == "main" || a.status == "done" {
                continue;
            }
            let dir = transcripts.get(&ses.id).map(|tp| dirname(tp)).unwrap_or_default();
            let finished = agent_finished(&dir, &ses.id, &a.id, journals);
            let quiet = |since: f64| now - since > idle_ms;
            if finished || (quiet(a.last_at.0) && quiet(last_write(&dir, &ses.id, &a.id))) {
                let mut end = agent_stop(now, &ses.id, &a.id);
                if !finished {
                    end["silent"] = true.into();
                }
                out.push(end);
            }
        }
    }
    out
}

/// `backfill(now, skipProject)` first half: usage events for recent sessions (fills `transcripts`).
/// The server publishes the result, then calls [`sync`] with the same `now`.
/// Project folders are visited in Node's readdir order (sorted, see [`safe_readdir`]).
pub fn backfill(
    projects_root: &Path,
    skip_project: Option<&str>,
    state: &State,
    transcripts: &mut Transcripts,
    now: f64,
) -> Vec<Value> {
    let mut found = Vec::new();
    for root in crate::transcript::projects_roots(projects_root) {
        let open = crate::transcript::open_sessions(&root); // a session that was closed is not brought back
        for d in safe_readdir(&root) {
            if Some(d.as_str()) == skip_project && root == projects_root {
                continue;
            }
            let recent = recent_sessions(&root.join(&d), BACKFILL_WINDOW_MS, now);
            found.extend(recent.into_iter().filter(|r| open.as_ref().is_none_or(|o| o.contains(&r.sid))));
        }
    }
    found.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal));
    let mut evs = Vec::new();
    for r in found.iter().take(MAX_SESSIONS) {
        if !transcripts.contains_key(&r.sid) {
            transcripts.insert(r.sid.clone(), js_resolve(&r.file));
        }
        if state.sessions.contains_key(&r.sid) {
            continue;
        }
        let u = read_latest_usage(&r.file).unwrap_or_default();
        let mut ev = Map::new();
        ev.insert("ts".into(), num_value(js_min(now, r.mtime)));
        ev.insert("sid".into(), r.sid.clone().into());
        ev.insert("aid".into(), "main".into());
        ev.insert("type".into(), "usage".into());
        ev.insert("tokens".into(), serde_json::json!({ "ctx": num_value(u.ctx) }));
        if let Some(m) = u.model.filter(|s| !s.is_empty()) {
            ev.insert("model".into(), m.into());
        }
        if let Some(b) = u.branch.filter(|s| !s.is_empty()) {
            ev.insert("branch".into(), b.into());
        }
        let started = Some(crate::transcript::start_folder(&r.file)).filter(|s| !s.is_empty());
        if let Some(c) = started.or(u.cwd).filter(|s| !s.is_empty()) {
            ev.insert("cwd".into(), c.into());
        }
        if let Some(pm) = u.perm {
            ev.insert("perm".into(), pm.into());
        }
        evs.push(Value::Object(ev));
    }
    evs
}

/// `labAgents(state)`: agents in the shape the process linker wants.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LabAgent {
    pub sid: String,
    pub aid: String,
    pub tool: String,
    pub station: String,
    pub status: String,
    /// `a.toolAt || a.since`
    pub since: f64,
    pub summary: String,
}

pub fn lab_agents(state: &State) -> Vec<LabAgent> {
    let mut out = Vec::new();
    // Claude Code's processes only: another agent's session never owns one
    for s in state.sessions.values().filter(|s| s.agent.is_none()) {
        for a in s.agents.values() {
            let tool_at = a.extra.get("toolAt");
            let since = if truthy(tool_at) { tool_at.and_then(num).unwrap_or(f64::NAN) } else { a.since.0 };
            out.push(LabAgent {
                sid: s.id.clone(),
                aid: a.id.clone(),
                tool: a.tool.clone(),
                station: a.station.clone(),
                status: a.status.clone(),
                since,
                summary: a.summary.clone(),
            });
        }
    }
    out
}
