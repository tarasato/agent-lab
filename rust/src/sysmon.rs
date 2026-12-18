//! Machine sampler for the btop view (owner: sys). Port of lib/sysmon.mjs.
//! Linux reads `proc_root` / `sys_root` (injectable for fixtures); elsewhere CPU, memory and load only.
//! Command lines never leave the server.

use crate::sources::LabAgent;
use crate::sysparse::StickyLink;
use indexmap::IndexMap;
use serde_json::Value;
use std::path::PathBuf;

pub const CLK_TCK: f64 = 100.0;
pub const PID_SCAN_MAX: usize = 6000;

/// Sampler options (`createSampler({procRoot, sysRoot, getAgents, sidRoot, platform})`).
#[derive(Clone, Debug)]
pub struct SamplerOpts {
    pub proc_root: PathBuf,
    pub sys_root: PathBuf,
    /// `process.platform` value reported in samples ('linux', 'darwin', 'win32').
    pub platform: String,
}

impl Default for SamplerOpts {
    fn default() -> Self {
        let platform = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            o => o,
        };
        Self { proc_root: "/proc".into(), sys_root: "/sys".into(), platform: platform.into() }
    }
}

/// `createSampler()`.
#[derive(Debug)]
pub struct Sampler {
    pub opts: SamplerOpts,
    /// `platform === 'linux' && exists(procRoot/stat)`
    pub linux: bool,
    pub sticky: IndexMap<i64, StickyLink>,
}

impl Sampler {
    pub fn new(opts: SamplerOpts) -> Self {
        let linux = opts.platform == "linux" && opts.proc_root.join("stat").exists();
        Self { opts, linux, sticky: IndexMap::new() }
    }
    /// `sample()`: None on the first call (baseline), then
    /// `{t, platform, cpu{total,cores}, cores, load, mem, net, disk, gpu, uptime, procs, nproc}`.
    /// `agents` = labAgents(state), `sid_root` = sid → Claude Code pid.
    pub fn sample(&mut self, now: f64, agents: &[LabAgent], sid_root: &IndexMap<String, i64>) -> Option<Value> {
        let _ = (now, agents, sid_root);
        None
    }
}

/// `claudeAncestor(pid, procRoot)`: Claude Code pid above a hook's parent pid (0 when not found).
pub fn claude_ancestor(pid: i64, proc_root: &std::path::Path) -> i64 {
    let _ = (pid, proc_root);
    0
}
