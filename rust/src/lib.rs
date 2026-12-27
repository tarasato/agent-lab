//! Agent Lab server, Rust port. Node (server.mjs + lib/*.mjs) stays the reference; the parity
//! harness (parity/, scripts/parity.mjs) checks this crate against it.
//!
//! Module owners (see the port spec): core = js/event/clock · model = redact/mapping/state ·
//! files = meta/workflow/transcript/sources · server = server/* · sys = sysparse/sysmon ·
//! demo = demo · cli-dev = cli/dev + main.rs.

pub mod agents;
pub mod bgtasks;
pub mod cli;
pub mod clock;
pub mod demo;
pub mod dev;
pub mod event;
pub mod js;
pub mod mapping;
pub mod meta;
pub mod redact;
pub mod repos;
pub mod server;
pub mod sound_files;
pub mod sources;
pub mod state;
pub mod sysmon;
pub mod sysparse;
pub mod thoughts;
pub mod tokrate;
pub mod transcript;
pub mod winsys;
pub mod workflow;
pub mod xsession;
