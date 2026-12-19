//! /proc + /sys text parsers and the process linker (owner: sys). Server half of lib/sysparse.mjs
//! (fmtBytes / sparkline stay browser-only JS).
//!
//! Privacy: process command lines never leave the server; only a short process name (first word
//! of the kernel comm, e.g. "node") and numbers are sent to browsers.

use crate::js::{self, JsNum};
use indexmap::{IndexMap, IndexSet};
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::LazyLock;

// ------------------------------------------------------------------------------ JS coercion

/// JS WhiteSpace + LineTerminator (what `trim()` and `/\s/` use).
pub(crate) fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `s.trim()`.
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `s.split(/\s+/)` (a leading / trailing run gives an empty first / last item, like JS).
pub(crate) fn js_split_ws(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut in_ws = false;
    let mut ws_start = 0;
    for (i, c) in s.char_indices() {
        if is_js_ws(c) {
            if !in_ws {
                in_ws = true;
                ws_start = i;
            }
        } else if in_ws {
            out.push(&s[start..ws_start]);
            start = i;
            in_ws = false;
        }
    }
    out.push(if in_ws { &s[start..ws_start] } else { &s[start..] });
    if in_ws {
        out.push("");
    }
    out
}

/// `Number(s)` for a string (StringToNumber: decimal, 0x / 0o / 0b, Infinity, "" → 0, else NaN).
pub(crate) fn js_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let b = t.as_bytes();
    if b.len() > 2 && b[0] == b'0' {
        let radix = match b[1] {
            b'x' | b'X' => 16,
            b'o' | b'O' => 8,
            b'b' | b'B' => 2,
            _ => 0,
        };
        if radix > 0 {
            let mut v = 0.0f64;
            for &c in &b[2..] {
                match (c as char).to_digit(radix) {
                    Some(d) => v = v * radix as f64 + d as f64,
                    None => return f64::NAN,
                }
            }
            return v;
        }
    }
    // StrDecimalLiteral: [+-]? (digits [. digits?] | . digits) ([eE] [+-]? digits)?
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - f;
    }
    if int_digits + frac_digits == 0 {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e {
            return f64::NAN;
        }
    }
    if i != b.len() {
        return f64::NAN;
    }
    // Rust's parser does not take "1." / ".5" forms everywhere: normalise.
    let mut norm = t.to_string();
    if let Some(p) = norm.find('.') {
        let after = norm.as_bytes().get(p + 1).copied();
        if !after.is_some_and(|c| c.is_ascii_digit()) {
            norm.insert(p + 1, '0');
        }
        let before = if p == 0 { None } else { norm.as_bytes().get(p - 1).copied() };
        if !before.is_some_and(|c| c.is_ascii_digit()) {
            norm.insert(p, '0');
        }
    }
    norm.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Number(s) || 0`.
fn num_or0(s: Option<&str>) -> f64 {
    let x = s.map(js_to_number).unwrap_or(f64::NAN);
    if x.is_nan() {
        0.0
    } else {
        x
    }
}

/// `Math.min` / `Math.max` (NaN wins).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// A JS number as a JSON value (integers stay integers, non-finite → null).
pub(crate) fn jn(x: f64) -> Value {
    serde_json::to_value(JsNum(x)).unwrap_or(Value::Null)
}

// ------------------------------------------------------------------------------ /proc text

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
    let mut cpus = Vec::new();
    let mut btime = 0.0;
    for line in text.split('\n') {
        if line.starts_with("cpu") {
            let p = js_split_ws(js_trim(line));
            // user nice system idle iowait irq softirq steal
            let v: Vec<f64> = p.iter().skip(1).take(8).map(|x| num_or0(Some(x))).collect();
            let idle = v.get(3).copied().unwrap_or(f64::NAN) + v.get(4).copied().unwrap_or(f64::NAN);
            cpus.push(CpuTimes { id: p[0].to_string(), total: v.iter().sum(), idle });
        } else if let Some(rest) = line.strip_prefix("btime ") {
            btime = num_or0(Some(rest));
        }
    }
    ProcStat { cpus, btime }
}

/// `cpuPercents(prev, cur)` → `{total, cores}` (one decimal).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct CpuPercents {
    pub total: f64,
    pub cores: Vec<f64>,
}

pub fn cpu_percents(prev: &[CpuTimes], cur: &[CpuTimes]) -> CpuPercents {
    let pct = |a: Option<&CpuTimes>, b: &CpuTimes| -> f64 {
        let Some(a) = a else { return 0.0 };
        let dt = b.total - a.total;
        let di = b.idle - a.idle;
        if dt > 0.0 {
            js::js_round(js_max(0.0, js_min(1.0, 1.0 - di / dt)) * 1000.0) / 10.0
        } else {
            0.0
        }
    };
    let by_id: HashMap<&str, &CpuTimes> = prev.iter().map(|c| (c.id.as_str(), c)).collect();
    let all: Vec<f64> = cur.iter().map(|c| pct(by_id.get(c.id.as_str()).copied(), c)).collect();
    let total = all.first().copied().filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(0.0);
    CpuPercents { total, cores: all.iter().skip(1).copied().collect() }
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

impl Mem {
    /// `{total, used, avail, swapTotal, swapUsed}` with JS numbers.
    pub fn to_value(&self) -> Value {
        json!({
            "total": jn(self.total), "used": jn(self.used), "avail": jn(self.avail),
            "swapTotal": jn(self.swap_total), "swapUsed": jn(self.swap_used),
        })
    }
}

static MEMINFO_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^(\w+(?:\(\w+\))?):\s+(\d+)", ""));

pub fn parse_meminfo(text: &str) -> Mem {
    let mut kv: HashMap<String, f64> = HashMap::new();
    for line in text.split('\n') {
        if let Some(m) = MEMINFO_RE.captures(line) {
            kv.insert(m[1].to_string(), js_to_number(&m[2]) * 1024.0);
        }
    }
    let or0 = |k: &str| kv.get(k).copied().filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(0.0);
    let total = or0("MemTotal");
    let avail = kv.get("MemAvailable").copied().unwrap_or_else(|| or0("MemFree") + or0("Buffers") + or0("Cached"));
    let swap_total = or0("SwapTotal");
    Mem {
        total,
        used: js_max(0.0, total - avail),
        avail,
        swap_total,
        swap_used: js_max(0.0, swap_total - or0("SwapFree")),
    }
}

/// `parseLoadavg(text)` → `[1, 5, 15]` or None.
pub fn parse_loadavg(text: &str) -> Option<[f64; 3]> {
    let p: Vec<f64> = js_split_ws(js_trim(text)).into_iter().take(3).map(js_to_number).collect();
    if p.len() == 3 && p.iter().all(|x| x.is_finite()) {
        Some([p[0], p[1], p[2]])
    } else {
        None
    }
}

/// Interfaces that do not count as network traffic (loopback, containers, VPN-less bridges).
static SKIP_IF: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^(lo|docker\d*|br-|veth|virbr)", ""));

/// `parseNetDev(text)` → total `{rx, tx}` bytes (lo excluded).
pub fn parse_net_dev(text: &str) -> (f64, f64) {
    let (mut rx, mut tx) = (0.0, 0.0);
    for line in text.split('\n') {
        let Some(i) = line.find(':') else { continue };
        let name = js_trim(&line[..i]);
        if name.is_empty() || SKIP_IF.is_match(name) {
            continue;
        }
        let f: Vec<f64> = js_split_ws(js_trim(&line[i + 1..])).into_iter().map(js_to_number).collect();
        if f.len() < 9 {
            continue;
        }
        rx += if f[0].is_nan() { 0.0 } else { f[0] };
        tx += if f[8].is_nan() { 0.0 } else { f[8] };
    }
    (rx, tx)
}

/// `parseMemParts(text)`: where the RAM goes, in bytes (the categories add up to MemTotal).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MemParts {
    pub apps: f64,
    pub shared: f64,
    pub kernel: f64,
    pub buffers: f64,
    pub cache: f64,
    pub free: f64,
    pub huge: f64,
    pub huge_free: f64,
}

impl MemParts {
    pub fn to_value(&self) -> Value {
        json!({
            "apps": jn(self.apps), "shared": jn(self.shared), "kernel": jn(self.kernel), "buffers": jn(self.buffers),
            "cache": jn(self.cache), "free": jn(self.free), "huge": jn(self.huge), "hugeFree": jn(self.huge_free),
        })
    }
}

/// /proc/meminfo → apps (what is left after the rest), shared (Shmem: tmpfs, shared memory), kernel
/// (SUnreclaim + KernelStack + PageTables), buffers, cache (Cached + SReclaimable − Shmem), free,
/// huge (reserved huge pages) + hugeFree. None = no MemTotal.
pub fn parse_mem_parts(text: &str) -> Option<MemParts> {
    let mut kv: HashMap<String, f64> = HashMap::new();
    for line in text.split('\n') {
        if let Some(m) = MEMINFO_RE.captures(line) {
            kv.insert(m[1].to_string(), js_to_number(&m[2]));
        }
    }
    let raw = |k: &str| kv.get(k).copied().filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(0.0);
    let k = |n: &str| raw(n) * 1024.0;
    let total = k("MemTotal");
    if total == 0.0 || total.is_nan() {
        return None;
    }
    let huge_sz = k("Hugepagesize");
    let huge = raw("HugePages_Total") * huge_sz;
    let huge_free = raw("HugePages_Free") * huge_sz;
    let (free, buffers, shared) = (k("MemFree"), k("Buffers"), k("Shmem"));
    let cache = js_max(0.0, k("Cached") + k("SReclaimable") - shared);
    let kernel = k("SUnreclaim") + k("KernelStack") + k("PageTables");
    let apps = js_max(0.0, total - free - buffers - cache - shared - kernel - huge);
    Some(MemParts { apps, shared, kernel, buffers, cache, free, huge, huge_free })
}

/// One swap device (`SwapRow`, bytes).
#[derive(Clone, Debug, PartialEq)]
pub struct SwapRow {
    pub name: String,
    pub kind: &'static str,
    pub size: f64,
    pub used: f64,
    pub prio: f64,
}

impl SwapRow {
    pub fn to_value(&self) -> Value {
        json!({"name": self.name, "kind": self.kind, "size": jn(self.size), "used": jn(self.used), "prio": jn(self.prio)})
    }
}

static OCT_ESC_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"\\([0-7]{3})", "g"));

/// `\ooo` escapes (/proc/mounts, /proc/swaps) → `String.fromCharCode(parseInt(o, 8))`.
fn unescape_octal(s: &str) -> String {
    OCT_ESC_RE
        .replace_all(s, |c: &regex::Captures| {
            u32::from_str_radix(&c[1], 8).ok().and_then(char::from_u32).map(String::from).unwrap_or_default()
        })
        .into_owned()
}

/// `parseSwaps(text)`: /proc/swaps → one entry per device (zram by name, partitions / files by path).
pub fn parse_swaps(text: &str) -> Vec<SwapRow> {
    static ZRAM_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^\/dev\/(zram\d+)$", ""));
    let mut out = Vec::new();
    for line in text.split('\n') {
        let f = js_split_ws(js_trim(line));
        if f.len() < 5 || f[0] == "Filename" {
            continue;
        }
        let name = unescape_octal(f[0]);
        let z = ZRAM_RE.captures(&name).map(|m| m[1].to_string());
        let kind = if z.is_some() {
            "zram"
        } else if f[1] == "file" {
            "file"
        } else {
            "partition"
        };
        out.push(SwapRow {
            name: z.unwrap_or(name),
            kind,
            size: num_or0(Some(f[2])) * 1024.0,
            used: num_or0(Some(f[3])) * 1024.0,
            prio: num_or0(Some(f[4])),
        });
    }
    out
}

/// `parseMmStat(text)`: zram mm_stat → (orig, compr, mem) bytes.
pub fn parse_mm_stat(text: &str) -> Option<(f64, f64, f64)> {
    let f: Vec<f64> = js_split_ws(js_trim(text)).into_iter().take(3).map(js_to_number).collect();
    (f.len() == 3 && f.iter().all(|x| x.is_finite())).then(|| (f[0], f[1], f[2]))
}

/// `parseCompAlgo(text)`: the bracketed (selected) zram compressor.
pub fn parse_comp_algo(text: &str) -> Option<String> {
    static ALGO_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"\[([^\]\s]+)\]", ""));
    ALGO_RE.captures(text).map(|m| m[1].to_string())
}

/// `parseCpuModel(text)`: the first "model name" / "Model" of /proc/cpuinfo, spaces squeezed.
pub fn parse_cpu_model(text: &str) -> Option<String> {
    static MODEL_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^(?:model name|Model)\s*:\s*(.+)$", ""));
    for line in text.split('\n') {
        if let Some(m) = MODEL_RE.captures(line) {
            let v = js_split_ws(js_trim(&m[1])).join(" ");
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

/// hwmon driver names that report the CPU package temperature, the most specific first.
pub const CPU_HWMON: [&str; 4] = ["k10temp", "zenpower", "coretemp", "cpu_thermal"];

/// `milliC(text)`: hwmon millidegrees → °C with one decimal.
pub fn milli_c(text: Option<&str>) -> Option<f64> {
    sys_num(text).map(|x| js::js_round(x / 100.0) / 10.0)
}

/// `cpuMhz(text)`: scaling_cur_freq kHz → MHz (0 = unreadable).
pub fn cpu_mhz(text: Option<&str>) -> f64 {
    match sys_num(text) {
        Some(x) if x >= 0.0 => js::js_round(x / 1000.0),
        _ => 0.0,
    }
}

/// `dmiSize(text)`: dmidecode size → bytes (1024-based), None for "No Module Installed" etc.
pub fn dmi_size(text: &str) -> Option<f64> {
    static RE: LazyLock<Regex> =
        LazyLock::new(|| js::js_regex(r"^(\d+(?:\.\d+)?)\s*(bytes|B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB)$", ""));
    let m = RE.captures(js_trim(text))?;
    let k = match m[2].chars().next().unwrap_or('b').to_ascii_uppercase() {
        'K' => 1,
        'M' => 2,
        'G' => 3,
        'T' => 4,
        _ => 0,
    };
    Some(js::js_round(js_to_number(&m[1]) * 1024f64.powi(k)))
}

fn dmi_num(text: Option<&str>) -> Option<f64> {
    static RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^(\d+(?:\.\d+)?)(?:\s|$)", ""));
    RE.captures(js_trim(text.unwrap_or(""))).map(|m| js_to_number(&m[1]))
}

fn dmi_str(text: Option<&str>) -> Option<String> {
    static NONE_RE: LazyLock<Regex> =
        LazyLock::new(|| js::js_regex(r"^(Not Specified|Unknown|None|Not Provided|To Be Filled By O\.E\.M\.)$", "i"));
    let t = js_split_ws(js_trim(text.unwrap_or(""))).join(" ");
    (!t.is_empty() && !NONE_RE.is_match(&t)).then_some(t)
}

/// One memory slot (`Dimm`): size None = empty slot; speeds MT/s.
#[derive(Clone, Debug, PartialEq)]
pub struct Dimm {
    pub locator: String,
    pub bank: Option<String>,
    pub size: Option<f64>,
    pub kind: Option<String>,
    pub speed: Option<f64>,
    pub conf: Option<f64>,
    pub maker: Option<String>,
    pub part: Option<String>,
    pub rank: Option<f64>,
    pub volt: Option<f64>,
}

impl Dimm {
    pub fn to_value(&self) -> Value {
        json!({
            "locator": self.locator, "bank": self.bank, "size": ov(self.size), "type": self.kind,
            "speed": ov(self.speed), "conf": ov(self.conf), "maker": self.maker, "part": self.part,
            "rank": ov(self.rank), "volt": ov(self.volt),
        })
    }
}

/// `parseDimms(text)`: `dmidecode -t memory` → one entry per DMI type 17 "Memory Device" (no serials).
pub fn parse_dimms(text: &str) -> Vec<Dimm> {
    static BLOCK_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"\n[ \t]*\n", ""));
    static LINE_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^\t([^\t:][^:]*):[ \t]*(.*)$", ""));
    let mut out = Vec::new();
    for block in BLOCK_RE.split(text) {
        let lines: Vec<&str> = block.split('\n').collect();
        if !lines.iter().any(|l| js_trim(l) == "Memory Device") {
            continue;
        }
        let mut kv: IndexMap<String, String> = IndexMap::new();
        for l in &lines {
            if let Some(m) = LINE_RE.captures(l) {
                kv.entry(m[1].to_string()).or_insert_with(|| m[2].to_string());
            }
        }
        let g = |k: &str| kv.get(k).map(|s| s.as_str());
        let size = g("Size").and_then(dmi_size);
        out.push(Dimm {
            locator: dmi_str(g("Locator")).unwrap_or_else(|| "?".into()),
            bank: dmi_str(g("Bank Locator")),
            size,
            kind: if size.is_none() { None } else { dmi_str(g("Type")) },
            speed: dmi_num(g("Speed")),
            conf: dmi_num(g("Configured Memory Speed").or_else(|| g("Configured Clock Speed"))),
            maker: dmi_str(g("Manufacturer")),
            part: dmi_str(g("Part Number")),
            rank: dmi_num(g("Rank")),
            volt: dmi_num(g("Configured Voltage")),
        });
        if out.len() >= 16 {
            break;
        }
    }
    out
}

/// One interface's /proc/net/dev byte counters (`NetCounters`).
#[derive(Clone, Debug, PartialEq)]
pub struct NetCounters {
    pub name: String,
    pub rx: f64,
    pub tx: f64,
}

/// `parseNetList(text)`: one entry per real interface, in file order.
pub fn parse_net_list(text: &str) -> Vec<NetCounters> {
    let mut out: Vec<NetCounters> = Vec::new();
    for line in text.split('\n') {
        let Some(i) = line.find(':') else { continue };
        let name = js_trim(&line[..i]);
        if name.is_empty() || SKIP_IF.is_match(name) || out.iter().any(|x| x.name == name) {
            continue;
        }
        let f: Vec<f64> = js_split_ws(js_trim(&line[i + 1..])).into_iter().map(js_to_number).collect();
        if f.len() < 9 {
            continue;
        }
        let z = |x: f64| if x.is_nan() { 0.0 } else { x };
        out.push(NetCounters { name: name.to_string(), rx: z(f[0]), tx: z(f[8]) });
    }
    out
}

/// `netRates(prev, cur, dtMs)`: each interface's bytes / s (0 when new, reset or a bad interval).
pub fn net_rates(prev: &[NetCounters], cur: &[NetCounters], dt_ms: f64) -> Vec<NetCounters> {
    let per = |a: f64, b: f64| if dt_ms > 0.0 && b >= a { js::js_round(((b - a) * 1000.0) / dt_ms) } else { 0.0 };
    cur.iter()
        .map(|d| match prev.iter().find(|x| x.name == d.name) {
            None => NetCounters { name: d.name.clone(), rx: 0.0, tx: 0.0 },
            Some(p) => NetCounters { name: d.name.clone(), rx: per(p.rx, d.rx), tx: per(p.tx, d.tx) },
        })
        .collect()
}

/// `parseWireless(text)`: /proc/net/wireless → (name, signal dBm).
pub fn parse_wireless(text: &str) -> Vec<(String, f64)> {
    let mut out = Vec::new();
    for line in text.split('\n') {
        let Some(i) = line.find(':') else { continue };
        let name = js_trim(&line[..i]);
        let f = js_split_ws(js_trim(&line[i + 1..]));
        if name.is_empty() || f.len() < 3 || name.contains('|') {
            continue;
        }
        let x = js_to_number(f[2].strip_suffix('.').unwrap_or(f[2]));
        if x.is_finite() && !f[2].is_empty() {
            out.push((name.to_string(), x));
        }
    }
    out
}

fn net_counters_value(d: &NetCounters) -> Value {
    json!({"name": d.name, "rx": jn(d.rx), "tx": jn(d.tx)})
}

/// Whole disks only (partitions, loop and ram devices would count the same bytes twice).
static DISK_RE: LazyLock<Regex> =
    LazyLock::new(|| js::js_regex(r"^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$", ""));

/// `parseDiskstats(text)` → total `{read, write}` bytes (whole disks only).
pub fn parse_diskstats(text: &str) -> (f64, f64) {
    let (mut read, mut write) = (0.0, 0.0);
    for line in text.split('\n') {
        let f = js_split_ws(js_trim(line));
        if f.len() < 10 || !DISK_RE.is_match(f[2]) {
            continue;
        }
        read += num_or0(Some(f[5])) * 512.0;
        write += num_or0(Some(f[9])) * 512.0;
    }
    (read, write)
}

/// One whole disk's /proc/diskstats counters (`DiskCounters`).
#[derive(Clone, Debug, PartialEq)]
pub struct DiskCounters {
    pub name: String,
    pub read: f64,
    pub write: f64,
    pub rio: f64,
    pub wio: f64,
}

/// `parseDiskList(text)`: one entry per physical disk (whole disks only: a whole disk's line
/// already counts its partitions; loop / zram / ram / dm are not disks), sorted by name.
pub fn parse_disk_list(text: &str) -> Vec<DiskCounters> {
    let mut out: Vec<DiskCounters> = Vec::new();
    for line in text.split('\n') {
        let f = js_split_ws(js_trim(line));
        if f.len() < 10 || !DISK_RE.is_match(f[2]) || out.iter().any(|d| d.name == f[2]) {
            continue;
        }
        out.push(DiskCounters {
            name: f[2].to_string(),
            read: num_or0(Some(f[5])) * 512.0,
            write: num_or0(Some(f[9])) * 512.0,
            rio: num_or0(Some(f[3])),
            wio: num_or0(Some(f[7])),
        });
    }
    out.sort_by(|a, b| a.name.encode_utf16().cmp(b.name.encode_utf16()));
    out
}

/// `diskKind(name)`: "nvme" (M.2), "mmc", "virtio" or "sata".
pub fn disk_kind(name: &str) -> &'static str {
    static VIRT_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^x?vd", ""));
    if name.starts_with("nvme") {
        "nvme"
    } else if name.starts_with("mmcblk") {
        "mmc"
    } else if VIRT_RE.is_match(name) {
        "virtio"
    } else {
        "sata"
    }
}

/// `diskOfDev(dev)`: a block device → the whole disk it is on (None = not a disk).
pub fn disk_of_dev(dev: &str) -> Option<String> {
    static PART_P_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^(nvme\d+n\d+|mmcblk\d+)p\d+$", ""));
    static PART_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"^((?:sd|hd|vd|xvd)[a-z]+)\d+$", ""));
    let n = dev.strip_prefix("/dev/").unwrap_or(dev);
    if let Some(m) = PART_P_RE.captures(n) {
        return Some(m[1].to_string());
    }
    if let Some(m) = PART_RE.captures(n) {
        return Some(m[1].to_string());
    }
    DISK_RE.is_match(n).then(|| n.to_string())
}

/// `diskMount(text, disk)`: "/" when the disk holds the root file system, else its shortest mount
/// point ('' = nothing on it mounted). `\ooo` escapes in /proc/mounts are decoded.
pub fn disk_mount(text: &str, disk: &str) -> String {
    static ESC_RE: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"\\([0-7]{3})", "g"));
    let u16len = |s: &str| s.encode_utf16().count();
    let mut best = String::new();
    for line in text.split('\n') {
        let f: Vec<&str> = line.split(' ').collect();
        if f.len() < 2 || !f[0].starts_with("/dev/") || disk_of_dev(f[0]).as_deref() != Some(disk) {
            continue;
        }
        let mp = ESC_RE
            .replace_all(f[1], |c: &regex::Captures| {
                u32::from_str_radix(&c[1], 8).ok().and_then(char::from_u32).map(String::from).unwrap_or_default()
            })
            .into_owned();
        if mp == "/" {
            return mp;
        }
        if best.is_empty()
            || u16len(&mp) < u16len(&best)
            || (u16len(&mp) == u16len(&best) && mp.encode_utf16().lt(best.encode_utf16()))
        {
            best = mp;
        }
    }
    best
}

/// One disk's rates between two samples (`DiskRate`).
#[derive(Clone, Debug, PartialEq)]
pub struct DiskRate {
    pub name: String,
    pub read: f64,
    pub write: f64,
    pub rops: f64,
    pub wops: f64,
}

/// `diskRates(prev, cur, dtMs)`: per-disk bytes / s and operations / s. A counter of 0 is real
/// here; a disk missing from `prev`, a counter that went backwards or a bad interval gives 0.
pub fn disk_rates(prev: &[DiskCounters], cur: &[DiskCounters], dt_ms: f64) -> Vec<DiskRate> {
    let per = |a: f64, b: f64| if dt_ms > 0.0 && b >= a { js::js_round(((b - a) * 1000.0) / dt_ms) } else { 0.0 };
    cur.iter()
        .map(|d| match prev.iter().find(|x| x.name == d.name) {
            None => DiskRate { name: d.name.clone(), read: 0.0, write: 0.0, rops: 0.0, wops: 0.0 },
            Some(p) => DiskRate {
                name: d.name.clone(),
                read: per(p.read, d.read),
                write: per(p.write, d.write),
                rops: per(p.rio, d.rio),
                wops: per(p.wio, d.wio),
            },
        })
        .collect()
}

fn disk_counters_value(d: &DiskCounters) -> Value {
    json!({"name": d.name, "read": jn(d.read), "write": jn(d.write), "rio": jn(d.rio), "wio": jn(d.wio)})
}

/// `rate(prev, cur, dtMs)` (per second, rounded, never negative).
pub fn rate(prev: f64, cur: f64, dt_ms: f64) -> f64 {
    let falsy = |x: f64| x == 0.0 || x.is_nan();
    if falsy(prev) || falsy(cur) || dt_ms.is_nan() || dt_ms <= 0.0 {
        return 0.0;
    }
    js_max(0.0, js::js_round(((cur - prev) * 1000.0) / dt_ms))
}

// ------------------------------------------------------------------------------ processes

/// `parsePidStat(text)`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PidStat {
    pub pid: i64,
    pub comm: String,
    pub state: String,
    pub ppid: i64,
    pub ticks: f64,
    pub start: f64,
    /// resident set, in pages (field 24)
    pub rss: f64,
}

/// /proc/<pid>/stat → `{pid, comm, state, ppid, ticks, start}` (ticks = utime + stime, start in
/// jiffies after boot). The comm may contain spaces and parentheses: it ends at the LAST ')'.
pub fn parse_pid_stat(text: &str) -> Option<PidStat> {
    let a = text.find('(')?;
    let b = text.rfind(')')?;
    if b < a {
        return None;
    }
    let pid = js_to_number(js_trim(&text[..a]));
    // s.slice(b + 2): skip the one character after ')'
    let rest = text[b + 1..].chars().next().map(|c| &text[b + 1 + c.len_utf8()..]).unwrap_or("");
    let f: Vec<&str> = rest.split(' ').collect(); // f[0] = state (field 3)
    if !pid.is_finite() || f.len() < 20 {
        return None;
    }
    Some(PidStat {
        pid: pid as i64,
        comm: text[a + 1..b].to_string(),
        state: f[0].to_string(),
        ppid: num_or0(Some(f[1])) as i64,
        ticks: num_or0(Some(f[11])) + num_or0(Some(f[12])),
        start: num_or0(Some(f[19])),
        rss: num_or0(f.get(21).copied()),
    })
}

/// Bytes per memory page (as USER_HZ = 100: 4 KiB on every mainstream Linux build).
pub const PAGE_BYTES: f64 = 4096.0;

/// One of the processes holding the most RAM (`MemTop`): resident set in bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct MemTop {
    pub pid: i64,
    pub name: String,
    pub rss: f64,
}

impl MemTop {
    pub fn to_value(&self) -> Value {
        json!({"pid": self.pid, "name": self.name, "rss": jn(self.rss)})
    }
}

/// `memTopRows(procs, n)`: the n processes with the biggest resident set (ties: lower pid first).
/// `procs` = (pid, comm, rss pages).
pub fn mem_top_rows(procs: &[(i64, &str, f64)], n: usize) -> Vec<MemTop> {
    let mut v: Vec<&(i64, &str, f64)> = procs.iter().filter(|p| p.2 > 0.0).collect();
    v.sort_by(|a, b| {
        let d = b.2 - a.2;
        if d != 0.0 && !d.is_nan() {
            return if d > 0.0 { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Less };
        }
        a.0.cmp(&b.0)
    });
    v.into_iter().take(n).map(|p| MemTop { pid: p.0, name: proc_name(p.1), rss: p.2 * PAGE_BYTES }).collect()
}

/// `procName(comm)`: first word only ("npm test" → "npm"), thread-name suffixes dropped
/// ("node-MainThread" → "node"), safe characters, at most 15.
pub fn proc_name(comm: &str) -> String {
    let first = js_split_ws(js_trim(comm)).into_iter().next().unwrap_or("");
    let first = first.strip_suffix("-MainThread").unwrap_or(first);
    let n: String = first
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '@' | ':' | '-'))
        .take(15)
        .collect();
    if n.is_empty() {
        "?".into()
    } else {
        n
    }
}

/// Process names highlighted as dev tooling / test runners even outside Claude Code.
pub const RUNNER_NAMES: &[&str] = &[
    "node",
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "deno",
    "bun",
    "flutter",
    "dart",
    "flutter_tester",
    "chromium",
    "chrome",
    "headless_shell",
    "pytest",
    "jest",
    "vitest",
    "playwright",
    "cargo",
    "rustc",
    "go",
    "gradle",
    "java",
    "python",
    "python3",
    "tsc",
    "esbuild",
];

static TEST_RE: LazyLock<Regex> = LazyLock::new(|| {
    js::js_regex(r"(^|[\s/_-])(test|tests|jest|vitest|mocha|pytest|playwright|flutter_tester)(\b|_|$)", "i")
});

/// `looksLikeTest(comm)`: a kernel comm / title that looks like a test run.
pub fn looks_like_test(comm: &str) -> bool {
    TEST_RE.is_match(comm)
}

static CLAUDE_CMD_RE: LazyLock<Regex> =
    LazyLock::new(|| js::js_regex(r"claude-code|@anthropic-ai[\\/]claude|[\\/]claude(\.m?js)?(\s|$)", ""));

/// `isClaudeProc(comm, cmdline)`: native "claude", or node running the claude-code package.
pub fn is_claude_proc(comm: &str, cmdline: &str) -> bool {
    let n = proc_name(comm);
    n == "claude" || (n == "node" && CLAUDE_CMD_RE.is_match(cmdline))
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
/// - claude: Claude Code itself (root = its pid)
/// - agent: a descendant of Claude Code; shell = the ancestor that is a direct child of Claude
///   Code, i.e. one tool call
/// - runner: a known dev / test tool name outside Claude Code
///
/// test = this process or an ancestor up to the shell looks like a test run.
pub fn classify_procs(procs: &[ProcInfo]) -> IndexMap<i64, ProcTag> {
    let by_pid: HashMap<i64, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut out = IndexMap::new();
    for p in procs {
        if p.claude {
            out.insert(p.pid, ProcTag { role: "claude".into(), root: p.pid, shell: 0, test: false });
            continue;
        }
        let mut test = looks_like_test(&p.comm);
        let (mut cur, mut child, mut root) = (p, p, 0);
        for _ in 0..64 {
            let Some(&par) = by_pid.get(&cur.ppid) else { break };
            if par.pid == cur.pid {
                break;
            }
            if par.claude {
                root = par.pid;
                child = cur;
                break;
            }
            if !test && looks_like_test(&par.comm) {
                test = true;
            }
            cur = par;
        }
        let tag = if root != 0 {
            ProcTag { role: "agent".into(), root, shell: child.pid, test }
        } else {
            let role = if RUNNER_NAMES.contains(&proc_name(&p.comm).as_str()) { "runner" } else { "" };
            ProcTag { role: role.into(), root: 0, shell: 0, test }
        };
        out.insert(p.pid, tag);
    }
    out
}

/// Shell / test stations: an agent there is running a Bash command right now.
const BASH_STATIONS: &[&str] = &["flask", "centrifuge", "rocket"];

/// `cmdMatches(summary, cmd)`: does a shell command line (server-side only) run what the lab
/// shows as the agent's summary? Every word of the summary must appear as a word.
pub fn cmd_matches(summary: &str, cmd: &str) -> bool {
    let word_ok = |w: &str| {
        !w.is_empty() && w.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '.' | '+' | '-'))
    };
    let words: Vec<&str> = js_split_ws(summary).into_iter().filter(|w| word_ok(w)).collect();
    if words.is_empty() || cmd.is_empty() {
        return false;
    }
    let c: String = format!(" {} ", cmd.replace(['"', '\'', '(', ')'], " "));
    // new RegExp(`[\s/]${w}[\s;&|]`) with w a literal ([\w:.+-] only)
    words.iter().all(|w| {
        c.match_indices(w).any(|(i, _)| {
            let before = c[..i].chars().next_back();
            let after = c[i + w.len()..].chars().next();
            before.is_some_and(|b| is_js_ws(b) || b == '/')
                && after.is_some_and(|a| is_js_ws(a) || matches!(a, ';' | '&' | '|'))
        })
    })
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

fn agent_key(sid: &str, aid: &str) -> String {
    format!("{sid}\u{0}{aid}")
}

/// `linkShells(shells, agents, {sidRoot, sticky, before = 2000, after = 5000})` → shell pid → link.
/// `sticky` is updated in place.
///
/// Ties tool-call shells (direct children of Claude Code) to the working agent whose current Bash
/// activity began closest to the shell's start, in the session that belongs to that Claude Code
/// process when known. Parallel agents are told apart by the command head (see [`cmd_matches`]).
pub fn link_shells(
    shells: &[Shell],
    agents: &[crate::sources::LabAgent],
    sid_root: &IndexMap<String, i64>,
    sticky: &mut IndexMap<i64, StickyLink>,
    before: f64,
    after: f64,
) -> IndexMap<i64, Link> {
    let mut out: IndexMap<i64, Link> = IndexMap::new();
    // An agent is "taken" only by the tool call it is in right now.
    let mut taken: IndexSet<String> = IndexSet::new();
    let since_of: HashMap<String, f64> = agents.iter().map(|a| (agent_key(&a.sid, &a.aid), a.since)).collect();
    for s in shells {
        let Some(st) = sticky.get(&s.shell) else { continue };
        out.insert(s.shell, Link { sid: st.sid.clone(), aid: st.aid.clone() });
        let k = agent_key(&st.sid, &st.aid);
        if since_of.get(&k).is_some_and(|x| *x == st.at) {
            taken.insert(k);
        }
    }
    struct Pair {
        s: usize,
        a: usize,
        d: f64,
        m: u8,
    }
    let mut pairs: Vec<Pair> = Vec::new();
    let mut cands: IndexMap<i64, Vec<(usize, u8)>> = IndexMap::new(); // shell pid → (agent, m)
    for (si, s) in shells.iter().enumerate() {
        if out.contains_key(&s.shell) {
            continue;
        }
        for (ai, a) in agents.iter().enumerate() {
            if a.status == "done" || a.status == "idle" {
                continue;
            }
            if a.tool != "Bash" && !BASH_STATIONS.contains(&a.station.as_str()) {
                continue;
            }
            let r = sid_root.get(&a.sid).copied().unwrap_or(0);
            if r != 0 && s.root != 0 && r != s.root {
                continue;
            }
            let dt = s.start_ms - a.since;
            if dt < -before || dt > after {
                continue;
            }
            let m = if cmd_matches(&a.summary, &s.cmd) { 0 } else { 1 };
            pairs.push(Pair { s: si, a: ai, d: dt.abs(), m });
            cands.entry(s.shell).or_default().push((ai, m));
        }
    }
    let mut put =
        |out: &mut IndexMap<i64, Link>, taken: &mut IndexSet<String>, s: &Shell, a: &crate::sources::LabAgent| {
            out.insert(s.shell, Link { sid: a.sid.clone(), aid: a.aid.clone() });
            sticky.insert(s.shell, StickyLink { sid: a.sid.clone(), aid: a.aid.clone(), at: a.since });
            taken.insert(agent_key(&a.sid, &a.aid));
        };
    // one shell per agent first (this is what tells parallel agents apart) ...
    pairs.sort_by(|p, q| p.m.cmp(&q.m).then_with(|| p.d.partial_cmp(&q.d).unwrap_or(std::cmp::Ordering::Equal)));
    for p in &pairs {
        let (s, a) = (&shells[p.s], &agents[p.a]);
        if !out.contains_key(&s.shell) && !taken.contains(&agent_key(&a.sid, &a.aid)) {
            put(&mut out, &mut taken, s, a);
        }
    }
    // ... then parallel calls of one agent: a leftover shell goes to its agent when no other
    // agent could have started it, or when exactly one candidate runs this command head.
    for s in shells {
        if out.contains_key(&s.shell) {
            continue;
        }
        let Some(c) = cands.get(&s.shell) else { continue };
        let ids: IndexSet<String> = c.iter().map(|(ai, _)| agent_key(&agents[*ai].sid, &agents[*ai].aid)).collect();
        let hit: Vec<usize> = c.iter().filter(|(_, m)| *m == 0).map(|(ai, _)| *ai).collect();
        if ids.len() == 1 {
            put(&mut out, &mut taken, s, &agents[c[0].0]);
        } else if hit.len() == 1 {
            put(&mut out, &mut taken, s, &agents[hit[0]]);
        }
    }
    // forget shells that are gone
    let alive: IndexSet<i64> = shells.iter().map(|s| s.shell).collect();
    sticky.retain(|k, _| alive.contains(k));
    out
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

impl ProcRow {
    /// The wire shape (JS numbers).
    pub fn to_value(&self) -> Value {
        json!({
            "pid": self.pid, "name": self.name, "cpu": jn(self.cpu), "role": self.role, "test": self.test,
            "link": self.link.as_ref().map(|l| json!({"sid": l.sid, "aid": l.aid})),
        })
    }
}

/// `b.cpu - a.cpu || a.pid - b.pid`
fn by_cpu_desc(a: &ProcRow, b: &ProcRow) -> std::cmp::Ordering {
    let d = b.cpu - a.cpu;
    if d != 0.0 && !d.is_nan() {
        return if d > 0.0 { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Less };
    }
    a.pid.cmp(&b.pid)
}

/// `pickProcs(rows, {top = 14, max = 24, minAgentCpu = 0.5})`: the busiest `top`, plus Claude
/// Code related ones that are busy or linked, at most `max`.
pub fn pick_procs(rows: &[ProcRow], top: usize, max: usize, min_agent_cpu: f64) -> Vec<ProcRow> {
    let mut sorted: Vec<ProcRow> = rows.to_vec();
    sorted.sort_by(by_cpu_desc);
    let mut out: Vec<ProcRow> = sorted.iter().take(top).cloned().collect();
    let mut in_out: IndexSet<i64> = out.iter().map(|r| r.pid).collect();
    for r in &sorted {
        if out.len() >= max {
            break;
        }
        if in_out.contains(&r.pid) {
            continue;
        }
        if r.link.is_some() || r.role == "claude" || (r.role == "agent" && r.cpu >= min_agent_cpu) {
            out.push(r.clone());
            in_out.insert(r.pid);
        }
    }
    out.sort_by(by_cpu_desc);
    out
}

// ------------------------------------------------------------------------------ GPU (nvtop view)

/// sysfs text values of one DRM card (`GpuFiles`; None = missing file). `hwmon` = file name → text.
#[derive(Clone, Debug, Default)]
pub struct GpuFiles {
    pub busy: Option<String>,
    pub vram_used: Option<String>,
    pub vram_total: Option<String>,
    pub mem_busy: Option<String>,
    pub gtt_used: Option<String>,
    pub gtt_total: Option<String>,
    pub vcn: Option<String>,
    pub sclk: Option<String>,
    pub mclk: Option<String>,
    pub uevent: Option<String>,
    pub model: Option<String>,
    pub hwmon: Option<HashMap<String, String>>,
}

/// `HWMON_FILES`: the hwmon files a card's sampler reads.
pub const HWMON_FILES: [&str; 17] = [
    "temp1_input",
    "temp1_label",
    "temp2_input",
    "temp2_label",
    "temp3_input",
    "temp3_label",
    "power1_average",
    "power1_input",
    "power1_cap",
    "fan1_input",
    "fan1_max",
    "pwm1",
    "pwm1_max",
    "freq1_input",
    "freq1_label",
    "freq2_input",
    "freq2_label",
];

fn driver_vendor(d: &str) -> Option<&'static str> {
    match d {
        "amdgpu" | "radeon" => Some("amd"),
        "i915" | "xe" => Some("intel"),
        "nvidia" | "nouveau" => Some("nvidia"),
        _ => None,
    }
}

fn pci_vendor(v: &str) -> &'static str {
    match v {
        "1002" => "AMD",
        "10de" => "NVIDIA",
        "8086" => "Intel",
        _ => "",
    }
}

/// `sysNum(v)`: trimmed, non-empty and finite, else None.
fn sys_num(v: Option<&str>) -> Option<f64> {
    let t = js_trim(v.unwrap_or(""));
    let x = js_to_number(t);
    (!t.is_empty() && x.is_finite()).then_some(x)
}

fn r1(x: f64) -> f64 {
    js::js_round(x * 10.0) / 10.0
}

fn ov(x: Option<f64>) -> Value {
    x.map(jn).unwrap_or(Value::Null)
}

/// `parseUevent(text)` → (driver, slot, vendor, device).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Uevent {
    pub driver: String,
    pub slot: String,
    pub vendor: String,
    pub device: String,
}

pub fn parse_uevent(text: &str) -> Uevent {
    let mut o = Uevent::default();
    for line in text.split('\n') {
        let Some(i) = line.find('=') else { continue };
        if i == 0 {
            continue;
        }
        let (k, v) = (js_trim(&line[..i]), js_trim(&line[i + 1..]));
        match k {
            "DRIVER" => o.driver = v.to_string(),
            "PCI_SLOT_NAME" => o.slot = v.to_lowercase(),
            "PCI_ID" => {
                if let Some(j) = v.find(':') {
                    if j > 0 {
                        o.vendor = v[..j].to_lowercase();
                        o.device = v[j + 1..].to_lowercase();
                    }
                }
            }
            _ => {}
        }
    }
    o
}

static DPM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*[0-9]+:\s*([0-9]+)\s*[Mm][Hh][Zz]\s*(\*)?").unwrap());

/// `parseDpm(text)` → (cur, max) MHz.
pub fn parse_dpm(text: &str) -> Option<(Option<f64>, f64)> {
    let (mut cur, mut max) = (None, None::<f64>);
    for line in text.split('\n') {
        let Some(m) = DPM_RE.captures(line) else { continue };
        let v = js_to_number(&m[1]);
        if max.is_none_or(|x| v > x) {
            max = Some(v);
        }
        if m.get(2).is_some() && cur.is_none() {
            cur = Some(v);
        }
    }
    max.map(|x| (cur, x))
}

static HEX4_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9a-f]{4}$").unwrap());
static BRACKET_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[([^\]]+)\]").unwrap());

/// `pciName(text, vendor, device)`: the marketing name from pci.ids text.
pub fn pci_name(text: &str, vendor: &str, device: &str) -> Option<String> {
    let (v, d) = (vendor.to_lowercase(), device.to_lowercase());
    if !HEX4_RE.is_match(&v) || !HEX4_RE.is_match(&d) {
        return None;
    }
    let mut in_v = false;
    for line in text.split('\n') {
        let b = line.as_bytes();
        if b.is_empty() || b[0] == b'#' {
            continue;
        }
        let sep = |i: usize| matches!(b.get(i), Some(b' ') | Some(b'\t'));
        if b[0] != b'\t' {
            if in_v {
                break;
            }
            in_v = line.get(0..4).is_some_and(|x| x.to_lowercase() == v) && sep(4);
            continue;
        }
        if !in_v || b.get(1) == Some(&b'\t') {
            continue;
        }
        if line.get(1..5).is_some_and(|x| x.to_lowercase() == d) && sep(5) {
            let name = js_trim(line.get(6..).unwrap_or(""));
            let core = match BRACKET_RE.captures(name) {
                Some(m) => js_trim(m.get(1).unwrap().as_str()).to_string(),
                None => name.to_string(),
            };
            if core.is_empty() {
                return None;
            }
            let pre = pci_vendor(&v);
            return Some(if !pre.is_empty() && !core.starts_with(pre) { format!("{pre} {core}") } else { core });
        }
    }
    None
}

/// `parseGpu(name, files)`: a DRM card (None without gpu_busy_percent / mem_info_vram_total).
pub fn parse_gpu(name: &str, f: &GpuFiles) -> Option<Value> {
    let busy = sys_num(f.busy.as_deref());
    let vram_total = sys_num(f.vram_total.as_deref());
    if busy.is_none() && vram_total.is_none() {
        return None;
    }
    let empty = HashMap::new();
    let hw = f.hwmon.as_ref().unwrap_or(&empty);
    let h = |k: &str| sys_num(hw.get(k).map(|s| s.as_str()));
    let label = |k: &str| js_trim(hw.get(k).map(|s| s.as_str()).unwrap_or("")).to_lowercase();
    let (mut temp, mut temp_hot, mut temp_mem) = (None, None, None);
    for i in 1..=3 {
        let Some(v) = h(&format!("temp{i}_input")) else { continue };
        let c = r1(v / 1000.0);
        let lab = label(&format!("temp{i}_label"));
        if lab == "junction" || lab == "hotspot" {
            temp_hot = temp_hot.or(Some(c));
        } else if lab == "mem" || lab == "memory" {
            temp_mem = temp_mem.or(Some(c));
        } else if temp.is_none() {
            temp = Some(c);
        }
    }
    let pw = h("power1_average").or_else(|| h("power1_input"));
    let cap = h("power1_cap");
    let pwm = h("pwm1");
    let pwm_max = h("pwm1_max").unwrap_or(255.0);
    let (mut sclk_hz, mut mclk_hz) = (None, None);
    for i in 1..=2 {
        let lab = label(&format!("freq{i}_label"));
        let v = h(&format!("freq{i}_input"));
        if lab == "sclk" && sclk_hz.is_none() {
            sclk_hz = v;
        } else if lab == "mclk" && mclk_hz.is_none() {
            mclk_hz = v;
        }
    }
    let ds = parse_dpm(f.sclk.as_deref().unwrap_or(""));
    let dm = parse_dpm(f.mclk.as_deref().unwrap_or(""));
    let vcn = sys_num(f.vcn.as_deref());
    let model = js_trim(f.model.as_deref().unwrap_or(""));
    let clk = |hz: Option<f64>, d: Option<(Option<f64>, f64)>| match hz {
        Some(x) => Some(js::js_round(x / 1e6)),
        None => d.and_then(|d| d.0),
    };
    let fan_pct = match pwm {
        Some(p) if pwm_max > 0.0 => Some(js::js_round((p / pwm_max) * 100.0)),
        _ => None,
    };
    let vendor = driver_vendor(&parse_uevent(f.uevent.as_deref().unwrap_or("")).driver);
    Some(json!({
        "name": name, "busy": ov(busy), "vramUsed": ov(sys_num(f.vram_used.as_deref())), "vramTotal": ov(vram_total),
        "vendor": vendor, "model": if model.is_empty() { Value::Null } else { json!(model) },
        "memBusy": ov(sys_num(f.mem_busy.as_deref())), "gttUsed": ov(sys_num(f.gtt_used.as_deref())), "gttTotal": ov(sys_num(f.gtt_total.as_deref())),
        "sclk": ov(clk(sclk_hz, ds)), "sclkMax": ov(ds.map(|d| d.1)),
        "mclk": ov(clk(mclk_hz, dm)), "mclkMax": ov(dm.map(|d| d.1)),
        "enc": ov(vcn), "dec": ov(vcn), "encShared": vcn.is_some(),
        "temp": ov(temp), "tempHot": ov(temp_hot), "tempMem": ov(temp_mem),
        "power": ov(pw.map(|x| r1(x / 1e6))), "powerCap": ov(cap.map(|x| r1(x / 1e6))),
        "fan": ov(h("fan1_input")), "fanMax": ov(h("fan1_max")), "fanPct": ov(fan_pct),
        "procs": [],
    }))
}

/// `parseFdinfo(text)`: one DRM client (an open GPU file).
#[derive(Clone, Debug, PartialEq)]
pub struct DrmClient {
    pub driver: String,
    pub pdev: String,
    pub client: String,
    pub vram: Option<f64>,
    pub gtt: Option<f64>,
    pub gpu_ns: Option<f64>,
    pub media_ns: Option<f64>,
}

impl DrmClient {
    pub fn to_value(&self) -> Value {
        json!({"driver": self.driver, "pdev": self.pdev, "client": self.client, "vram": ov(self.vram), "gtt": ov(self.gtt), "gpuNs": ov(self.gpu_ns), "mediaNs": ov(self.media_ns)})
    }
}

const MEDIA_ENGINES: [&str; 9] = ["enc", "dec", "vcn", "jpeg", "video", "vce", "uvd", "vcs", "vecs"];
const COPY_ENGINES: [&str; 4] = ["sdma", "dma", "copy", "bcs"];
static SIZE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]+)\s*(B|KiB|MiB|GiB)?$").unwrap());
static NS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]+)\s*ns$").unwrap());

pub fn parse_fdinfo(text: &str) -> Option<DrmClient> {
    let mut kv: IndexMap<&str, &str> = IndexMap::new();
    for line in text.split('\n') {
        let Some(i) = line.find(':') else { continue };
        if i == 0 {
            continue;
        }
        let k = js_trim(&line[..i]);
        kv.entry(k).or_insert_with(|| js_trim(&line[i + 1..]));
    }
    let client = kv.get("drm-client-id").filter(|c| !c.is_empty())?.to_string();
    let size = |k: &str| -> Option<f64> {
        let m = SIZE_RE.captures(kv.get(k)?)?;
        let mult = match m.get(2).map(|x| x.as_str()) {
            Some("KiB") => 1024.0,
            Some("MiB") => 1048576.0,
            Some("GiB") => 1073741824.0,
            _ => 1.0,
        };
        Some(js_to_number(&m[1]) * mult)
    };
    let (mut gpu_ns, mut media_ns) = (None::<f64>, None::<f64>);
    for (k, v) in &kv {
        let Some(eng) = k.strip_prefix("drm-engine-") else { continue };
        if eng.starts_with("capacity-") {
            continue;
        }
        let Some(m) = NS_RE.captures(v) else { continue };
        let ns = js_to_number(&m[1]);
        if MEDIA_ENGINES.iter().any(|p| eng.starts_with(p)) {
            media_ns = Some(media_ns.unwrap_or(0.0) + ns);
        } else if !COPY_ENGINES.iter().any(|p| eng.starts_with(p)) {
            gpu_ns = Some(gpu_ns.unwrap_or(0.0) + ns);
        }
    }
    Some(DrmClient {
        driver: kv.get("drm-driver").map(|s| s.to_string()).unwrap_or_default(),
        pdev: kv.get("drm-pdev").map(|s| s.to_lowercase()).unwrap_or_default(),
        client,
        vram: size("drm-memory-vram").or_else(|| size("drm-resident-vram")).or_else(|| size("drm-total-vram")),
        gtt: size("drm-memory-gtt").or_else(|| size("drm-resident-gtt")).or_else(|| size("drm-total-gtt")),
        gpu_ns,
        media_ns,
    })
}

/// `GpuClient`: a deduplicated DRM client of one process on one card + its previous engine times.
#[derive(Clone, Debug)]
pub struct GpuClient {
    pub card: String,
    pub pid: i64,
    pub name: String,
    pub vram: Option<f64>,
    pub gtt: Option<f64>,
    pub gpu_ns: Option<f64>,
    pub media_ns: Option<f64>,
    /// (gpuNs, mediaNs, at)
    pub prev: Option<(Option<f64>, Option<f64>, f64)>,
}

/// One `gpuProcRows()` row.
#[derive(Clone, Debug, PartialEq)]
pub struct GpuProcRow {
    pub card: String,
    pub pid: i64,
    pub name: String,
    pub vram: Option<f64>,
    pub gtt: Option<f64>,
    pub gpu: Option<f64>,
    pub media: Option<f64>,
}

impl GpuProcRow {
    /// `{pid, name, vram, gtt, gpu, media}` (what browsers get).
    pub fn to_proc(&self) -> Value {
        json!({"pid": self.pid, "name": self.name, "vram": ov(self.vram), "gtt": ov(self.gtt), "gpu": ov(self.gpu), "media": ov(self.media)})
    }
    pub fn to_value(&self) -> Value {
        json!({"card": self.card, "pid": self.pid, "name": self.name, "vram": ov(self.vram), "gtt": ov(self.gtt), "gpu": ov(self.gpu), "media": ov(self.media)})
    }
}

fn opt_desc(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    b.unwrap_or(-1.0).partial_cmp(&a.unwrap_or(-1.0)).unwrap_or(std::cmp::Ordering::Equal)
}

/// `gpuProcRows(clients, now, max)`.
pub fn gpu_proc_rows(clients: &[GpuClient], now: f64, max: usize) -> Vec<GpuProcRow> {
    let add = |a: Option<f64>, b: Option<f64>| match b {
        None => a,
        Some(b) => Some(a.unwrap_or(0.0) + b),
    };
    let mut by: IndexMap<(String, i64), GpuProcRow> = IndexMap::new();
    for c in clients {
        let (g, m) = match c.prev {
            Some((pg, pm, at)) => {
                let dt_ns = (now - at) * 1e6;
                let pct = |cur: Option<f64>, old: Option<f64>| match (cur, old) {
                    (Some(cur), Some(old)) if dt_ns > 0.0 && cur >= old => Some(((cur - old) / dt_ns) * 100.0),
                    _ => None,
                };
                (pct(c.gpu_ns, pg), pct(c.media_ns, pm))
            }
            None => (None, None),
        };
        let r = by.entry((c.card.clone(), c.pid)).or_insert_with(|| GpuProcRow {
            card: c.card.clone(),
            pid: c.pid,
            name: c.name.clone(),
            vram: None,
            gtt: None,
            gpu: None,
            media: None,
        });
        r.vram = add(r.vram, c.vram);
        r.gtt = add(r.gtt, c.gtt);
        r.gpu = add(r.gpu, g);
        r.media = add(r.media, m);
    }
    let mut rows: Vec<GpuProcRow> = by
        .into_values()
        .map(|mut r| {
            r.gpu = r.gpu.map(|x| r1(x.min(100.0)));
            r.media = r.media.map(|x| r1(x.min(100.0)));
            r
        })
        .collect();
    rows.sort_by(|a, b| opt_desc(a.gpu, b.gpu).then(opt_desc(a.vram, b.vram)).then(a.pid.cmp(&b.pid)));
    let mut per: HashMap<String, usize> = HashMap::new();
    rows.retain(|r| {
        let n = per.entry(r.card.clone()).or_insert(0);
        *n += 1;
        *n <= max
    });
    rows
}

pub const NVIDIA_QUERY: &str = "index,name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,clocks.gr,clocks.mem,clocks.max.gr,clocks.max.mem,pci.bus_id";
pub const NVIDIA_MEDIA: &str = ",utilization.encoder,utilization.decoder";
pub const NVIDIA_APPS: &str = "pid,process_name,used_memory,gpu_bus_id";

/// `nvidiaGpus(smi, apps, max)`: NVIDIA GPUs from nvidia-smi CSV output.
pub fn nvidia_gpus(smi: &str, apps: &str, max: usize) -> Vec<Value> {
    const MIB: f64 = 1048576.0;
    let mut procs: IndexMap<String, Vec<(i64, String, Option<f64>)>> = IndexMap::new();
    for line in apps.split('\n') {
        let f: Vec<&str> = line.split(',').map(js_trim).collect();
        if f.len() < 4 {
            continue;
        }
        let Some(pid) = sys_num(Some(f[0])) else { continue };
        if pid.fract() != 0.0 || pid <= 0.0 {
            continue;
        }
        let mem = sys_num(Some(f[2]));
        let base = f[1].rsplit('/').next().unwrap_or("");
        let name = if base.is_empty() { f[1] } else { base };
        procs.entry(f[3].to_lowercase()).or_default().push((pid as i64, name.to_string(), mem.map(|m| m * MIB)));
    }
    let mut out = Vec::new();
    for line in smi.split('\n') {
        let f: Vec<&str> = line.split(',').map(js_trim).collect();
        if f.len() < 15 {
            continue;
        }
        let n = |i: usize| f.get(i).and_then(|x| sys_num(Some(x)));
        let (busy, used, total) = (n(2), n(4), n(5));
        if busy.is_none() && total.is_none() {
            continue;
        }
        let mut list = procs.get(&f[14].to_lowercase()).cloned().unwrap_or_default();
        list.sort_by(|a, b| opt_desc(a.2, b.2).then(a.0.cmp(&b.0)));
        list.truncate(max);
        let plist: Vec<Value> = list
            .iter()
            .map(|(pid, name, vram)| json!({"pid": pid, "name": name, "vram": ov(*vram), "gtt": null, "gpu": null, "media": null}))
            .collect();
        out.push(json!({
            "name": format!("nvidia{}", f[0]), "busy": ov(busy), "vramUsed": ov(used.map(|x| x * MIB)), "vramTotal": ov(total.map(|x| x * MIB)),
            "vendor": "nvidia", "model": if f[1].is_empty() { Value::Null } else { json!(f[1]) },
            "memBusy": ov(n(3)), "gttUsed": null, "gttTotal": null,
            "sclk": ov(n(10)), "sclkMax": ov(n(12)), "mclk": ov(n(11)), "mclkMax": ov(n(13)),
            "enc": ov(n(15)), "dec": ov(n(16)), "encShared": false,
            "temp": ov(n(6)), "tempHot": null, "tempMem": null,
            "power": ov(n(7).map(r1)), "powerCap": ov(n(8).map(r1)),
            "fan": null, "fanMax": null, "fanPct": ov(n(9)),
            "procs": plist,
        }));
    }
    out
}

// ------------------------------------------------------------------------------ parity

/// Corpus `GpuFiles` object → [`GpuFiles`] (null / missing = None).
fn gpu_files(o: &Value) -> GpuFiles {
    let g = |k: &str| o.get(k).filter(|v| !v.is_null()).map(js::js_string);
    let hwmon = o.get("hwmon").and_then(|h| h.as_object()).map(|m| {
        m.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), js::js_string(v))).collect::<HashMap<_, _>>()
    });
    GpuFiles {
        busy: g("busy"),
        vram_used: g("vramUsed"),
        vram_total: g("vramTotal"),
        mem_busy: g("memBusy"),
        gtt_used: g("gttUsed"),
        gtt_total: g("gttTotal"),
        vcn: g("vcn"),
        sclk: g("sclk"),
        mclk: g("mclk"),
        uevent: g("uevent"),
        model: g("model"),
        hwmon,
    }
}

/// L1 parity entry point for the sysparse corpus: `f` = the JS function name, `input` = its
/// argument array (Maps as `[key, value]` entry arrays). Returns the JS result as JSON (Maps as
/// entry arrays; `linkShells` → `{out, sticky}`). None = not a sysparse function.
pub fn parity_call(f: &str, input: &Value) -> Option<Value> {
    let arg = |i: usize| input.get(i).unwrap_or(&Value::Null);
    let text = |i: usize| if js::truthy(Some(arg(i))) { js::js_string(arg(i)) } else { String::new() };
    let numv = |v: &Value| -> f64 {
        match v {
            Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
            Value::Null => f64::NAN,
            v => js_to_number(&js::js_string(v)),
        }
    };
    let cpus = |v: &Value| -> Vec<CpuTimes> {
        v.as_array()
            .map(|a| {
                a.iter()
                    .map(|c| CpuTimes { id: js::js_string(&c["id"]), total: numv(&c["total"]), idle: numv(&c["idle"]) })
                    .collect()
            })
            .unwrap_or_default()
    };
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    Some(match f {
        "parseProcStat" => {
            let p = parse_proc_stat(&text(0));
            json!({
                "cpus": p.cpus.iter().map(|c| json!({"id": c.id, "total": jn(c.total), "idle": jn(c.idle)})).collect::<Vec<_>>(),
                "btime": jn(p.btime),
            })
        }
        "cpuPercents" => {
            let p = cpu_percents(&cpus(arg(0)), &cpus(arg(1)));
            json!({"total": jn(p.total), "cores": p.cores.into_iter().map(jn).collect::<Vec<_>>()})
        }
        "parseMeminfo" => parse_meminfo(&text(0)).to_value(),
        "parseLoadavg" => parse_loadavg(&text(0)).map(|l| json!([jn(l[0]), jn(l[1]), jn(l[2])])).unwrap_or(Value::Null),
        "parseNetDev" => {
            let (rx, tx) = parse_net_dev(&text(0));
            json!({"rx": jn(rx), "tx": jn(tx)})
        }
        "parseDiskstats" => {
            let (r, w) = parse_diskstats(&text(0));
            json!({"read": jn(r), "write": jn(w)})
        }
        "parseDiskList" => Value::Array(parse_disk_list(&text(0)).iter().map(disk_counters_value).collect()),
        "diskKind" => json!(disk_kind(&text(0))),
        "diskOfDev" => disk_of_dev(&text(0)).map(Value::String).unwrap_or(Value::Null),
        "diskMount" => json!(disk_mount(&text(0), &text(1))),
        "diskRates" => {
            let list = |v: &Value| -> Vec<DiskCounters> {
                v.as_array()
                    .map(|a| {
                        a.iter()
                            .map(|d| DiskCounters {
                                name: s(&d["name"]),
                                read: numv(&d["read"]),
                                write: numv(&d["write"]),
                                rio: numv(&d["rio"]),
                                wio: numv(&d["wio"]),
                            })
                            .collect()
                    })
                    .unwrap_or_default()
            };
            Value::Array(
                disk_rates(&list(arg(0)), &list(arg(1)), numv(arg(2)))
                    .iter()
                    .map(|r| json!({"name": r.name, "read": jn(r.read), "write": jn(r.write), "rops": jn(r.rops), "wops": jn(r.wops)}))
                    .collect(),
            )
        }
        "rate" => jn(rate(numv(arg(0)), numv(arg(1)), numv(arg(2)))),
        "parsePidStat" => parse_pid_stat(&text(0))
            .map(|p| {
                json!({"pid": p.pid, "comm": p.comm, "state": p.state, "ppid": p.ppid, "ticks": jn(p.ticks), "start": jn(p.start), "rss": jn(p.rss)})
            })
            .unwrap_or(Value::Null),
        "parseMemParts" => parse_mem_parts(&text(0)).map(|m| m.to_value()).unwrap_or(Value::Null),
        "parseSwaps" => Value::Array(parse_swaps(&text(0)).iter().map(SwapRow::to_value).collect()),
        "parseMmStat" => parse_mm_stat(&text(0))
            .map(|(o, c, m)| json!({"orig": jn(o), "compr": jn(c), "mem": jn(m)}))
            .unwrap_or(Value::Null),
        "parseDimms" => Value::Array(parse_dimms(&text(0)).iter().map(Dimm::to_value).collect()),
        "dmiSize" => dmi_size(&text(0)).map(jn).unwrap_or(Value::Null),
        "parseCompAlgo" => parse_comp_algo(&text(0)).map(Value::String).unwrap_or(Value::Null),
        "parseCpuModel" => parse_cpu_model(&text(0)).map(Value::String).unwrap_or(Value::Null),
        "milliC" => milli_c(Some(&text(0))).map(jn).unwrap_or(Value::Null),
        "cpuMhz" => jn(cpu_mhz(Some(&text(0)))),
        "parseNetList" => Value::Array(parse_net_list(&text(0)).iter().map(net_counters_value).collect()),
        "netRates" => {
            let list = |v: &Value| -> Vec<NetCounters> {
                v.as_array()
                    .map(|a| {
                        a.iter().map(|d| NetCounters { name: s(&d["name"]), rx: numv(&d["rx"]), tx: numv(&d["tx"]) }).collect()
                    })
                    .unwrap_or_default()
            };
            Value::Array(net_rates(&list(arg(0)), &list(arg(1)), numv(arg(2))).iter().map(net_counters_value).collect())
        }
        "parseWireless" => {
            Value::Array(parse_wireless(&text(0)).into_iter().map(|(n, x)| json!({"name": n, "signal": jn(x)})).collect())
        }
        "memTopRows" => {
            let rows: Vec<(i64, String, f64)> = arg(0)
                .as_array()
                .map(|a| a.iter().map(|p| (numv(&p["pid"]) as i64, s(&p["comm"]), numv(&p["rss"]))).collect())
                .unwrap_or_default();
            let refs: Vec<(i64, &str, f64)> = rows.iter().map(|(p, c, r)| (*p, c.as_str(), *r)).collect();
            let n = if arg(1).is_null() { 5 } else { numv(arg(1)) as usize };
            Value::Array(mem_top_rows(&refs, n).iter().map(MemTop::to_value).collect())
        }
        "procName" => json!(proc_name(&text(0))),
        "looksLikeTest" => json!(looks_like_test(&text(0))),
        "isClaudeProc" => json!(is_claude_proc(&text(0), &text(1))),
        "cmdMatches" => json!(cmd_matches(&text(0), &text(1))),
        "classifyProcs" => {
            let procs: Vec<ProcInfo> = arg(0)
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|p| ProcInfo {
                            pid: numv(&p["pid"]) as i64,
                            ppid: numv(&p["ppid"]) as i64,
                            comm: s(&p["comm"]),
                            claude: js::truthy(p.get("claude")),
                            ..Default::default()
                        })
                        .collect()
                })
                .unwrap_or_default();
            let t = classify_procs(&procs);
            Value::Array(
                t.iter()
                    .map(|(pid, g)| json!([pid, {"role": g.role, "root": g.root, "shell": g.shell, "test": g.test}]))
                    .collect(),
            )
        }
        "linkShells" => {
            let shells: Vec<Shell> = arg(0)
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| Shell {
                            shell: numv(&x["shell"]) as i64,
                            root: numv(&x["root"]) as i64,
                            start_ms: numv(&x["startMs"]),
                            cmd: s(&x["cmd"]),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let agents: Vec<crate::sources::LabAgent> = arg(1)
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| crate::sources::LabAgent {
                            sid: s(&x["sid"]),
                            aid: s(&x["aid"]),
                            tool: s(&x["tool"]),
                            station: s(&x["station"]),
                            status: s(&x["status"]),
                            since: numv(&x["since"]),
                            summary: s(&x["summary"]),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let o = arg(2);
            let entries = |v: &Value| v.as_array().cloned().unwrap_or_default();
            let sid_root: IndexMap<String, i64> =
                entries(&o["sidRoot"]).iter().map(|e| (s(&e[0]), numv(&e[1]) as i64)).collect();
            let mut sticky: IndexMap<i64, StickyLink> = entries(&o["sticky"])
                .iter()
                .map(|e| (numv(&e[0]) as i64, StickyLink { sid: s(&e[1]["sid"]), aid: s(&e[1]["aid"]), at: numv(&e[1]["at"]) }))
                .collect();
            let before = o.get("before").map(numv).unwrap_or(2000.0);
            let after = o.get("after").map(numv).unwrap_or(5000.0);
            let out = link_shells(&shells, &agents, &sid_root, &mut sticky, before, after);
            json!({
                "out": out.iter().map(|(k, l)| json!([k, {"sid": l.sid, "aid": l.aid}])).collect::<Vec<_>>(),
                "sticky": sticky.iter().map(|(k, l)| json!([k, {"sid": l.sid, "aid": l.aid, "at": jn(l.at)}])).collect::<Vec<_>>(),
            })
        }
        "pickProcs" => {
            let rows: Vec<ProcRow> = arg(0)
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|r| ProcRow {
                            pid: numv(&r["pid"]) as i64,
                            name: s(&r["name"]),
                            cpu: numv(&r["cpu"]),
                            role: s(&r["role"]),
                            test: js::truthy(r.get("test")),
                            link: r
                                .get("link")
                                .filter(|l| js::truthy(Some(l)))
                                .map(|l| Link { sid: s(&l["sid"]), aid: s(&l["aid"]) }),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let o = arg(1);
            let get = |k: &str, d: f64| o.get(k).filter(|v| !v.is_null()).map(numv).unwrap_or(d);
            let out = pick_procs(&rows, get("top", 14.0) as usize, get("max", 24.0) as usize, get("minAgentCpu", 0.5));
            Value::Array(out.iter().map(ProcRow::to_value).collect())
        }
        "parseGpu" => parse_gpu(&js::js_string(arg(0)), &gpu_files(arg(1))).unwrap_or(Value::Null),
        "parseUevent" => {
            let u = parse_uevent(&text(0));
            json!({"driver": u.driver, "slot": u.slot, "vendor": u.vendor, "device": u.device})
        }
        "parseDpm" => parse_dpm(&text(0))
            .map(|(cur, max)| json!({"cur": cur.map(jn).unwrap_or(Value::Null), "max": jn(max)}))
            .unwrap_or(Value::Null),
        "pciName" => pci_name(&text(0), &text(1), &text(2)).map(Value::String).unwrap_or(Value::Null),
        "parseFdinfo" => parse_fdinfo(&text(0)).map(|c| c.to_value()).unwrap_or(Value::Null),
        "gpuProcRows" => {
            let on = |v: &Value| if v.is_null() { None } else { Some(numv(v)) };
            let clients: Vec<GpuClient> = arg(0)
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|c| GpuClient {
                            card: s(&c["card"]),
                            pid: numv(&c["pid"]) as i64,
                            name: s(&c["name"]),
                            vram: on(&c["vram"]),
                            gtt: on(&c["gtt"]),
                            gpu_ns: on(&c["gpuNs"]),
                            media_ns: on(&c["mediaNs"]),
                            prev: c
                                .get("prev")
                                .filter(|p| !p.is_null())
                                .map(|p| (on(&p["gpuNs"]), on(&p["mediaNs"]), numv(&p["at"]))),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let max = if arg(2).is_null() { 16 } else { numv(arg(2)) as usize };
            Value::Array(gpu_proc_rows(&clients, numv(arg(1)), max).iter().map(GpuProcRow::to_value).collect())
        }
        "nvidiaGpus" => {
            let max = if arg(2).is_null() { 16 } else { numv(arg(2)) as usize };
            Value::Array(nvidia_gpus(&text(0), &text(1), max))
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_number_coercion() {
        for (s, x) in
            [("", 0.0), (" 12 ", 12.0), ("0x10", 16.0), ("1e3", 1000.0), ("1.", 1.0), (".5", 0.5), ("-2", -2.0)]
        {
            assert_eq!(js_to_number(s), x, "{s:?}");
        }
        for s in ["abc", "1x", "inf", "nan", ".", "-", "0x", "1e", "--1", "0x-1"] {
            assert!(js_to_number(s).is_nan(), "{s:?}");
        }
        assert_eq!(js_to_number("-Infinity"), f64::NEG_INFINITY);
        assert_eq!(js_split_ws(" a  b "), vec!["", "a", "b", ""]);
        assert_eq!(js_split_ws(""), vec![""]);
        assert_eq!(js_split_ws("a"), vec!["a"]);
    }
}
