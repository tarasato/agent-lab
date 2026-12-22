//! Hermes: `state.db` (SQLite, WAL) under `%LOCALAPPDATA%\hermes` or `~/.hermes`. New rows of
//! `messages` are the activity, `sessions` has the model, folder and parent (sub-agents).
//! Only roles, tool names, finish reasons and counters are selected: message text, tool arguments
//! and results are never read. Not in the database: context size, whether a tool call failed,
//! waiting for an approval (Herdr knows it).

use super::{address, condense, ev, session_id, tool_end, tool_of, tool_start, Source, LINGER_MS, STUCK_MS, WINDOW_MS};
use crate::xsession::country_key;
use indexmap::IndexMap;
use rusqlite::config::DbConfig;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

/// Rows looked back over when the lab starts, and rows read per poll.
const BACKLOG_ROWS: i64 = 3_000;
const ROWS: i64 = 2_000;
/// After an error (another schema, a locked file): try again this much later.
const RETRY_MS: f64 = 60_000.0;
const PARENTS_MAX: usize = 8;

#[derive(Clone, Default)]
struct Ses {
    sid: String,
    aid: String,
    cwd: String,
    model: String,
    out: i64,
    last_at: f64,
    ended_at: Option<f64>,
    busy: bool,
}

pub struct Hermes {
    root: PathBuf,
    /// id of the newest message seen (None before the first read)
    last: Option<i64>,
    /// Hermes session id → what the lab shows for it
    ses: IndexMap<String, Ses>,
    retry_at: f64,
}

struct SesRow {
    source: String,
    model: String,
    parent: Option<String>,
    cwd: String,
    branch: String,
    out: i64,
    ended: bool,
}

struct Msg {
    id: i64,
    ses: String,
    role: String,
    tool: String,
    finish: String,
    ts: f64,
    calls: String,
}

fn row(c: &Connection, id: &str) -> rusqlite::Result<Option<SesRow>> {
    c.prepare_cached(
        "SELECT source, coalesce(model,''), parent_session_id, coalesce(cwd,''), coalesce(git_branch,''),
                coalesce(output_tokens,0), ended_at IS NOT NULL FROM sessions WHERE id = ?1",
    )?
    .query_row([id], |r| {
        Ok(SesRow {
            source: r.get(0)?,
            model: r.get(1)?,
            parent: r.get(2)?,
            cwd: r.get(3)?,
            branch: r.get(4)?,
            out: r.get(5)?,
            ended: r.get(6)?,
        })
    })
    .optional()
}

impl Hermes {
    pub fn new(root: PathBuf) -> Self {
        Self { root, last: None, ses: IndexMap::new(), retry_at: f64::NEG_INFINITY }
    }

    /// A read-only connection that never checkpoints or cleans up. None when Hermes does not have
    /// the database open (no `-shm`): nothing to show then, and nothing is created on disk.
    fn open(&self) -> rusqlite::Result<Option<Connection>> {
        let db = self.root.join("state.db");
        if !db.is_file() || !self.root.join("state.db-shm").is_file() {
            return Ok(None);
        }
        let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        c.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        c.busy_timeout(Duration::from_millis(200))?;
        Ok(Some(c))
    }

    /// Meet a session: its lab address and the event that puts it on the map.
    fn meet(&mut self, c: &Connection, id: &str, ts: f64, now: f64) -> rusqlite::Result<Vec<Value>> {
        if self.ses.contains_key(id) {
            return Ok(Vec::new());
        }
        let Some(r) = row(c, id)? else { return Ok(Vec::new()) };
        // a sub-agent lives in the country of the session at the top
        let (mut root, mut src, mut up) = (id.to_string(), r.source.clone(), r.parent.clone());
        for _ in 0..PARENTS_MAX {
            let Some(p) = up.take() else { break };
            let Some(pr) = row(c, &p)? else { break };
            (root, src, up) = (p, pr.source, pr.parent);
        }
        let main = root == id;
        let sid = session_id("hermes", &root, !matches!(src.as_str(), "cli" | "local"));
        let aid = if main { "main".to_string() } else { country_key(id) };
        let s = Ses { sid, aid, cwd: r.cwd, model: r.model, out: r.out, last_at: now, ..Default::default() };
        let mut evs = if main {
            let place = if s.cwd.is_empty() { r.source.as_str() } else { "" };
            vec![
                ev(ts, "session", if place.is_empty() { json!({}) } else { json!({ "cwd": place }) }),
                ev(ts, "usage", json!({ "model": s.model, "branch": r.branch, "tokens": { "out": s.out } })),
            ]
        } else {
            vec![ev(ts, "agent_start", json!({ "label": "sub-agent", "agentType": s.model }))]
        };
        address(&mut evs, &s.sid, &s.aid, "hermes", &s.cwd);
        self.ses.insert(id.to_string(), s);
        Ok(evs)
    }

    fn read(&mut self, c: &Connection, now: f64) -> rusqlite::Result<Vec<Value>> {
        let first = self.last.is_none();
        let from = match self.last {
            Some(n) => n,
            None => c.query_row("SELECT coalesce(max(id),0) FROM messages", [], |r| r.get::<_, i64>(0))? - BACKLOG_ROWS,
        };
        let since = if first { (now - WINDOW_MS) / 1000.0 } else { 0.0 };
        let msgs: Vec<Msg> = c
            .prepare_cached(
                "SELECT id, session_id, role, coalesce(tool_name,''), coalesce(finish_reason,''), timestamp,
                        CASE WHEN json_valid(tool_calls) THEN
                          (SELECT group_concat(json_extract(value,'$.function.name'), char(10)) FROM json_each(tool_calls))
                        END
                 FROM messages WHERE id > ?1 AND timestamp > ?2 ORDER BY id LIMIT ?3",
            )?
            .query_map(params![from, since, if first { BACKLOG_ROWS } else { ROWS }], |r| {
                Ok(Msg {
                    id: r.get(0)?,
                    ses: r.get(1)?,
                    role: r.get(2)?,
                    tool: r.get(3)?,
                    finish: r.get(4)?,
                    ts: r.get::<_, f64>(5)? * 1000.0,
                    calls: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                })
            })?
            .collect::<Result<_, _>>()?;
        let mut out = Vec::new();
        for m in &msgs {
            out.extend(self.meet(c, &m.ses, m.ts.min(now), now)?);
            out.extend(self.message(m, now));
        }
        // max(id) of what was read; an empty first read starts from the newest row
        self.last = Some(msgs.last().map_or(if first { from + BACKLOG_ROWS } else { from }, |m| m.id));
        for (id, s) in self.ses.iter_mut().filter(|(_, s)| s.ended_at.is_none()) {
            let Some(r) = row(c, id)? else { continue };
            let mut evs = Vec::new();
            if r.out != s.out || r.model != s.model {
                (s.out, s.model) = (r.out, r.model);
                evs.push(ev(now, "usage", json!({ "model": s.model, "tokens": { "out": s.out } })));
            }
            if r.ended {
                (s.ended_at, s.busy) = (Some(now), false);
                evs.push(ev(now, if s.aid == "main" { "session_end" } else { "agent_stop" }, json!({})));
            }
            address(&mut evs, &s.sid, &s.aid, "hermes", "");
            out.extend(evs);
        }
        if !first {
            return Ok(out);
        }
        // the backlog: where every session stands now
        let mut by: IndexMap<String, Vec<Value>> = IndexMap::new();
        for e in out {
            by.entry(e["sid"].as_str().unwrap_or("").to_string()).or_default().push(e);
        }
        Ok(by.into_values().flat_map(condense).collect())
    }

    fn message(&mut self, m: &Msg, now: f64) -> Vec<Value> {
        let Some(s) = self.ses.get_mut(&m.ses) else { return Vec::new() };
        let ts = m.ts.min(now);
        let main = s.aid == "main";
        s.last_at = now;
        let mut evs = match m.role.as_str() {
            "user" if main => vec![ev(ts, "prompt", json!({ "source": "terminal" }))],
            "user" => vec![ev(ts, "think", json!({}))],
            "assistant" if !m.calls.is_empty() => {
                m.calls.lines().map(|t| tool_start(ts, &tool_of(t, &Value::Null), "")).collect()
            }
            "assistant" if m.finish == "stop" => vec![ev(ts, if main { "stop" } else { "agent_stop" }, json!({}))],
            "assistant" => vec![ev(ts, "think", json!({}))],
            "tool" => vec![tool_end(ts, &tool_of(&m.tool, &Value::Null), "", None), ev(ts, "think", json!({}))],
            _ => return Vec::new(),
        };
        s.busy = !(m.role == "assistant" && m.finish == "stop" && m.calls.is_empty());
        if s.busy {
            s.ended_at = None;
        }
        address(&mut evs, &s.sid, &s.aid, "hermes", &s.cwd);
        evs
    }

    /// Sessions that ended or went quiet leave the map.
    fn tidy(&mut self, now: f64) -> Vec<Value> {
        let mut out = Vec::new();
        self.ses.retain(|_, s| {
            let quiet = now - s.last_at;
            let keep = !(s.ended_at.is_some_and(|e| now - e > LINGER_MS) || quiet > WINDOW_MS);
            let mut evs = Vec::new();
            if !keep && s.aid == "main" {
                evs.push(ev(now, "session_gone", json!({})));
            } else if keep && s.busy && quiet > STUCK_MS {
                s.busy = false;
                evs.push(ev(now, if s.aid == "main" { "stop" } else { "agent_stop" }, json!({ "silent": true })));
            }
            address(&mut evs, &s.sid, &s.aid, "hermes", "");
            out.extend(evs);
            keep
        });
        out
    }
}

impl Source for Hermes {
    fn poll(&mut self, now: f64) -> Vec<Value> {
        let mut out = self.tidy(now);
        if now < self.retry_at {
            return out;
        }
        match self.open().and_then(|c| c.map_or(Ok(Vec::new()), |c| self.read(&c, now))) {
            Ok(evs) => out.extend(evs),
            Err(_) => self.retry_at = now + RETRY_MS,
        }
        out
    }
}
