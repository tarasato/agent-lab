//! GitHub Copilot CLI: `~/.copilot/session-state/<id>/events.jsonl`, one session event per line.
//! Event names and fields follow the SDK types the CLI installs (`session-events.d.ts`, 1.0.103).
//! Events marked `ephemeral` there never reach the file, so the context size is not known while a
//! session runs, and "idle" is read from a reply that asks for no tool.

use super::jsonl::{ts_of, Format, Log};
use super::{ev, session_id, tool_end, tool_of, tool_start, Tool};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub struct Copilot;

fn call_of(d: &Value) -> Tool {
    match (d["mcpServerName"].as_str(), d["mcpToolName"].as_str()) {
        (Some(s), Some(t)) => tool_of(&format!("mcp__{s}__{t}"), &Value::Null),
        _ => tool_of(d["toolName"].as_str().unwrap_or("tool"), &d["arguments"]),
    }
}

impl Format for Copilot {
    const KIND: &'static str = "copilot";

    fn files(&self, root: &Path) -> Vec<PathBuf> {
        let Ok(rd) = std::fs::read_dir(root.join("session-state")) else { return Vec::new() };
        rd.flatten().map(|e| e.path().join("events.jsonl")).filter(|p| p.is_file()).collect()
    }

    fn record(&self, log: &mut Log, rec: &Value, now: f64) -> Vec<Value> {
        let ts = ts_of(rec, now);
        let d = &rec["data"];
        let kind = rec["type"].as_str().unwrap_or("");
        let text = |v: &Value| v.as_str().unwrap_or("").to_string();
        let usage = |m: &str| ev(ts, "usage", json!({ "model": m, "branch": d["context"]["branch"] }));
        let sub = rec["agentId"].as_str().filter(|a| !a.is_empty()).map(str::to_string);
        let mut out = match kind {
            "session.start" => {
                let Some(id) = d["sessionId"].as_str().filter(|_| log.sid.is_empty()) else { return Vec::new() };
                log.sid = session_id("copilot", id, false);
                log.aid = "main".into();
                log.cwd = text(&d["context"]["cwd"]);
                log.model = text(&d["selectedModel"]);
                vec![ev(ts, "session", json!({})), usage(&log.model)]
            }
            "session.resume" => vec![ev(ts, "session", json!({}))],
            "session.context_changed" => {
                if let Some(c) = d["cwd"].as_str() {
                    log.cwd = c.into();
                }
                Vec::new()
            }
            "session.model_change" => {
                log.model = text(&d["newModel"]);
                vec![usage(&log.model)]
            }
            "user.message" if sub.is_none() => vec![ev(ts, "prompt", json!({ "source": "terminal" }))],
            "assistant.turn_start" => vec![ev(ts, "think", json!({}))],
            "assistant.message" => {
                if sub.is_none() {
                    log.last_word = d["toolRequests"].as_array().is_none_or(Vec::is_empty);
                }
                vec![ev(ts, "usage", json!({ "tokens": { "outDelta": d["outputTokens"] } }))]
            }
            "assistant.turn_end" if sub.is_none() && log.last_word => vec![ev(ts, "stop", json!({}))],
            "abort" if sub.is_none() => vec![ev(ts, "stop", json!({ "ok": false }))],
            "tool.execution_start" => {
                let id = text(&d["toolCallId"]);
                let t = call_of(d);
                let mut out = vec![tool_start(ts, &t, &id)];
                if d["toolName"] == "ask_user" {
                    out.push(ev(ts, "wait", json!({})));
                }
                log.calls.insert(id, t);
                out
            }
            "tool.execution_complete" => {
                let id = text(&d["toolCallId"]);
                let Some(t) = log.calls.shift_remove(&id) else { return Vec::new() };
                vec![tool_end(ts, &t, &id, d["success"].as_bool())]
            }
            "permission.requested" => vec![ev(ts, "wait", json!({}))],
            "permission.completed" => vec![ev(ts, "think", json!({}))],
            "session.compaction_start" => vec![ev(ts, "compact", json!({}))],
            "subagent.started" => {
                let name = text(&d["agentDisplayName"]);
                vec![ev(ts, "agent_start", json!({ "label": name, "agentType": d["agentName"] }))]
            }
            "subagent.completed" | "subagent.failed" => {
                vec![ev(ts, "agent_stop", json!({ "ok": kind == "subagent.completed" }))]
            }
            "session.shutdown" => vec![ev(ts, "session_end", json!({}))],
            _ => Vec::new(),
        };
        if let Some(a) = sub {
            for e in &mut out {
                e["aid"] = json!(a);
            }
        } else if kind.starts_with("subagent.") {
            return Vec::new(); // nobody to attach it to
        }
        out
    }
}
