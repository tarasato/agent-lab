//! HTTP + SSE server (owner: server). Port of createLabServer() in server.mjs.
//!
//! - [`lab`]: the single actor that owns State, clients, transcripts, sidRoot and the timers.
//! - [`http`]: routes, host / loopback / Origin / content-type checks, 64 KiB limit, static files.
//! - [`sse`]: per-client unbounded frame queues and the streaming response body.

pub mod http;
pub mod lab;
pub mod login;
pub mod sse;

/// Files under lib/ the browser may load (keep in sync with SHARED_LIB in lib/live.mjs;
/// `tests/shared_lib.rs` checks it). Served from `<root>/lib/<name>.mjs`.
pub const SHARED: &[&str] = &[
    "/lib/state.mjs",
    "/lib/mapping.mjs",
    "/lib/redact.mjs",
    "/lib/legend.mjs",
    "/lib/statusline.mjs",
    "/lib/layout.mjs",
    "/lib/groups.mjs",
    "/lib/runs.mjs",
    "/lib/live.mjs",
    "/lib/ambience.mjs",
    "/lib/sysparse.mjs",
    "/lib/touch.mjs",
    "/lib/city.mjs",
    "/lib/world.mjs",
    "/lib/board.mjs",
    "/lib/agents.mjs",
];
