//! Hook / transcript → lab event mapping (owner: model). Port of lib/mapping.mjs.
//!
//! Every event source builds a raw `serde_json::Value` and goes through [`sanitize`].

use crate::event::LabEvent;
use serde_json::{Map, Value};

/// STATIONS (order matters: the browser lays them out by index).
/// TODO(model): copy the table from lib/mapping.mjs.
pub const STATIONS: &[&str] = &[];

/// PROMPT_SOURCES.
pub const PROMPT_SOURCES: &[&str] = &["telegram", "terminal", "channel"];

/// `segments(command)`: split a shell command into its pipeline / list parts.
pub fn segments(command: &str) -> Vec<String> {
    let _ = command;
    Vec::new()
}

/// `bashStation(command)`: 'rocket' | 'test' | 'console' … for a Bash command.
pub fn bash_station(command: &str) -> String {
    let _ = command;
    String::new()
}

/// `stationFor(tool, input = {})`.
pub fn station_for(tool: &str, input: &Value) -> String {
    let _ = (tool, input);
    String::new()
}

/// `promptSource(text)` → one of PROMPT_SOURCES.
pub fn prompt_source(text: &str) -> String {
    let _ = text;
    "terminal".into()
}

/// `talkInfo(tool, input = {}, fromAid = 'main')` → `{talkTo, talkKind}` or None.
pub fn talk_info(tool: &str, input: &Value, from_aid: &str) -> Option<Value> {
    let _ = (tool, input, from_aid);
    None
}

/// `commandHead(command)`.
pub fn command_head(command: &str) -> String {
    let _ = command;
    String::new()
}

/// `summarize(tool, input = {})`.
pub fn summarize(tool: &str, input: &Value) -> String {
    let _ = (tool, input);
    String::new()
}

/// `lineDelta(tool, input = {})` → `{add, del}` or None.
pub fn line_delta(tool: &str, input: &Value) -> Option<Value> {
    let _ = (tool, input);
    None
}

/// `isAgentTool(tool)`.
pub fn is_agent_tool(tool: &str) -> bool {
    let _ = tool;
    false
}

/// Sub-agent meta lookup for [`normalize_hook`] (`opts.readMeta(agentId, payload)`).
pub type ReadMeta<'a> = &'a dyn Fn(&str, &Value) -> Option<crate::meta::AgentMeta>;

/// `normalizeHook(p, opts)`: a Claude Code hook payload → raw lab events (parity + future native hook).
pub fn normalize_hook(p: &Value, read_meta: Option<ReadMeta<'_>>) -> Vec<Value> {
    let _ = (p, read_meta);
    Vec::new()
}

/// `statuslineFields(d)`: keep only the shown status line fields (always an object).
pub fn statusline_fields(d: &Value) -> Value {
    let _ = d;
    Value::Object(Map::new())
}

/// `sanitizeEvent(ev)`: validate + re-redact; None for anything that is not a known event.
/// `now` is the fallback for a missing / non-finite `ts`.
pub fn sanitize(ev: &Value, now: f64) -> Option<LabEvent> {
    let _ = (ev, now);
    None
}
