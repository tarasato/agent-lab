//! Shared reducer (owner: model). Port of lib/state.mjs — the browser runs the JS original on the
//! same `ev` arrays, so the serialised records must match Node key for key.

use crate::event::LabEvent;
use crate::js::{JsMap, JsNum};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const FEED_MAX: usize = 300;
pub const AGENTS_MAX: usize = 120;
pub const DONE_KEEP_MS: f64 = 10.0 * 60.0 * 1000.0;

/// `a.result = {station, ok, at}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AgentResult {
    pub station: String,
    pub ok: bool,
    pub at: JsNum,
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
    pub waiting: bool,
    /// `parentToolUseId`, `toolAt` (and any later field) in the order they were first set.
    #[serde(flatten)]
    pub extra: IndexMap<String, Value>,
}

/// `s.status = {model, branch, add, del}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionStatus {
    pub model: String,
    pub branch: String,
    pub add: JsNum,
    pub del: JsNum,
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
    #[serde(skip)]
    pub last_feed: Option<FeedEntry>,
}

impl State {
    pub fn new() -> Self {
        Self::default()
    }
}

/// `applyEvent(state, ev)` (mutates). `now` is unused by the JS reducer today but keeps the
/// signature clock-ready; pass the event source's clock.
pub fn apply(state: &mut State, ev: &LabEvent, now: f64) {
    let _ = (state, ev, now);
}

/// `prune(s, ts)`: drop done agents older than DONE_KEEP_MS, then keep AGENTS_MAX by lastAt (stable).
pub fn prune(s: &mut Session, ts: f64) {
    let _ = (s, ts);
}

/// `resolveAgent(s, ref)`: agent id for an id, id suffix or display label (first match in JS order).
pub fn resolve_agent(s: &Session, r: Option<&str>) -> Option<String> {
    let _ = (s, r);
    None
}

/// `latestSession(state)`.
pub fn latest_session(state: &State) -> Option<String> {
    let _ = state;
    None
}

/// `snapshot(state)` = `JSON.parse(JSON.stringify({sessions, feed, seq}))`.
pub fn snapshot(state: &State) -> Value {
    serde_json::json!({
        "sessions": serde_json::to_value(&state.sessions).unwrap_or_default(),
        "feed": serde_json::to_value(&state.feed).unwrap_or_default(),
        "seq": serde_json::to_value(state.seq).unwrap_or_default(),
    })
}

/// Restore `state` from a handoff `state` value (dev restart). Returns false when the shape is wrong
/// (`sessions` not an object or `feed` not an array). `seq = Number(seq) || 0`.
pub fn restore(state: &mut State, v: &Value) -> bool {
    let _ = (state, v);
    false
}
