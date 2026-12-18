//! /proc + /sys text parsers and the process linker (owner: sys). Server half of lib/sysparse.mjs
//! (fmtBytes / sparkline stay browser-only JS).

use indexmap::IndexMap;
use serde::Serialize;
use serde_json::Value;

/// One `cpuN` line: jiffies `{id, total, idle}`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CpuTimes {
    pub id: String,
    pub total: f64,
    pub idle: f64,
}

/// `parseProcStat(text)` → `{cpus, btime}`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProcStat {
    pub cpus: Vec<CpuTimes>,
    pub btime: f64,
}

pub fn parse_proc_stat(text: &str) -> ProcStat {
    let _ = text;
    ProcStat::default()
}

/// `cpuPercents(prev, cur)` → `{total, cores}` (one decimal).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct CpuPercents {
    pub total: f64,
    pub cores: Vec<f64>,
}

pub fn cpu_percents(prev: &[CpuTimes], cur: &[CpuTimes]) -> CpuPercents {
    let _ = (prev, cur);
    CpuPercents::default()
}

/// `parseMeminfo(text)` (bytes).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mem {
    pub total: f64,
    pub used: f64,
    pub avail: f64,
    pub swap_total: f64,
    pub swap_used: f64,
}

pub fn parse_meminfo(text: &str) -> Mem {
    let _ = text;
    Mem::default()
}

/// `parseLoadavg(text)` → `[1, 5, 15]` or None.
pub fn parse_loadavg(text: &str) -> Option<[f64; 3]> {
    let _ = text;
    None
}

/// `parseNetDev(text)` → total `{rx, tx}` bytes (lo excluded).
pub fn parse_net_dev(text: &str) -> (f64, f64) {
    let _ = text;
    (0.0, 0.0)
}

/// `parseDiskstats(text)` → total `{read, write}` bytes (whole disks only).
pub fn parse_diskstats(text: &str) -> (f64, f64) {
    let _ = text;
    (0.0, 0.0)
}

/// `rate(prev, cur, dtMs)` (per second, rounded, never negative).
pub fn rate(prev: f64, cur: f64, dt_ms: f64) -> f64 {
    let _ = (prev, cur, dt_ms);
    0.0
}

/// `parsePidStat(text)`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PidStat {
    pub pid: i64,
    pub comm: String,
    pub state: String,
    pub ppid: i64,
    pub ticks: f64,
    pub start: f64,
}

pub fn parse_pid_stat(text: &str) -> Option<PidStat> {
    let _ = text;
    None
}

/// `procName(comm)`.
pub fn proc_name(comm: &str) -> String {
    let _ = comm;
    "?".into()
}

/// RUNNER_NAMES (copy from lib/sysparse.mjs).
pub const RUNNER_NAMES: &[&str] = &[];

/// `looksLikeTest(comm)`.
pub fn looks_like_test(comm: &str) -> bool {
    let _ = comm;
    false
}

/// `isClaudeProc(comm, cmdline)`.
pub fn is_claude_proc(comm: &str, cmdline: &str) -> bool {
    let _ = (comm, cmdline);
    false
}

/// Input row for [`classify_procs`] (a scanned process).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProcInfo {
    pub pid: i64,
    pub ppid: i64,
    pub comm: String,
    pub claude: bool,
    pub ticks: f64,
    pub start: f64,
}

/// `{role, root, shell, test}`; role is 'claude' | 'agent' | 'runner' | ''.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProcTag {
    pub role: String,
    pub root: i64,
    pub shell: i64,
    pub test: bool,
}

/// `classifyProcs(procs)` → pid → tag (input order).
pub fn classify_procs(procs: &[ProcInfo]) -> IndexMap<i64, ProcTag> {
    let _ = procs;
    IndexMap::new()
}

/// `cmdMatches(summary, cmd)`.
pub fn cmd_matches(summary: &str, cmd: &str) -> bool {
    let _ = (summary, cmd);
    false
}

/// A tool-call shell: `{shell, root, startMs, cmd}`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Shell {
    pub shell: i64,
    pub root: i64,
    pub start_ms: f64,
    pub cmd: String,
}

/// `{sid, aid}`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize)]
pub struct Link {
    pub sid: String,
    pub aid: String,
}

/// Sticky link `{sid, aid, at}`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StickyLink {
    pub sid: String,
    pub aid: String,
    pub at: f64,
}

/// `linkShells(shells, agents, {sidRoot, sticky, before = 2000, after = 5000})` → shell pid → link.
/// `sticky` is updated in place.
pub fn link_shells(
    shells: &[Shell],
    agents: &[crate::sources::LabAgent],
    sid_root: &IndexMap<String, i64>,
    sticky: &mut IndexMap<i64, StickyLink>,
    before: f64,
    after: f64,
) -> IndexMap<i64, Link> {
    let _ = (shells, agents, sid_root, sticky, before, after);
    IndexMap::new()
}

/// A process row sent to browsers: `{pid, name, cpu, role, test, link}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct ProcRow {
    pub pid: i64,
    pub name: String,
    pub cpu: f64,
    pub role: String,
    pub test: bool,
    pub link: Option<Link>,
}

/// `pickProcs(rows, {top = 14, max = 24, minAgentCpu = 0.5})`.
pub fn pick_procs(rows: &[ProcRow], top: usize, max: usize, min_agent_cpu: f64) -> Vec<ProcRow> {
    let _ = (rows, top, max, min_agent_cpu);
    Vec::new()
}

/// `parseGpu(name, {busy, vramUsed, vramTotal})` (sysfs text values; None = missing file).
pub fn parse_gpu(name: &str, busy: Option<&str>, vram_used: Option<&str>, vram_total: Option<&str>) -> Option<Value> {
    let _ = (name, busy, vram_used, vram_total);
    None
}
