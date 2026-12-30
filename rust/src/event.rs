//! Wire types shared by every module (owner: core).
//!
//! Field order = `sanitizeEvent` order in lib/mapping.mjs; absent (undefined) fields are skipped.
//! Always write wire JSON with [`crate::js::stringify`] so numbers print the JS way.

use crate::js::{JsMap, JsNum};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Event type names accepted by sanitizeEvent (EVENT_TYPES in lib/mapping.mjs).
pub const EVENT_TYPES: &[&str] = &[
    "session",
    "prompt",
    "tool_start",
    "tool_end",
    "wait",
    "agent_start",
    "agent_stop",
    "stop",
    "compact",
    "session_end",
    "usage",
    "think",
    "statusline",
    "repo",
    "country",
    "xmsg",
    "session_gone",
    "workflow",
    "background",
];

/// `repo` event payload `{key, name, branch, kind}` (key = hashed path; never a path itself).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RepoRef {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub kind: String,
}

/// `lines: {add, del}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Lines {
    pub add: JsNum,
    pub del: JsNum,
}

/// How far a background job says it is: `{n, of}` or `{pct}`, and when it last printed something.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub n: Option<JsNum>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub of: Option<JsNum>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub pct: Option<JsNum>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub said: Option<JsNum>,
}

/// `background` event payload `{id, n?, of?, pct?, said?, last?}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct JobNews {
    pub id: String,
    #[serde(flatten)]
    pub progress: Progress,
    /// What it wrote last, when it tells no numbers: one line, masked and cut.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub last: Option<String>,
}

/// `tokens: {ctx, out, outDelta}` (each may be undefined).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Tokens {
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub ctx: Option<JsNum>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub out: Option<JsNum>,
    #[serde(rename = "outDelta", skip_serializing_if = "Option::is_none", default)]
    pub out_delta: Option<JsNum>,
}

/// A sanitized lab event: the only shape that reaches the reducer and the browsers.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabEvent {
    pub ts: JsNum,
    pub sid: String,
    pub aid: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub station: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub spawn_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub spawn_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub parent_tool_use_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub talk_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub talk_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub agent_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub batch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub run_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub ok: Option<bool>,
    /// Replay, idle notification or inferred timeout.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub silent: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub branch: Option<String>,
    /// permission mode (hook permission_mode / transcript permissionMode)
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub perm: Option<String>,
    /// `usage`: `{tps, at}`, token rate of the agent's latest finished reply
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub rate: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub lines: Option<Lines>,
    /// statuslineFields() output (an object whose keys are all optional).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub sl: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub tool_use_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub tokens: Option<Tokens>,
    /// agent kind (codex, copilot, …); absent = Claude Code
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub agent: Option<String>,
    /// `repo` events: `{key, name, branch, kind}`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub repo: Option<RepoRef>,
    /// `repo` events: the session's home repo (only ever `true`).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub home: Option<bool>,
    /// `country` events: hashed project folder.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub key: Option<String>,
    /// `country` events: display name.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub name: Option<String>,
    /// `country` events: the session whose agent opened this one.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub by: Option<String>,
    /// `xmsg` events: dedupe key.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub k: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub to_sid: Option<String>,
    /// `xmsg` events: `send` | `handback` | `xsession` (wire key `kind`).
    #[serde(rename = "kind", skip_serializing_if = "Option::is_none", default)]
    pub xkind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub to_aid: Option<String>,
    /// `background` events: the job and how far it is.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub bg: Option<JobNews>,
}

/// `snapshot(state)` shape: `{sessions, feed, seq, links}` (state.lastFeed is never serialised).
/// Sessions are kept as JSON values here; the typed records live in `state.rs`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub sessions: JsMap<Value>,
    pub feed: Vec<Value>,
    pub seq: JsNum,
    #[serde(default)]
    pub links: Vec<Value>,
}

/// `assets: {css, js}` (dev mode; first 12 hex of the sha1s).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assets {
    pub css: String,
    pub js: String,
}

/// The `snapshot` SSE frame and GET /api/state body.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub state: Value,
    pub server_now: JsNum,
    /// `['demo'|'hooks', +'tail']`
    pub modes: Vec<String>,
    /// 12 hex chars, random per process.
    pub boot: String,
    pub dev: bool,
    pub assets: Option<Assets>,
}

/// `tail.pos` = TranscriptTailer.position(): `{mains:{sid:{pos,skip}}, agents:{"sid/aid":{pos,skip,endSeen,done?}|null}}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TailPos {
    #[serde(default)]
    pub mains: JsMap<Value>,
    #[serde(default)]
    pub agents: JsMap<Value>,
}

/// `tail: {project, pos}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TailHandoff {
    pub project: String,
    pub pos: TailPos,
}

/// Dev-mode handoff kept by the supervisor between server processes:
/// `{state, transcripts: [[sid, path]], tail: {project, pos} | null}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Handoff {
    pub state: Value,
    pub transcripts: Vec<(String, String)>,
    pub tail: Option<TailHandoff>,
}

/// SSE frame text helpers (exact bytes as server.mjs writes them).
pub mod frame {
    use crate::js::stringify;
    use serde::Serialize;

    pub const RETRY: &str = "retry: 700\n\n";
    pub const HEARTBEAT: &str = ": hb\n\n";

    /// `event: <name>\ndata: <JSON>\n\n`
    pub fn event<T: Serialize + ?Sized>(name: &str, data: &T) -> String {
        format!("event: {name}\ndata: {}\n\n", stringify(data))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::js::stringify;

    #[test]
    fn lab_event_field_order() {
        let ev = LabEvent {
            ts: JsNum(1.0),
            sid: "s".into(),
            aid: "main".into(),
            kind: "tool_end".into(),
            tool: Some("Bash".into()),
            ok: Some(false),
            tokens: Some(Tokens { ctx: Some(JsNum(5.0)), ..Default::default() }),
            ..Default::default()
        };
        assert_eq!(
            stringify(&ev),
            r#"{"ts":1,"sid":"s","aid":"main","type":"tool_end","tool":"Bash","ok":false,"tokens":{"ctx":5}}"#
        );
    }
}
