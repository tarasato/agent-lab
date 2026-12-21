//! Windows sampler source (owner: sys). Port of `parseWinSnap` (web/shared/sysparse.mts) and of
//! lib/winsys.mjs: one long-lived PowerShell process runs lib/winsys.ps1 (embedded at build time;
//! no admin rights, no modules) and prints one JSON line every 2 s. The reader thread keeps the
//! latest line; the sampler turns a new line into the same shapes the Linux /proc parsers give.
//! Command lines stay on the server (Claude Code detection and shell matching only).

use crate::sysparse::{jn, js_trim, Dimm, DiskCounters, MemParts, NetCounters, SwapRow, PAGE_BYTES};
use serde_json::Value;
use std::collections::HashMap;

/// lib/winsys.ps1 (the same script the Node server runs).
pub const SCRIPT: &str = include_str!("../../lib/winsys.ps1");
/// `-EncodedCommand` bootstrap: UTF-16LE base64 of `iex $env:ALAB_WIN_PS`.
pub const BOOT: &str = "aQBlAHgAIAAkAGUAbgB2ADoAQQBMAEEAQgBfAFcASQBOAF8AUABTAA==";

/// One process of a snapshot, shaped like parsePidStat (ticks = CPU time in 10 ms, rss in pages).
#[derive(Clone, Debug, PartialEq)]
pub struct WinProc {
    pub pid: i64,
    pub ppid: i64,
    pub comm: String,
    pub ticks: f64,
    pub start_ms: f64,
    pub rss: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WinDisk {
    pub c: DiskCounters,
    pub kind: &'static str,
    pub model: Option<String>,
    pub mount: String,
    pub size: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WinNet {
    pub c: NetCounters,
    pub kind: &'static str,
    pub up: bool,
    pub speed: Option<f64>,
}

/// `parseWinSnap()`: one line of lib/winsys.ps1.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WinSnap {
    pub t: f64,
    pub quick: bool,
    pub procs: Vec<WinProc>,
    pub cmds: HashMap<i64, String>,
    pub disks: Vec<WinDisk>,
    pub nets: Vec<WinNet>,
    pub cpu_model: Option<String>,
    pub freq: Vec<f64>,
    pub mem_parts: Option<MemParts>,
    pub swaps: Vec<SwapRow>,
    pub dimms: Vec<Dimm>,
    pub nv: Option<String>,
    pub nv_apps: Option<String>,
}

fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => crate::sysparse::js_to_number(s),
        Value::Bool(b) => f64::from(u8::from(*b)),
        _ => 0.0,
    }
}
fn n0(v: &Value) -> f64 {
    let x = num(v);
    if x.is_finite() {
        x
    } else {
        0.0
    }
}
fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        o => o.to_string(),
    }
}
/// `winStr`: trimmed, spaces squeezed, None when empty.
fn wstr(v: &Value) -> Option<String> {
    let s = js_trim(&text(v)).split_whitespace().collect::<Vec<_>>().join(" ");
    (!s.is_empty()).then_some(s)
}

/// `winComm`: "node.exe" → "node".
pub fn win_comm(name: &str) -> String {
    if name.len() >= 4 && name[name.len() - 4..].eq_ignore_ascii_case(".exe") {
        name[..name.len() - 4].to_string()
    } else {
        name.to_string()
    }
}

/// `winDimmSlot`: "Controller0-ChannelA-DIMM0" → ("DIMM 0", "MC0 CH A"), else as given.
pub fn win_dimm_slot(loc: &Value, bank: &Value) -> (String, Option<String>) {
    let l = text(loc);
    let l = js_trim(&l);
    if let Some(rest) = l.strip_prefix("Controller").or_else(|| l.strip_prefix("controller")) {
        let parts: Vec<&str> = rest.split('-').collect();
        if parts.len() == 3 {
            let (c, ch, d) = (parts[0], parts[1], parts[2]);
            let ch = ch.strip_prefix("Channel").or_else(|| ch.strip_prefix("channel"));
            let d = d.strip_prefix("DIMM").or_else(|| d.strip_prefix("dimm"));
            if let (Some(ch), Some(d)) = (ch, d) {
                let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
                if digits(c) && digits(d) && !ch.is_empty() && ch.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return (format!("DIMM {d}"), Some(format!("MC{c} CH {}", ch.to_ascii_uppercase())));
                }
            }
        }
    }
    (wstr(loc).unwrap_or_else(|| "?".into()), wstr(bank))
}

fn smbios_mem(t: f64) -> Option<&'static str> {
    Some(match t as i64 {
        18 | 20 => "DDR",
        19 | 21 => "DDR2",
        22 => "DDR2 FB-DIMM",
        24 => "DDR3",
        26 => "DDR4",
        27 => "LPDDR",
        28 => "LPDDR2",
        29 => "LPDDR3",
        30 => "LPDDR4",
        34 => "DDR5",
        35 => "LPDDR5",
        _ => return None,
    })
}

const VIRTUAL_NIC: &[&str] = &[
    "virtual",
    "hyper-v",
    "vpn",
    "vmware",
    "virtualbox",
    "tap-",
    "wan miniport",
    "wi-fi direct",
    "tunnel",
    "bluetooth",
    "loopback",
    "fortinet",
    "wireguard",
    "tailscale",
    "zerotier",
];

/// `parseWinSnap(text, total)`: None = not a snapshot line.
pub fn parse_win_snap(line: &str, total: f64) -> Option<WinSnap> {
    let j: Value = serde_json::from_str(line).ok()?;
    let procs_v = j.get("procs")?.as_array()?;
    let arr = |k: &str| j.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    let mut s = WinSnap { t: n0(&j["t"]), quick: j.get("quick").is_some_and(|q| num(q) != 0.0), ..Default::default() };
    for r in procs_v {
        let Some(r) = r.as_array().filter(|r| r.len() >= 6) else { continue };
        let pid = n0(&r[0]);
        if pid <= 0.0 {
            continue;
        }
        s.procs.push(WinProc {
            pid: pid as i64,
            ppid: n0(&r[1]) as i64,
            comm: win_comm(&text(&r[2])),
            ticks: n0(&r[3]) / 1e5,
            start_ms: n0(&r[5]),
            rss: (n0(&r[4]) / PAGE_BYTES).round(),
        });
    }
    for r in arr("cmd") {
        if let Some(r) = r.as_array().filter(|r| r.len() >= 2 && n0(&r[0]) > 0.0) {
            s.cmds.insert(n0(&r[0]) as i64, text(&r[1]));
        }
    }
    for d in arr("disks") {
        let id = text(&d["id"]);
        let id = js_trim(&id);
        let digits: String = id.chars().take_while(char::is_ascii_digit).collect();
        if digits.is_empty() {
            continue;
        }
        let rest = &id[digits.len()..];
        let bus = n0(&d["bus"]);
        let size = n0(&d["size"]);
        s.disks.push(WinDisk {
            c: DiskCounters {
                name: format!("disk{digits}"),
                read: n0(&d["rb"]),
                write: n0(&d["wb"]),
                rio: n0(&d["ro"]),
                wio: n0(&d["wo"]),
            },
            kind: if bus == 17.0 {
                "nvme"
            } else if bus == 12.0 || bus == 13.0 {
                "mmc"
            } else {
                "sata"
            },
            model: wstr(&d["model"]),
            mount: rest
                .split_whitespace()
                .filter(|x| x.len() == 2 && x.as_bytes()[0].is_ascii_alphabetic() && x.as_bytes()[1] == b':')
                .collect::<Vec<_>>()
                .join(" "),
            size: (size > 0.0).then_some(size),
        });
    }
    s.disks.sort_by(|a, b| a.c.name.cmp(&b.c.name));
    for n in arr("nics") {
        let Some(name) = wstr(&n["name"]) else { continue };
        if s.nets.iter().any(|x| x.c.name == name) {
            continue;
        }
        let hay = format!("{} {}", text(&n["desc"]), name).to_lowercase();
        let virt = VIRTUAL_NIC.iter().any(|w| hay.contains(w));
        let kind = if virt {
            "virtual"
        } else if n["type"].as_str() == Some("Wireless80211") {
            "wifi"
        } else {
            "eth"
        };
        let up = n["up"].as_bool() == Some(true);
        if kind == "virtual" && !up {
            continue;
        }
        let sp = n0(&n["speed"]);
        s.nets.push(WinNet {
            c: NetCounters { name, rx: n0(&n["rx"]), tx: n0(&n["tx"]) },
            kind,
            up,
            speed: (up && sp > 0.0).then(|| (sp / 1e6).round()),
        });
    }
    // stable: real interfaces first, then the ones that are up
    s.nets.sort_by_key(|x| (x.kind == "virtual", !x.up));
    let cpu = &j["cpu"];
    s.cpu_model = wstr(&cpu["model"]);
    let freq: Vec<f64> = cpu["mhz"].as_array().map(|a| a.iter().map(n0).collect()).unwrap_or_default();
    if freq.iter().any(|x| *x > 0.0) {
        s.freq = freq;
    }
    let mm = &j["mem"];
    if mm.is_object() && total > 0.0 {
        let free = total.min(n0(&mm["free"]));
        let cache = (total - free).min(n0(&mm["standby"]) + n0(&mm["modified"]));
        let kernel = (total - free - cache).min(n0(&mm["pool"]));
        s.mem_parts = Some(MemParts {
            apps: (total - free - cache - kernel).max(0.0),
            shared: 0.0,
            kernel,
            buffers: 0.0,
            cache,
            free,
            huge: 0.0,
            huge_free: 0.0,
        });
    }
    const MIB: f64 = 1048576.0;
    for p in arr("pf") {
        let Some(name) = wstr(&p["name"]) else { continue };
        s.swaps.push(SwapRow { name, kind: "file", size: n0(&p["size"]) * MIB, used: n0(&p["used"]) * MIB, prio: 0.0 });
    }
    for d in arr("dimms") {
        if !d.is_object() {
            continue;
        }
        let size = Some(n0(&d["size"])).filter(|x| *x > 0.0);
        let (locator, bank) = win_dimm_slot(&d["loc"], &d["bank"]);
        let nz = |k: &str| Some(n0(&d[k])).filter(|x| *x != 0.0);
        let mv = n0(&d["mv"]);
        s.dimms.push(Dimm {
            locator,
            bank,
            size,
            kind: size.and_then(|_| smbios_mem(n0(&d["type"]))).map(String::from),
            speed: nz("speed"),
            conf: nz("conf"),
            maker: wstr(&d["maker"]),
            part: wstr(&d["part"]),
            rank: nz("rank"),
            volt: (mv > 0.0).then(|| mv / 1000.0),
        });
        if s.dimms.len() >= 16 {
            break;
        }
    }
    let slots = n0(&j["slots"]).min(16.0) as usize;
    for k in s.dimms.len()..slots {
        s.dimms.push(Dimm {
            locator: format!("DIMM {k}"),
            bank: None,
            size: None,
            kind: None,
            speed: None,
            conf: None,
            maker: None,
            part: None,
            rank: None,
            volt: None,
        });
    }
    s.nv = j["nv"].as_str().filter(|x| !js_trim(x).is_empty()).map(String::from);
    s.nv_apps = j["nvApps"].as_str().map(String::from);
    Some(s)
}

impl WinDisk {
    /// The sample row (`SysDisk`) with its rates.
    pub fn row(&self, r: &crate::sysparse::DiskRate) -> Value {
        serde_json::json!({
            "name": self.c.name, "kind": self.kind, "model": self.model, "mount": self.mount,
            "size": self.size.map(jn).unwrap_or(Value::Null),
            "read": jn(r.read), "write": jn(r.write), "rops": jn(r.rops), "wops": jn(r.wops),
        })
    }
}

impl WinNet {
    /// The sample row (`SysIface`) with its rates.
    pub fn row(&self, r: &NetCounters) -> Value {
        serde_json::json!({
            "name": self.c.name, "kind": self.kind, "up": self.up, "speed": self.speed.map(jn).unwrap_or(Value::Null),
            "signal": Value::Null, "rx": jn(r.rx), "tx": jn(r.tx),
        })
    }
}

/// `claudeAncestorIn(pid, table)`: Claude Code pid above `pid` in a snapshot (0 = not found).
pub fn claude_ancestor_in(pid: i64, snap: &WinSnap) -> i64 {
    let by: HashMap<i64, &WinProc> = snap.procs.iter().map(|p| (p.pid, p)).collect();
    let mut cur = pid;
    for _ in 0..8 {
        if cur <= 4 {
            break;
        }
        let Some(p) = by.get(&cur) else { return 0 };
        if crate::sysparse::is_claude_proc(&p.comm, snap.cmds.get(&cur).map(String::as_str).unwrap_or("")) {
            return cur;
        }
        cur = p.ppid;
    }
    0
}

// ------------------------------------------------------------------------------ the helper process

/// The running helper: its latest full line (seq, text) and latest quick line, shared with the reader thread.
#[derive(Debug, Default)]
struct Shared {
    latest: Option<(u64, String)>,
    quick: Option<String>,
    seq: u64,
    alive: bool,
    last_use: Option<std::time::Instant>,
}

/// `createWinHelper()`: started on the first poll, stopped after `idle` without a poll, on
/// `stop()` / drop, and by itself when this process goes away (its stdin closes).
#[derive(Debug)]
pub struct WinHelper {
    shared: std::sync::Arc<std::sync::Mutex<Shared>>,
    child: Option<std::process::Child>,
    stdin: Option<std::process::ChildStdin>,
    every_ms: u64,
    idle: std::time::Duration,
}

impl Default for WinHelper {
    fn default() -> Self {
        Self::new(2000, std::time::Duration::from_secs(30))
    }
}

impl WinHelper {
    pub fn new(every_ms: u64, idle: std::time::Duration) -> Self {
        Self { shared: Default::default(), child: None, stdin: None, every_ms, idle }
    }

    fn start(&mut self) {
        use std::io::BufRead;
        use std::process::{Command, Stdio};
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-EncodedCommand", BOOT])
            .env("ALAB_WIN_PS", SCRIPT)
            .env("ALAB_WIN_EVERY", self.every_ms.to_string())
            .env("ALAB_NV_QUERY", crate::sysparse::NVIDIA_QUERY)
            .env("ALAB_NV_QUERY_MEDIA", format!("{}{}", crate::sysparse::NVIDIA_QUERY, crate::sysparse::NVIDIA_MEDIA))
            .env("ALAB_NV_APPS", crate::sysparse::NVIDIA_APPS)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let Ok(mut child) = cmd.spawn() else { return };
        let Some(out) = child.stdout.take() else {
            let _ = child.kill();
            return;
        };
        self.stdin = child.stdin.take();
        self.child = Some(child);
        let shared = self.shared.clone();
        if let Ok(mut s) = shared.lock() {
            s.alive = true;
        }
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(out).lines() {
                let Ok(line) = line else { break };
                let line = line.trim();
                if !line.starts_with('{') {
                    continue;
                }
                let Ok(mut s) = shared.lock() else { break };
                if line.starts_with("{\"v\":1,\"quick\":1") {
                    s.quick = Some(line.to_string());
                } else {
                    s.seq += 1;
                    s.latest = Some((s.seq, line.to_string()));
                }
            }
            if let Ok(mut s) = shared.lock() {
                s.alive = false;
                s.latest = None;
                s.quick = None;
            }
        });
        // idle watchdog: ends the helper when nobody polled it for `idle`
        let (shared, idle) = (self.shared.clone(), self.idle);
        let pid = self.child.as_ref().map(|c| c.id());
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let Ok(s) = shared.lock() else { return };
            if !s.alive {
                return;
            }
            if s.last_use.is_some_and(|t| t.elapsed() > idle) {
                drop(s);
                if let Some(pid) = pid {
                    kill_pid(pid);
                }
                return;
            }
        });
    }

    fn touch(&mut self) {
        let alive = self.shared.lock().map(|mut s| {
            s.last_use = Some(std::time::Instant::now());
            s.alive
        });
        if !alive.unwrap_or(false) {
            self.reap();
            self.start();
        }
    }

    fn reap(&mut self) {
        self.stdin = None;
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    /// The latest full snapshot `(seq, line)` (starts the helper when needed).
    pub fn poll(&mut self) -> Option<(u64, String)> {
        self.touch();
        self.shared.lock().ok().and_then(|s| s.latest.clone())
    }

    /// The newest snapshot line of either kind (for process ancestry).
    pub fn newest(&self) -> Option<String> {
        let s = self.shared.lock().ok()?;
        match (&s.latest, &s.quick) {
            (Some((_, a)), Some(q)) => {
                let t = |l: &str| serde_json::from_str::<Value>(l).ok().map(|v| n0(&v["t"])).unwrap_or(0.0);
                Some(if t(q) > t(a) { q.clone() } else { a.clone() })
            }
            (Some((_, a)), None) => Some(a.clone()),
            (None, q) => q.clone(),
        }
    }

    /// Ask for a quick process snapshot (answered on the reader thread; see `newest`).
    pub fn ask_quick(&mut self) {
        use std::io::Write;
        self.touch();
        if let Some(i) = self.stdin.as_mut() {
            let _ = i.write_all(b"now\n").and_then(|_| i.flush());
        }
    }

    pub fn stop(&mut self) {
        self.reap();
        if let Ok(mut s) = self.shared.lock() {
            s.latest = None;
            s.quick = None;
        }
    }
}

impl Drop for WinHelper {
    fn drop(&mut self) {
        self.reap();
    }
}

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
            fn TerminateProcess(h: isize, code: u32) -> i32;
            fn CloseHandle(h: isize) -> i32;
        }
        // SAFETY: plain Win32 calls on a handle we own and close.
        unsafe {
            let h = OpenProcess(0x0001, 0, pid); // PROCESS_TERMINATE
            if h != 0 {
                TerminateProcess(h, 0);
                CloseHandle(h);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = pid;
}
