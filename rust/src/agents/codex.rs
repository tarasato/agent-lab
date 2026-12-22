//! Codex CLI / desktop: `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` (checked against
//! 0.166 - 0.173). Old rollouts are packed to `.jsonl.zst`; only the plain ones can be live.
//! A sub-thread has its own file whose `session_meta` names its parent.
//! Not in the log: waiting for an approval (Herdr knows it), the end of an interactive session.

use super::jsonl::{ts_of, Format, Log};
use super::{base_name, ev, session_id, tool_end, tool_of, tool_start, Tool};
use regex::Regex;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

pub struct Codex;

/// The tools a code-mode `exec` cell calls: `tools.exec_command({cmd: "…"})`.
static CALL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\btools\.([A-Za-z_]\w*)\s*\(").unwrap());
static CMD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b(?:cmd|command)"?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)"#).unwrap()
});
static PATCH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\*\*\* (?:Update|Add|Delete) File: ([^\n"'`]+)"#).unwrap());

fn sub_dirs(d: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(d) else { return Vec::new() };
    rd.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect()
}

/// The file a patch touches first, as its base name.
fn patch_file(text: &str) -> String {
    let Some(p) = PATCH.captures(text).map(|c| c[1].to_string()) else { return String::new() };
    // inside a JS string the line ends with a literal `\n`
    let cut = ["\\n@@", "\\n+", "\\n-", "\\n ", "\\n***", "\\r"].iter().filter_map(|m| p.find(m)).min();
    base_name(p[..cut.unwrap_or(p.len())].trim()).to_string()
}

/// A code-mode cell as the first tool it calls.
fn cell(js: &str) -> Tool {
    let Some(name) = CALL.captures(js).map(|c| c[1].to_string()) else {
        return Tool { name: "exec".into(), station: "console".into(), summary: "code".into() };
    };
    match name.as_str() {
        "exec_command" | "shell_command" => {
            let cmd = CMD.captures(js).and_then(|c| (1..=3).find_map(|i| c.get(i)).map(|m| m.as_str().to_string()));
            tool_of("shell", &json!({ "command": cmd.unwrap_or_default().replace("\\n", "\n").replace("\\\"", "\"") }))
        }
        "apply_patch" => tool_of("apply_patch", &json!({ "path": patch_file(js) })),
        n => tool_of(n, &Value::Null),
    }
}

fn call_of(p: &Value) -> Tool {
    let name = p["name"].as_str().unwrap_or("tool");
    if p["type"] == "custom_tool_call" {
        let input = p["input"].as_str().unwrap_or("");
        return match name {
            "exec" => cell(input),
            "apply_patch" => tool_of(name, &json!({ "path": patch_file(input) })),
            n => tool_of(n, &Value::Null),
        };
    }
    let args: Value = p["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok()).unwrap_or_default();
    match p["namespace"].as_str() {
        Some(ns) if ns.starts_with("mcp__") => tool_of(&format!("{ns}__{name}"), &args),
        _ => tool_of(name, &args),
    }
}

/// The person has to answer before the call returns.
fn asks(p: &Value) -> bool {
    let name = p["name"].as_str().unwrap_or("");
    let inner = || CALL.captures(p["input"].as_str().unwrap_or("")).map(|c| c[1].to_string()).unwrap_or_default();
    let n = if name == "exec" { inner() } else { name.to_string() };
    n == "request_permissions" || n == "request_user_input"
}

/// `token_count` → context / output tokens and the status line (window size, 5 h / 7 d limits).
fn tokens(log: &Log, p: &Value, ts: f64) -> Vec<Value> {
    let i = &p["info"];
    let used = i["last_token_usage"]["total_tokens"].as_f64();
    let mut out = Vec::new();
    if let Some(ctx) = used {
        out.push(ev(
            ts,
            "usage",
            json!({ "tokens": { "ctx": ctx, "out": i["total_token_usage"]["output_tokens"] }, "model": log.model }),
        ));
    }
    let mut sl = json!({ "folder": base_name(&log.cwd), "model": log.model, "effort": log.effort });
    if let (Some(u), Some(size)) = (used, i["model_context_window"].as_f64().filter(|s| *s > 0.0)) {
        sl["ctxPct"] = json!((u / size * 1000.0).round() / 10.0);
        sl["ctxUsed"] = json!(u);
        sl["ctxSize"] = json!(size);
    }
    for w in ["primary", "secondary"] {
        let w = &p["rate_limits"][w];
        let key = match w["window_minutes"].as_f64() {
            Some(300.0) => "five",
            Some(10080.0) => "seven",
            _ => continue,
        };
        sl[key] = json!({ "pct": w["used_percent"], "resets": w["resets_at"] });
    }
    if log.aid == "main" {
        out.push(ev(ts, "statusline", json!({ "sl": sl })));
    }
    out
}

impl Format for Codex {
    const KIND: &'static str = "codex";

    fn files(&self, root: &Path) -> Vec<PathBuf> {
        let years = sub_dirs(&root.join("sessions"));
        let days = years.iter().flat_map(|y| sub_dirs(y)).flat_map(|m| sub_dirs(&m));
        days.flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
            .collect()
    }

    fn record(&self, log: &mut Log, rec: &Value, now: f64) -> Vec<Value> {
        let ts = ts_of(rec, now);
        let p = &rec["payload"];
        let main = log.aid == "main";
        match (rec["type"].as_str().unwrap_or(""), p["type"].as_str().unwrap_or("")) {
            ("session_meta", _) => {
                let Some(id) = p["id"].as_str().filter(|_| log.sid.is_empty()) else { return Vec::new() };
                log.cwd = p["cwd"].as_str().unwrap_or("").into();
                let background = p["originator"] != "codex-tui"; // exec, desktop app
                let parent = p["parent_thread_id"].as_str();
                // `session_id` = the root thread
                let root = p["session_id"].as_str().or(parent).unwrap_or(id);
                if parent.is_none() {
                    log.sid = session_id("codex", id, background);
                    log.aid = "main".into();
                    log.one_shot = p["source"] == "exec";
                    return vec![ev(ts, "session", json!({}))];
                }
                log.sid = session_id("codex", root, background);
                log.aid = id.into();
                let what = p["thread_source"].as_str().unwrap_or("sub-agent").replace('_', " ");
                vec![ev(ts, "agent_start", json!({ "label": what, "agentType": what }))]
            }
            ("turn_context", _) => {
                log.model = p["model"].as_str().unwrap_or("").into();
                vec![ev(ts, "usage", json!({ "model": log.model }))]
            }
            ("compacted", _) => vec![ev(ts, "compact", json!({}))],
            ("event_msg", "thread_settings_applied") => {
                log.effort = p["thread_settings"]["reasoning_effort"].as_str().unwrap_or("").into();
                Vec::new()
            }
            ("event_msg", "task_started") if main => vec![ev(ts, "prompt", json!({ "source": "terminal" }))],
            ("event_msg", "task_started") => vec![ev(ts, "think", json!({}))],
            ("event_msg", "task_complete" | "turn_aborted") => {
                log.calls.clear();
                let kind = match (main, log.one_shot) {
                    (false, _) => "agent_stop",
                    (true, true) => "session_end",
                    (true, false) => "stop",
                };
                vec![ev(ts, kind, json!({ "ok": p["type"] == "task_complete" }))]
            }
            ("event_msg", "token_count") => tokens(log, p, ts),
            ("event_msg", "item_completed") => {
                // the steps of a code cell: only whether one failed
                let i = &p["item"];
                log.failed |= i["exit_code"].as_i64().is_some_and(|c| c != 0) || i["status"] == "failed";
                Vec::new()
            }
            ("response_item", "function_call" | "custom_tool_call" | "local_shell_call") => {
                let id = p["call_id"].as_str().unwrap_or("").to_string();
                let t = call_of(p);
                log.failed = false;
                let mut out = vec![tool_start(ts, &t, &id)];
                if asks(p) {
                    out.push(ev(ts, "wait", json!({})));
                }
                log.calls.insert(id, t);
                out
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") => {
                let id = p["call_id"].as_str().unwrap_or("");
                let Some(t) = log.calls.shift_remove(id) else { return Vec::new() };
                vec![tool_end(ts, &t, id, Some(!std::mem::take(&mut log.failed)))]
            }
            ("response_item", "reasoning") => vec![ev(ts, "think", json!({}))],
            _ => Vec::new(),
        }
    }
}
