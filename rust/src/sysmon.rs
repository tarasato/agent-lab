//! Machine sampler for the btop view (owner: sys). Port of lib/sysmon.mjs.
//! Linux reads `proc_root` / `sys_root` (injectable for fixtures); Windows: CPU and memory natively,
//! the rest from the PowerShell helper ([`crate::winsys`]); elsewhere CPU, memory and load only.
//! Command lines never leave the server: they are read only for [`is_claude_proc`] and
//! [`crate::sysparse::cmd_matches`].

use crate::js;
use crate::sources::LabAgent;
use crate::sysparse::{
    classify_procs, cpu_percents, disk_kind, disk_mount, disk_rates, gpu_proc_rows, is_claude_proc, jn, link_shells,
    nvidia_gpus, parse_disk_list, parse_fdinfo, parse_gpu, parse_loadavg, parse_meminfo, parse_net_dev, parse_pid_stat,
    parse_proc_stat, parse_uevent, pci_name, pick_procs, proc_name, rate, CpuTimes, DiskCounters, GpuClient, GpuFiles,
    GpuProcRow, Link, ProcInfo, ProcRow, Shell, StickyLink, Uevent, HWMON_FILES, NVIDIA_APPS, NVIDIA_MEDIA,
    NVIDIA_QUERY,
};
use crate::sysparse::{
    cpu_mhz, mem_top_rows, milli_c, net_rates, parse_comp_algo, parse_cpu_model, parse_dimms, parse_mem_parts,
    parse_mm_stat, parse_net_list, parse_swaps, parse_wireless, Dimm, NetCounters, CPU_HWMON,
};
use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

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

/// `fs.readFileSync(f, 'utf8')` or None.
fn read(f: &Path) -> Option<String> {
    std::fs::read(f).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// `fs.readdirSync(dir)` (libuv returns names sorted byte-wise).
fn read_dir_sorted(dir: &Path) -> Option<Vec<String>> {
    let mut names: Vec<String> =
        std::fs::read_dir(dir).ok()?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    Some(names)
}

fn all_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// Command line with NULs as spaces (server-side only).
fn read_cmdline(proc_root: &Path, pid: i64) -> String {
    read(&proc_root.join(pid.to_string()).join("cmdline")).unwrap_or_default().replace('\0', " ")
}

/// ms between fdinfo scans (per-process GPU use) and nvidia-smi runs
const GPU_PROC_EVERY: f64 = 2000.0;
/// ms before a process's open files are listed again
const FD_RESCAN: f64 = 10000.0;
const GPU_PROC_MAX: usize = 16;
const DRM_PIDS_MAX: usize = 256;
const FD_MAX: usize = 4096;
/// swap devices listed
const SWAPS_MAX: usize = 8;
/// network interfaces listed
const IFACES_MAX: usize = 8;
/// processes in the "top RAM" list
const MEM_TOP: usize = 5;

/// `dimmPath(procRoot)`: the memory-slot report a root boot service publishes (dmidecode text):
/// the real one on the real /proc, else `<procRoot>/../run/doodee-lab/dimm.txt` (fixtures).
pub fn dimm_path(proc_root: &Path) -> PathBuf {
    let abs = std::path::absolute(proc_root).unwrap_or_else(|_| proc_root.to_path_buf());
    if abs == Path::new("/proc") {
        PathBuf::from("/run/doodee-lab/dimm.txt")
    } else {
        abs.parent().unwrap_or(Path::new("/")).join("run").join("doodee-lab").join("dimm.txt")
    }
}

/// pci.ids candidates: the system's on the real /sys, else `<sys_root>/pci.ids` (fixtures).
fn pci_ids_paths(sys_root: &Path) -> Vec<PathBuf> {
    let abs = std::path::absolute(sys_root).unwrap_or_else(|_| sys_root.to_path_buf());
    if abs == Path::new("/sys") {
        ["/usr/share/hwdata/pci.ids", "/usr/share/misc/pci.ids", "/usr/share/pci.ids"]
            .iter()
            .map(PathBuf::from)
            .collect()
    } else {
        vec![sys_root.join("pci.ids")]
    }
}

/// One DRM card of a sample: its JSON row and PCI slot.
struct Card {
    g: Value,
    slot: String,
}

/// `spawnSync(cmd, args, {timeout: 1500})` → Err(true) when the command does not exist, Err(false) on
/// failure / timeout, Ok(stdout) on exit status 0.
fn run_cmd(cmd: &str, args: &[String]) -> Result<String, bool> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut child =
        match Command::new(cmd).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() {
            Ok(c) => c,
            Err(e) => return Err(e.kind() == std::io::ErrorKind::NotFound),
        };
    let t0 = std::time::Instant::now();
    let mut out = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(o) = out.as_mut() {
            let _ = o.read_to_string(&mut s);
        }
        s
    });
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                let text = reader.join().unwrap_or_default();
                return if st.success() { Ok(text) } else { Err(false) };
            }
            Ok(None) if t0.elapsed().as_millis() < 1500 => std::thread::sleep(std::time::Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(false);
            }
        }
    }
}

/// One scanned process (`{...parsePidStat, claude}`).
#[derive(Clone, Debug)]
struct Proc {
    pid: i64,
    ppid: i64,
    comm: String,
    ticks: f64,
    start: f64,
    rss: f64,
    claude: bool,
}

/// One sample's raw counters.
#[derive(Clone, Debug)]
struct Cur {
    t: f64,
    cpus: Vec<CpuTimes>,
    net: (f64, f64),
    nets: Vec<NetCounters>,
    disks: Vec<DiskCounters>,
    procs: Vec<Proc>,
}

/// `createSampler()`.
#[derive(Debug)]
pub struct Sampler {
    pub opts: SamplerOpts,
    /// `platform === 'linux' && exists(procRoot/stat)`
    pub linux: bool,
    pub sticky: IndexMap<i64, StickyLink>,
    prev: Option<Cur>,
    /// pid → (ticks, start)
    pid_prev: HashMap<i64, (f64, f64)>,
    /// (pid, start bits) → is Claude Code (cmdline read once per process)
    claude_cache: HashMap<(i64, u64), bool>,
    /// (pid, start bits) → shell command line (server-side only, for matching)
    cmd_cache: HashMap<(i64, u64), String>,
    boot_ms: f64,
    // GPU (nvtop): per-process fdinfo scans every GPU_PROC_EVERY ms, nvidia-smi as often
    gpu_proc_at: f64,
    gpu_rows: Vec<GpuProcRow>,
    /// "pdev|client|pid" → (gpuNs, mediaNs, at)
    client_prev: HashMap<String, (Option<f64>, Option<f64>, f64)>,
    /// (pid, start bits) → (at, fds that are /dev/dri/*)
    fd_cache: HashMap<(i64, u64), (f64, Vec<String>)>,
    /// "vendor:device" → marketing name
    model_cache: HashMap<String, Option<String>>,
    /// pci.ids text: None = not read yet
    pci_ids: Option<Option<String>>,
    nv_at: f64,
    nv_list: Vec<Value>,
    nv_media: bool,
    nv_off: bool,
    /// disk name → (model, size bytes) read from /sys once per disk
    disk_cache: HashMap<String, (Option<String>, Option<f64>)>,
    /// /proc/cpuinfo model name: None = not read yet
    cpu_model: Option<Option<String>>,
    /// the CPU's hwmon directory: None = not looked for yet
    cpu_hwmon: Option<Option<PathBuf>>,
    /// the memory slots (dimm.txt, read until found, then kept: it changes only at boot)
    dimms: Option<Vec<Dimm>>,
    /// `platform === 'win32'` (and not a /proc fixture)
    pub windows: bool,
    win: Option<crate::winsys::WinHelper>,
    win_seq: u64,
    win_prev: Option<crate::winsys::WinSnap>,
    win_snap: Option<crate::winsys::WinSnap>,
    /// the helper fields of the last sample (recomputed once per new snapshot)
    win_out: Option<Map<String, Value>>,
    /// Some while proc_rows works on a Windows snapshot: its command lines (start = epoch ms)
    win_cmds: Option<HashMap<i64, String>>,
}

impl Sampler {
    pub fn new(opts: SamplerOpts) -> Self {
        let linux = opts.platform == "linux" && opts.proc_root.join("stat").exists();
        let windows = !linux && opts.platform == "win32";
        Self {
            windows,
            win: None,
            win_seq: 0,
            win_prev: None,
            win_snap: None,
            win_out: None,
            win_cmds: None,
            opts,
            linux,
            sticky: IndexMap::new(),
            prev: None,
            pid_prev: HashMap::new(),
            claude_cache: HashMap::new(),
            cmd_cache: HashMap::new(),
            boot_ms: 0.0,
            gpu_proc_at: f64::NEG_INFINITY,
            gpu_rows: Vec::new(),
            client_prev: HashMap::new(),
            fd_cache: HashMap::new(),
            model_cache: HashMap::new(),
            pci_ids: None,
            nv_at: f64::NEG_INFINITY,
            nv_list: Vec::new(),
            nv_media: true,
            nv_off: false,
            disk_cache: HashMap::new(),
            cpu_model: None,
            cpu_hwmon: None,
            dimms: None,
        }
    }

    /// `readMem()`: the totals, where the RAM goes (parts) and each swap device (zram with its compression).
    fn read_mem(&self) -> Value {
        let pr = &self.opts.proc_root;
        let text = read(&pr.join("meminfo")).unwrap_or_default();
        let swaps: Vec<Value> = parse_swaps(&read(&pr.join("swaps")).unwrap_or_default())
            .into_iter()
            .take(SWAPS_MAX)
            .map(|sw| {
                let mut zram = Value::Null;
                if sw.kind == "zram" {
                    let b = self.opts.sys_root.join("block").join(&sw.name);
                    if let Some((o, c, m)) = parse_mm_stat(&read(&b.join("mm_stat")).unwrap_or_default()) {
                        let algo = parse_comp_algo(&read(&b.join("comp_algorithm")).unwrap_or_default());
                        zram = json!({"orig": jn(o), "compr": jn(c), "mem": jn(m), "algo": algo});
                    }
                }
                let mut v = sw.to_value();
                v.as_object_mut().unwrap().insert("zram".into(), zram);
                v
            })
            .collect();
        let mut m = parse_meminfo(&text).to_value();
        let o = m.as_object_mut().unwrap();
        o.insert("parts".into(), parse_mem_parts(&text).map(|p| p.to_value()).unwrap_or(Value::Null));
        o.insert("swaps".into(), Value::Array(swaps));
        m
    }

    /// `readCpuHw()`: model, package temperature (hwmon), each core's clock (cpufreq).
    fn read_cpu_hw(&mut self, cpus: &[CpuTimes]) -> Value {
        if self.cpu_model.is_none() {
            self.cpu_model = Some(parse_cpu_model(&read(&self.opts.proc_root.join("cpuinfo")).unwrap_or_default()));
        }
        if self.cpu_hwmon.is_none() {
            let dir = self.opts.sys_root.join("class").join("hwmon");
            let named: Vec<(String, String)> = read_dir_sorted(&dir)
                .unwrap_or_default()
                .into_iter()
                .filter(|n| n.strip_prefix("hwmon").is_some_and(all_digits))
                .map(|n| {
                    let nm =
                        crate::sysparse::js_trim(&read(&dir.join(&n).join("name")).unwrap_or_default()).to_string();
                    (n, nm)
                })
                .collect();
            let hit = CPU_HWMON.iter().find_map(|want| named.iter().find(|x| x.1 == *want)).map(|x| dir.join(&x.0));
            self.cpu_hwmon = Some(hit);
        }
        let temp = match self.cpu_hwmon.as_ref().unwrap() {
            Some(d) => milli_c(read(&d.join("temp1_input")).as_deref()),
            None => None,
        };
        let cpu_dir = self.opts.sys_root.join("devices").join("system").join("cpu");
        let f: Vec<f64> = cpus
            .iter()
            .skip(1)
            .map(|c| cpu_mhz(read(&cpu_dir.join(&c.id).join("cpufreq").join("scaling_cur_freq")).as_deref()))
            .collect();
        let freq: Vec<Value> = if f.iter().any(|x| *x > 0.0) { f.into_iter().map(jn).collect() } else { Vec::new() };
        json!({"model": self.cpu_model.clone().unwrap(), "temp": temp.map(jn).unwrap_or(Value::Null), "freq": freq})
    }

    /// `readIfaces()`: each real interface with its rates, kind, link state, speed and Wi-Fi signal.
    fn read_ifaces(&self, prev: &[NetCounters], cur: &[NetCounters], dt: f64) -> Vec<Value> {
        let wl = parse_wireless(&read(&self.opts.proc_root.join("net").join("wireless")).unwrap_or_default());
        net_rates(prev, cur, dt)
            .into_iter()
            .take(IFACES_MAX)
            .map(|r| {
                let b = self.opts.sys_root.join("class").join("net").join(&r.name);
                let w = wl.iter().find(|x| x.0 == r.name);
                let wifi = b.join("wireless").exists() || w.is_some();
                let kind = if wifi {
                    "wifi"
                } else if b.join("device").exists() {
                    "eth"
                } else {
                    "virtual"
                };
                let rd = |f: &str| crate::sysparse::js_trim(&read(&b.join(f)).unwrap_or_default()).to_string();
                let state = rd("operstate");
                let up = state == "up" || (state == "unknown" && rd("carrier") == "1");
                let sp = crate::sysparse::js_to_number(&rd("speed"));
                json!({
                    "name": r.name, "kind": kind, "up": up,
                    "speed": if up && sp > 0.0 { jn(sp) } else { Value::Null },
                    "signal": w.map(|x| jn(x.1)).unwrap_or(Value::Null),
                    "rx": jn(r.rx), "tx": jn(r.tx),
                })
            })
            .collect()
    }

    fn model_of(&mut self, ue: &Uevent) -> Option<String> {
        let k = format!("{}:{}", ue.vendor, ue.device);
        if let Some(m) = self.model_cache.get(&k) {
            return m.clone();
        }
        if self.pci_ids.is_none() {
            let mut t = None;
            for f in pci_ids_paths(&self.opts.sys_root) {
                t = read(&f).filter(|x| !x.is_empty());
                if t.is_some() {
                    break;
                }
            }
            self.pci_ids = Some(t);
        }
        let m = match self.pci_ids.as_ref().unwrap() {
            Some(t) => pci_name(t, &ue.vendor, &ue.device),
            None => None,
        };
        self.model_cache.insert(k, m.clone());
        m
    }

    /// Cards with amdgpu-style sysfs files (gpu_busy_percent, mem_info_vram_*), with hwmon sensors and clocks.
    fn read_cards(&mut self) -> Vec<Card> {
        let dir = self.opts.sys_root.join("class").join("drm");
        let Some(names) = read_dir_sorted(&dir) else { return Vec::new() };
        let cards: Vec<String> =
            names.into_iter().filter(|n| n.strip_prefix("card").is_some_and(all_digits)).take(4).collect();
        let mut out = Vec::new();
        for n in cards {
            let d = dir.join(&n).join("device");
            let f = |x: &str| read(&d.join(x));
            let uevent = f("uevent");
            let ue = parse_uevent(uevent.as_deref().unwrap_or(""));
            let hwmon = read_dir_sorted(&d.join("hwmon"))
                .and_then(|v| v.into_iter().find(|x| x.strip_prefix("hwmon").is_some_and(all_digits)))
                .map(|h| {
                    HWMON_FILES
                        .iter()
                        .filter_map(|k| read(&d.join("hwmon").join(&h).join(k)).map(|t| (k.to_string(), t)))
                        .collect::<HashMap<_, _>>()
                });
            let (busy, vram_total) = (f("gpu_busy_percent"), f("mem_info_vram_total"));
            if busy.is_none() && vram_total.is_none() {
                continue;
            }
            let product = crate::sysparse::js_trim(f("product_name").as_deref().unwrap_or("")).to_string();
            let model = if product.is_empty() { self.model_of(&ue) } else { Some(product) };
            let files = GpuFiles {
                busy,
                vram_used: f("mem_info_vram_used"),
                vram_total,
                mem_busy: f("mem_busy_percent"),
                gtt_used: f("mem_info_gtt_used"),
                gtt_total: f("mem_info_gtt_total"),
                vcn: f("vcn_busy_percent"),
                sclk: f("pp_dpm_sclk"),
                mclk: f("pp_dpm_mclk"),
                uevent,
                model,
                hwmon,
            };
            if let Some(g) = parse_gpu(&n, &files) {
                out.push(Card { g, slot: ue.slot });
            }
        }
        out
    }

    /// The fd numbers of a process's open /dev/dri/* files (unreadable = none).
    fn drm_fds(&self, pid: i64) -> Vec<String> {
        let dir = self.opts.proc_root.join(pid.to_string()).join("fd");
        let Some(names) = read_dir_sorted(&dir) else { return Vec::new() };
        names
            .into_iter()
            .filter(|n| all_digits(n))
            .take(FD_MAX)
            .filter(|n| std::fs::read_link(dir.join(n)).is_ok_and(|t| t.to_string_lossy().starts_with("/dev/dri/")))
            .collect()
    }

    /// Per-process GPU use from fdinfo (how nvtop does it for AMD / Intel): one row per (card, pid).
    fn scan_gpu_procs(&mut self, now: f64, procs: &[Proc], cards: &[Card]) -> Vec<GpuProcRow> {
        let name_of = |c: &Card| c.g["name"].as_str().unwrap_or("").to_string();
        let slot_card: HashMap<String, String> =
            cards.iter().filter(|c| !c.slot.is_empty()).map(|c| (c.slot.clone(), name_of(c))).collect();
        let only = if cards.len() == 1 { Some(name_of(&cards[0])) } else { None };
        let (mut seen, mut live) = (HashSet::new(), HashSet::new());
        let mut next = HashMap::new();
        let mut clients = Vec::new();
        let mut with_fds = 0;
        for x in procs {
            let ck = (x.pid, x.start.to_bits());
            live.insert(ck);
            let stale = self.fd_cache.get(&ck).is_none_or(|e| now - e.0 >= FD_RESCAN);
            if stale {
                let fds = self.drm_fds(x.pid);
                self.fd_cache.insert(ck, (now, fds));
            }
            let fds = self.fd_cache[&ck].1.clone();
            if fds.is_empty() {
                continue;
            }
            with_fds += 1;
            if with_fds > DRM_PIDS_MAX {
                break;
            }
            for fd in fds {
                let text =
                    read(&self.opts.proc_root.join(x.pid.to_string()).join("fdinfo").join(&fd)).unwrap_or_default();
                let Some(c) = parse_fdinfo(&text) else { continue };
                let key = format!("{}|{}", c.pdev, c.client);
                if !seen.insert(key.clone()) {
                    continue;
                }
                let card = if c.pdev.is_empty() { only.clone() } else { slot_card.get(&c.pdev).cloned() };
                let Some(card) = card else { continue };
                let pk = format!("{key}|{}", x.pid);
                next.insert(pk.clone(), (c.gpu_ns, c.media_ns, now));
                clients.push(GpuClient {
                    card,
                    pid: x.pid,
                    name: proc_name(&x.comm),
                    vram: c.vram,
                    gtt: c.gtt,
                    gpu_ns: c.gpu_ns,
                    media_ns: c.media_ns,
                    prev: self.client_prev.get(&pk).copied(),
                });
            }
        }
        self.fd_cache.retain(|k, _| live.contains(k));
        self.client_prev = next;
        gpu_proc_rows(&clients, now, GPU_PROC_MAX)
    }

    /// NVIDIA via nvidia-smi (only while the driver is loaded: /proc/driver/nvidia/gpus).
    fn nvidia(&mut self, now: f64) -> Vec<Value> {
        if self.nv_off || now - self.nv_at < GPU_PROC_EVERY {
            return self.nv_list.clone();
        }
        self.nv_at = now;
        if !self.opts.proc_root.join("driver").join("nvidia").join("gpus").exists() {
            self.nv_list = Vec::new();
            return Vec::new();
        }
        let q = |media: bool| {
            vec![
                format!("--query-gpu={NVIDIA_QUERY}{}", if media { NVIDIA_MEDIA } else { "" }),
                "--format=csv,noheader,nounits".to_string(),
            ]
        };
        let mut r = run_cmd("nvidia-smi", &q(self.nv_media));
        if r == Err(true) {
            self.nv_off = true;
            self.nv_list = Vec::new();
            return Vec::new();
        }
        if r.is_err() && self.nv_media {
            self.nv_media = false;
            r = run_cmd("nvidia-smi", &q(false));
        }
        let Ok(smi) = r else {
            self.nv_list = Vec::new();
            return Vec::new();
        };
        let apps = run_cmd(
            "nvidia-smi",
            &[format!("--query-compute-apps={NVIDIA_APPS}"), "--format=csv,noheader,nounits".to_string()],
        )
        .unwrap_or_default();
        self.nv_list = nvidia_gpus(&smi, &apps, GPU_PROC_MAX);
        self.nv_list.clone()
    }

    /// gpu[] of a sample: the DRM cards (with their process lists) then the NVIDIA GPUs.
    fn read_gpus(&mut self, now: f64, procs: &[Proc]) -> Vec<Value> {
        let mut cards = self.read_cards();
        if !cards.is_empty() && now - self.gpu_proc_at >= GPU_PROC_EVERY {
            self.gpu_rows = self.scan_gpu_procs(now, procs, &cards);
            self.gpu_proc_at = now;
        }
        for r in &self.gpu_rows {
            if let Some(c) = cards.iter_mut().find(|c| c.g["name"].as_str() == Some(r.card.as_str())) {
                if let Some(a) = c.g["procs"].as_array_mut() {
                    a.push(r.to_proc());
                }
            }
        }
        let mut out: Vec<Value> = cards.into_iter().map(|c| c.g).collect();
        out.extend(self.nvidia(now));
        out
    }

    fn scan_procs(&mut self) -> Vec<Proc> {
        let root = self.opts.proc_root.clone();
        let Some(names) = read_dir_sorted(&root) else { return Vec::new() };
        let mut out = Vec::new();
        for n in names.into_iter().filter(|n| all_digits(n)).take(PID_SCAN_MAX) {
            let Some(st) = read(&root.join(&n).join("stat")).and_then(|t| parse_pid_stat(&t)) else { continue };
            let ck = (st.pid, st.start.to_bits());
            let claude = match self.claude_cache.get(&ck) {
                Some(c) => *c,
                None => {
                    let nm = proc_name(&st.comm);
                    let c = nm == "claude"
                        || (nm == "node"
                            && is_claude_proc(
                                &st.comm,
                                &read(&root.join(&n).join("cmdline")).unwrap_or_default().replace('\0', " "),
                            ));
                    self.claude_cache.insert(ck, c);
                    c
                }
            };
            out.push(Proc {
                pid: st.pid,
                ppid: st.ppid,
                comm: st.comm,
                ticks: st.ticks,
                start: st.start,
                rss: st.rss,
                claude,
            });
        }
        out
    }

    /// `readDisks()`: each physical disk with its model, mount point, size and rates.
    fn read_disks(&mut self, prev: &[DiskCounters], cur: &[DiskCounters], dt: f64) -> Vec<Value> {
        let mounts = read(&self.opts.proc_root.join("mounts")).unwrap_or_default();
        disk_rates(prev, cur, dt)
            .into_iter()
            .map(|r| {
                let sys = self.opts.sys_root.clone();
                let (model, size) = self
                    .disk_cache
                    .entry(r.name.clone())
                    .or_insert_with(|| {
                        let b = sys.join("block").join(&r.name);
                        let model = read(&b.join("device").join("model"))
                            .map(|m| crate::sysparse::js_trim(&m).to_string())
                            .filter(|m| !m.is_empty());
                        let sectors = crate::sysparse::js_to_number(crate::sysparse::js_trim(
                            &read(&b.join("size")).unwrap_or_default(),
                        ));
                        (model, (sectors > 0.0).then_some(sectors * 512.0))
                    })
                    .clone();
                json!({
                    "name": r.name, "kind": disk_kind(&r.name), "model": model, "mount": disk_mount(&mounts, &r.name),
                    "size": size.map(jn).unwrap_or(Value::Null),
                    "read": jn(r.read), "write": jn(r.write), "rops": jn(r.rops), "wops": jn(r.wops),
                })
            })
            .collect()
    }

    /// `sample()`: None on the first call (baseline), then
    /// `{t, platform, cpu{total,cores}, cores, load, mem, net, disk, gpu, uptime, procs, nproc}`.
    /// `agents` = labAgents(state), `sid_root` = sid → Claude Code pid.
    pub fn sample(&mut self, now: f64, agents: &[LabAgent], sid_root: &IndexMap<String, i64>) -> Option<Value> {
        let pr = self.opts.proc_root.clone();
        let cur = if self.linux {
            let ps = parse_proc_stat(&read(&pr.join("stat")).unwrap_or_default());
            // boot time from /proc/uptime (10 ms precision; btime in /proc/stat is whole seconds)
            let up_text = read(&pr.join("uptime")).unwrap_or_default();
            let up = crate::sysparse::js_to_number(crate::sysparse::js_split_ws(&up_text)[0]);
            self.boot_ms = if up.is_finite() && up > 0.0 { now - up * 1000.0 } else { ps.btime * 1000.0 };
            let net_text = read(&pr.join("net").join("dev")).unwrap_or_default();
            Cur {
                t: now,
                cpus: ps.cpus,
                net: parse_net_dev(&net_text),
                nets: parse_net_list(&net_text),
                disks: parse_disk_list(&read(&pr.join("diskstats")).unwrap_or_default()),
                procs: self.scan_procs(),
            }
        } else {
            Cur { t: now, cpus: os::cpus(), net: (0.0, 0.0), nets: Vec::new(), disks: Vec::new(), procs: Vec::new() }
        };
        let Some(p) = self.prev.take() else {
            for x in &cur.procs {
                self.pid_prev.insert(x.pid, (x.ticks, x.start));
            }
            self.prev = Some(cur);
            return None;
        };
        let dt = cur.t - p.t;
        let cpu = cpu_percents(&p.cpus, &cur.cpus);
        let mut out = Map::new();
        out.insert("t".into(), jn(now));
        out.insert("platform".into(), json!(self.opts.platform));
        out.insert(
            "cpu".into(),
            json!({"total": jn(cpu.total), "cores": cpu.cores.iter().map(|x| jn(*x)).collect::<Vec<_>>()}),
        );
        if self.linux {
            out.insert("cores".into(), json!(host_cores()));
            let load = parse_loadavg(&read(&pr.join("loadavg")).unwrap_or_default());
            out.insert("load".into(), load.map(|l| json!([jn(l[0]), jn(l[1]), jn(l[2])])).unwrap_or(Value::Null));
            out.insert("mem".into(), self.read_mem());
            let ifaces = self.read_ifaces(&p.nets, &cur.nets, dt);
            out.insert(
                "net".into(),
                json!({"rx": jn(rate(p.net.0, cur.net.0, dt)), "tx": jn(rate(p.net.1, cur.net.1, dt)), "ifaces": ifaces}),
            );
            let disks = self.read_disks(&p.disks, &cur.disks, dt);
            let sum = |k: &str| disks.iter().map(|d| d[k].as_f64().unwrap_or(0.0)).sum::<f64>();
            let (r, w) = (sum("read"), sum("write"));
            out.insert("disk".into(), json!({"read": jn(r), "write": jn(w), "disks": disks}));
            out.insert("gpu".into(), Value::Array(self.read_gpus(now, &cur.procs)));
            let uptime = if self.boot_ms != 0.0 && !self.boot_ms.is_nan() {
                jn(js::js_round((now - self.boot_ms) / 1000.0))
            } else {
                Value::Null
            };
            out.insert("uptime".into(), uptime);
            let rows = self.proc_rows(&cur.procs, dt, agents, sid_root);
            out.insert("procs".into(), Value::Array(rows.iter().map(ProcRow::to_value).collect()));
            out.insert("nproc".into(), json!(cur.procs.len()));
            out.insert("cpuHw".into(), self.read_cpu_hw(&cur.cpus));
            let top: Vec<(i64, &str, f64)> = cur.procs.iter().map(|x| (x.pid, x.comm.as_str(), x.rss)).collect();
            out.insert(
                "memTop".into(),
                Value::Array(mem_top_rows(&top, MEM_TOP).iter().map(|m| m.to_value()).collect()),
            );
            if self.dimms.is_none() {
                let list = read(&dimm_path(&pr)).map(|t| parse_dimms(&t)).unwrap_or_default();
                if !list.is_empty() {
                    self.dimms = Some(list);
                }
            }
            out.insert(
                "dimms".into(),
                self.dimms
                    .as_ref()
                    .map(|v| Value::Array(v.iter().map(Dimm::to_value).collect()))
                    .unwrap_or(Value::Null),
            );
        } else {
            // Node fallback order: ... gpu, procs, nproc, uptime
            out.insert("cores".into(), json!(host_cores()));
            out.insert("load".into(), os::loadavg().map(|l| json!(l.map(jn))).unwrap_or(Value::Null));
            let (total, free) = os::mem();
            out.insert(
                "mem".into(),
                json!({"total": jn(total), "used": jn(total - free), "avail": jn(free), "swapTotal": 0, "swapUsed": 0}),
            );
            out.insert("net".into(), Value::Null);
            out.insert("disk".into(), Value::Null);
            out.insert("gpu".into(), json!([]));
            out.insert("procs".into(), json!([]));
            out.insert("nproc".into(), Value::Null);
            out.insert("uptime".into(), jn(js::js_round(os::uptime_s())));
            if self.windows {
                self.win_sample(now, total, agents, sid_root);
                if let Some(w) = &self.win_out {
                    for (k, v) in w {
                        if let Some(m) = k.strip_prefix("mem.") {
                            if let Some(o) = out.get_mut("mem").and_then(Value::as_object_mut) {
                                o.insert(m.to_string(), v.clone());
                            }
                        } else {
                            out.insert(k.clone(), v.clone());
                        }
                    }
                }
            }
        }
        self.prev = Some(cur);
        Some(Value::Object(out))
    }

    /// Windows: poll the helper; a new snapshot recomputes `win_out` (rates over the snapshots' own interval).
    fn win_sample(&mut self, now: f64, total: f64, agents: &[LabAgent], sid_root: &IndexMap<String, i64>) {
        let got = self.win.get_or_insert_with(crate::winsys::WinHelper::default).poll();
        let Some((seq, line)) = got else {
            self.win_out = None;
            self.win_prev = None;
            self.win_seq = 0;
            return;
        };
        if seq == self.win_seq {
            return;
        }
        let Some(snap) = crate::winsys::parse_win_snap(&line, total) else { return };
        self.win_seq = seq;
        self.boot_ms = now - os::uptime_s() * 1000.0;
        let prev = self.win_prev.take();
        let dt = prev.as_ref().map(|p| snap.t - p.t).unwrap_or(0.0);
        let procs: Vec<Proc> = snap
            .procs
            .iter()
            .map(|x| {
                let nm = proc_name(&x.comm);
                let claude = nm == "claude"
                    || (nm == "node"
                        && is_claude_proc(&x.comm, snap.cmds.get(&x.pid).map(String::as_str).unwrap_or("")));
                Proc {
                    pid: x.pid,
                    ppid: x.ppid,
                    comm: x.comm.clone(),
                    ticks: x.ticks,
                    start: x.start_ms,
                    rss: x.rss,
                    claude,
                }
            })
            .collect();
        let (pn, pd) = prev
            .as_ref()
            .map(|p| {
                (
                    p.nets.iter().map(|n| n.c.clone()).collect::<Vec<_>>(),
                    p.disks.iter().map(|d| d.c.clone()).collect::<Vec<_>>(),
                )
            })
            .unwrap_or_default();
        let cn: Vec<NetCounters> = snap.nets.iter().map(|n| n.c.clone()).collect();
        let cd: Vec<DiskCounters> = snap.disks.iter().map(|d| d.c.clone()).collect();
        let nr = net_rates(&pn, &cn, dt);
        let (mut rx, mut tx) = (0.0, 0.0);
        let ifaces: Vec<Value> = snap
            .nets
            .iter()
            .zip(&nr)
            .map(|(n, r)| {
                if n.kind != "virtual" {
                    rx += r.rx;
                    tx += r.tx;
                }
                n.row(r)
            })
            .take(IFACES_MAX)
            .collect();
        let dr = disk_rates(&pd, &cd, dt);
        let disks: Vec<Value> = snap.disks.iter().zip(&dr).map(|(d, r)| d.row(r)).collect();
        let (dread, dwrite) = dr.iter().fold((0.0, 0.0), |(a, b), r| (a + r.read, b + r.write));
        self.win_cmds = Some(snap.cmds.clone());
        let rows = self.proc_rows(&procs, dt, agents, sid_root);
        self.win_cmds = None;
        let top: Vec<(i64, &str, f64)> = procs.iter().map(|x| (x.pid, x.comm.as_str(), x.rss)).collect();
        let mut w = Map::new();
        let (st, su) = snap.swaps.iter().fold((0.0, 0.0), |(a, b), x| (a + x.size, b + x.used));
        w.insert("mem.swapTotal".into(), jn(st));
        w.insert("mem.swapUsed".into(), jn(su));
        w.insert("mem.parts".into(), snap.mem_parts.as_ref().map(|m| m.to_value()).unwrap_or(Value::Null));
        w.insert(
            "mem.swaps".into(),
            Value::Array(
                snap.swaps
                    .iter()
                    .take(SWAPS_MAX)
                    .map(|x| {
                        let mut v = x.to_value();
                        v["zram"] = Value::Null;
                        v
                    })
                    .collect(),
            ),
        );
        w.insert("net".into(), json!({"rx": jn(rx), "tx": jn(tx), "ifaces": ifaces}));
        w.insert("disk".into(), json!({"read": jn(dread), "write": jn(dwrite), "disks": disks}));
        w.insert(
            "gpu".into(),
            Value::Array(
                snap.nv
                    .as_deref()
                    .map(|nv| nvidia_gpus(nv, snap.nv_apps.as_deref().unwrap_or(""), GPU_PROC_MAX))
                    .unwrap_or_default(),
            ),
        );
        w.insert("procs".into(), Value::Array(rows.iter().map(ProcRow::to_value).collect()));
        w.insert("nproc".into(), json!(procs.len()));
        w.insert(
            "cpuHw".into(),
            json!({"model": snap.cpu_model, "temp": Value::Null, "freq": snap.freq.iter().map(|x| jn(*x)).collect::<Vec<_>>()}),
        );
        w.insert("memTop".into(), Value::Array(mem_top_rows(&top, MEM_TOP).iter().map(|m| m.to_value()).collect()));
        w.insert(
            "dimms".into(),
            if snap.dimms.is_empty() {
                Value::Null
            } else {
                Value::Array(snap.dimms.iter().map(Dimm::to_value).collect())
            },
        );
        self.win_out = Some(w);
        self.win_prev = Some(snap.clone());
        self.win_snap = Some(snap);
    }

    /// Windows: Claude Code pid above a hook's parent pid in the newest helper snapshot (0 = not
    /// there yet: a quick snapshot is asked for, try again on the next tick).
    pub fn claude_ancestor_win(&mut self, pid: i64) -> i64 {
        let Some(h) = self.win.as_mut() else { return 0 };
        let hit = h
            .newest()
            .and_then(|l| crate::winsys::parse_win_snap(&l, 0.0))
            .map(|s| crate::winsys::claude_ancestor_in(pid, &s))
            .unwrap_or(0);
        if hit == 0 {
            h.ask_quick();
        }
        hit
    }

    /// Windows: is this pid in the latest snapshot?
    pub fn win_alive(&self, pid: i64) -> bool {
        self.win_snap.as_ref().is_some_and(|s| s.procs.iter().any(|p| p.pid == pid))
    }

    /// Stop the Windows helper (server shutdown).
    pub fn stop(&mut self) {
        if let Some(h) = self.win.as_mut() {
            h.stop();
        }
        self.win_seq = 0;
        self.win_prev = None;
        self.win_out = None;
        self.win_snap = None;
    }

    fn proc_rows(
        &mut self,
        procs: &[Proc],
        dt_ms: f64,
        agents: &[LabAgent],
        sid_root: &IndexMap<String, i64>,
    ) -> Vec<ProcRow> {
        struct Row {
            pid: i64,
            name: String,
            cpu: f64,
            role: String,
            root: i64,
            shell: i64,
            test: bool,
            start: f64,
        }
        let infos: Vec<ProcInfo> = procs
            .iter()
            .map(|x| ProcInfo {
                pid: x.pid,
                ppid: x.ppid,
                comm: x.comm.clone(),
                claude: x.claude,
                ticks: x.ticks,
                start: x.start,
            })
            .collect();
        let tags = classify_procs(&infos);
        let mut seen = HashSet::new();
        let mut rows = Vec::with_capacity(procs.len());
        for x in procs {
            seen.insert(x.pid);
            let d_ticks = match self.pid_prev.get(&x.pid) {
                Some(&(t, s)) if s == x.start => x.ticks - t,
                _ => 0.0,
            };
            self.pid_prev.insert(x.pid, (x.ticks, x.start));
            let cpu =
                if dt_ms > 0.0 { js::js_round(((d_ticks / CLK_TCK) / (dt_ms / 1000.0)) * 1000.0) / 10.0 } else { 0.0 };
            let tag = tags.get(&x.pid).cloned().unwrap_or_default();
            rows.push(Row {
                pid: x.pid,
                name: proc_name(&x.comm),
                cpu: if cpu.is_nan() { f64::NAN } else { cpu.max(0.0) },
                role: tag.role,
                root: tag.root,
                shell: tag.shell,
                test: tag.test,
                start: x.start,
            });
        }
        self.pid_prev.retain(|k, _| seen.contains(k));
        if self.claude_cache.len() > 4 * PID_SCAN_MAX {
            self.claude_cache.clear();
        }
        // shells = direct children of Claude Code (one per Bash tool call)
        let mut shells = Vec::new();
        for r in rows.iter().filter(|r| r.role == "agent" && r.shell == r.pid) {
            let ck = (r.pid, r.start.to_bits());
            let win = self.win_cmds.as_ref();
            let cmd = self
                .cmd_cache
                .entry(ck)
                .or_insert_with(|| {
                    let full = match win {
                        Some(m) => m.get(&r.pid).cloned().unwrap_or_default(),
                        None => read_cmdline(&self.opts.proc_root, r.pid),
                    };
                    js::utf16_prefix(&full, 4000).to_string()
                })
                .clone();
            // Windows rows carry their creation time in epoch ms already
            let start_ms = if win.is_some() { r.start } else { self.boot_ms + (r.start / CLK_TCK) * 1000.0 };
            shells.push(Shell { shell: r.pid, root: r.root, start_ms, cmd });
        }
        if self.cmd_cache.len() > 512 {
            self.cmd_cache.clear();
        }
        let links = link_shells(&shells, agents, sid_root, &mut self.sticky, 2000.0, 5000.0);
        let mut root_sid: HashMap<i64, &str> = HashMap::new();
        for (sid, root) in sid_root {
            root_sid.insert(*root, sid);
        }
        let shown: Vec<ProcRow> = rows
            .into_iter()
            .map(|r| {
                let link = match r.role.as_str() {
                    "agent" => links.get(&r.shell).cloned(),
                    "claude" => root_sid.get(&r.pid).map(|sid| Link { sid: sid.to_string(), aid: "main".into() }),
                    _ => None,
                };
                ProcRow { pid: r.pid, name: r.name, cpu: r.cpu, role: r.role, test: r.test, link }
            })
            .collect();
        pick_procs(&shown, 14, 24, 0.5)
    }
}

/// `claudeAncestor(pid, procRoot)`: Claude Code pid above a hook's parent pid (0 when not found).
/// The hook may run under a shell, so walk up the ppid chain (at most 8 hops).
pub fn claude_ancestor(pid: i64, proc_root: &std::path::Path) -> i64 {
    let mut cur = pid;
    for _ in 0..8 {
        if cur <= 1 {
            break;
        }
        let Some(st) = read(&proc_root.join(cur.to_string()).join("stat")).and_then(|t| parse_pid_stat(&t)) else {
            return 0;
        };
        if is_claude_proc(&st.comm, &read_cmdline(proc_root, cur)) {
            return cur;
        }
        cur = st.ppid;
    }
    0
}

/// `os.cpus().length`: the host's CPU count, never the `--proc-root` fixture (Node reads the real
/// system there too). On Linux libuv counts the `cpuN` lines of /proc/stat; elsewhere (or when
/// /proc/stat is unreadable) the count comes from `available_parallelism`.
pub fn host_cores() -> usize {
    if cfg!(target_os = "linux") {
        if let Some(t) = read(Path::new("/proc/stat")) {
            let n =
                parse_proc_stat(&t).cpus.iter().filter(|c| c.id.strip_prefix("cpu").is_some_and(all_digits)).count();
            if n > 0 {
                return n;
            }
        }
    }
    os::ncpu()
}

/// The `os` module fallback for platforms without a readable procfs.
mod os {
    use crate::sysparse::CpuTimes;

    pub fn ncpu() -> usize {
        std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1)
    }

    /// `osCpus()`: `[aggregate, cpu0, cpu1, ...]` from per-core times (os.cpus(): macOS
    /// host_processor_info, Windows NtQuerySystemInformation), the aggregate being their sum.
    /// When per-core times are unavailable the counters stay 0 (Windows: aggregate only).
    pub fn cpus() -> Vec<CpuTimes> {
        if let Some(per) = sys::per_cpu_times().filter(|p| !p.is_empty()) {
            let (total, idle) = per.iter().fold((0.0, 0.0), |(t, i), (ct, ci)| (t + ct, i + ci));
            return std::iter::once(CpuTimes { id: "cpu".into(), total, idle })
                .chain(per.into_iter().enumerate().map(|(i, (total, idle))| CpuTimes {
                    id: format!("cpu{i}"),
                    total,
                    idle,
                }))
                .collect();
        }
        let n = ncpu();
        let mut v: Vec<CpuTimes> = std::iter::once("cpu".to_string())
            .chain((0..n).map(|i| format!("cpu{i}")))
            .map(|id| CpuTimes { id, total: 0.0, idle: 0.0 })
            .collect();
        if let Some((total, idle)) = sys::total_times() {
            v[0].total = total;
            v[0].idle = idle;
        }
        v
    }

    /// `os.loadavg()` → None when all zero (Windows).
    pub fn loadavg() -> Option<[f64; 3]> {
        let l = sys::loadavg();
        l.iter().any(|x| *x > 0.0).then(|| l.map(|x| crate::js::js_round(x * 100.0) / 100.0))
    }

    /// `(os.totalmem(), os.freemem())` in bytes.
    pub fn mem() -> (f64, f64) {
        sys::mem()
    }

    /// `os.uptime()` in seconds.
    pub fn uptime_s() -> f64 {
        sys::uptime_s()
    }

    #[cfg(unix)]
    mod sys {
        pub fn total_times() -> Option<(f64, f64)> {
            None
        }
        /// libuv uv_cpu_info (darwin): per-core `cpu_ticks` × (1000 / CLK_TCK) ms;
        /// total = user + nice + sys + idle.
        #[cfg(target_os = "macos")]
        #[allow(deprecated)] // libc points at the mach2 crate for mach_host_self
        pub fn per_cpu_times() -> Option<Vec<(f64, f64)>> {
            let clk = sysconf(libc::_SC_CLK_TCK);
            let mult = if clk > 0.0 { (1000.0 / clk).trunc() } else { 1.0 };
            let mut ncpu: libc::natural_t = 0;
            let mut info: libc::processor_info_array_t = std::ptr::null_mut();
            let mut info_count: libc::mach_msg_type_number_t = 0;
            // SAFETY: valid out-pointers; on success the kernel hands us `info_count` integers
            // (`ncpu` processor_cpu_load_info records) that we deallocate below.
            let r = unsafe {
                libc::host_processor_info(
                    libc::mach_host_self(),
                    libc::PROCESSOR_CPU_LOAD_INFO,
                    &mut ncpu,
                    &mut info,
                    &mut info_count,
                )
            };
            if r != libc::KERN_SUCCESS || info.is_null() {
                return None;
            }
            let state = libc::CPU_STATE_MAX as usize;
            let mut out = Vec::with_capacity(ncpu as usize);
            for i in 0..(ncpu as usize).min(info_count as usize / state) {
                // SAFETY: i * state + 3 < info_count, inside the array the kernel returned.
                let t = |k: libc::c_int| unsafe { *info.add(i * state + k as usize) } as u32 as f64 * mult;
                let (user, sys, idle, nice) = (
                    t(libc::CPU_STATE_USER),
                    t(libc::CPU_STATE_SYSTEM),
                    t(libc::CPU_STATE_IDLE),
                    t(libc::CPU_STATE_NICE),
                );
                out.push((user + nice + sys + idle, idle));
            }
            // SAFETY: the region host_processor_info allocated in our task.
            unsafe {
                libc::vm_deallocate(
                    libc::mach_task_self(),
                    info as libc::vm_address_t,
                    info_count as libc::vm_size_t * std::mem::size_of::<libc::integer_t>(),
                );
            }
            Some(out)
        }
        #[cfg(not(target_os = "macos"))]
        pub fn per_cpu_times() -> Option<Vec<(f64, f64)>> {
            None // Linux reads /proc/stat; other unixes: not ported
        }
        pub fn loadavg() -> [f64; 3] {
            let mut l = [0f64; 3];
            // SAFETY: l has room for 3 doubles.
            let n = unsafe { libc::getloadavg(l.as_mut_ptr(), 3) };
            if n == 3 {
                l
            } else {
                [0.0; 3]
            }
        }
        fn sysconf(k: libc::c_int) -> f64 {
            // SAFETY: plain libc query.
            let v = unsafe { libc::sysconf(k) };
            if v > 0 {
                v as f64
            } else {
                0.0
            }
        }
        pub fn mem() -> (f64, f64) {
            let page = sysconf(libc::_SC_PAGESIZE);
            let total = sysconf(libc::_SC_PHYS_PAGES) * page;
            (total, free_pages() * page)
        }
        #[cfg(any(target_os = "linux", target_os = "android"))]
        fn free_pages() -> f64 {
            sysconf(libc::_SC_AVPHYS_PAGES)
        }
        #[cfg(target_os = "macos")]
        fn free_pages() -> f64 {
            let mut v: u32 = 0;
            let mut len = std::mem::size_of::<u32>();
            // SAFETY: v / len describe a valid u32 buffer; the name is NUL-terminated.
            let r = unsafe {
                libc::sysctlbyname(
                    c"vm.page_free_count".as_ptr(),
                    (&mut v as *mut u32).cast(),
                    &mut len,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if r == 0 {
                v as f64
            } else {
                0.0
            }
        }
        #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
        fn free_pages() -> f64 {
            0.0
        }
        pub fn uptime_s() -> f64 {
            #[cfg(any(target_os = "linux", target_os = "android"))]
            let clock = libc::CLOCK_BOOTTIME;
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            let clock = libc::CLOCK_MONOTONIC;
            let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
            // SAFETY: ts is a valid timespec.
            if unsafe { libc::clock_gettime(clock, &mut ts) } == 0 {
                ts.tv_sec as f64 + ts.tv_nsec as f64 / 1e9
            } else {
                0.0
            }
        }
    }

    #[cfg(windows)]
    mod sys {
        #[repr(C)]
        #[derive(Default)]
        struct FileTime {
            lo: u32,
            hi: u32,
        }
        #[repr(C)]
        struct MemoryStatusEx {
            length: u32,
            memory_load: u32,
            total_phys: u64,
            avail_phys: u64,
            total_page_file: u64,
            avail_page_file: u64,
            total_virtual: u64,
            avail_virtual: u64,
            avail_extended_virtual: u64,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
            fn GlobalMemoryStatusEx(buf: *mut MemoryStatusEx) -> i32;
            fn GetTickCount64() -> u64;
        }
        fn ft(f: &FileTime) -> f64 {
            ((f.hi as u64) << 32 | f.lo as u64) as f64 / 1e4 // 100 ns → ms
        }
        pub fn total_times() -> Option<(f64, f64)> {
            let (mut i, mut k, mut u) = (FileTime::default(), FileTime::default(), FileTime::default());
            // SAFETY: three valid FILETIME out-pointers.
            if unsafe { GetSystemTimes(&mut i, &mut k, &mut u) } == 0 {
                return None;
            }
            // kernel time includes idle time
            Some((ft(&k) + ft(&u), ft(&i)))
        }
        /// SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION (all times in 100 ns).
        #[repr(C)]
        #[derive(Clone, Copy, Default)]
        struct ProcPerf {
            idle: i64,
            kernel: i64,
            user: i64,
            dpc: i64,
            interrupt: i64,
            interrupt_count: u32,
        }
        #[link(name = "ntdll")]
        extern "system" {
            fn NtQuerySystemInformation(class: i32, info: *mut core::ffi::c_void, len: u32, ret: *mut u32) -> i32;
        }
        /// libuv uv_cpu_info (win): per-core times in ms, sys = kernel - idle, irq = interrupt;
        /// total = user + sys + idle + irq.
        pub fn per_cpu_times() -> Option<Vec<(f64, f64)>> {
            const SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION: i32 = 8;
            let n = super::ncpu().max(1);
            let mut buf = vec![ProcPerf::default(); n];
            let mut ret = 0u32;
            let len = (n * std::mem::size_of::<ProcPerf>()) as u32;
            // SAFETY: buf has room for `len` bytes; `ret` is a valid out-pointer.
            let st = unsafe {
                NtQuerySystemInformation(
                    SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION,
                    buf.as_mut_ptr().cast(),
                    len,
                    &mut ret,
                )
            };
            if st < 0 {
                return None;
            }
            let got = (ret as usize / std::mem::size_of::<ProcPerf>()).min(n);
            let ms = |x: i64| (x / 10000) as f64;
            Some(
                buf[..got]
                    .iter()
                    .map(|p| {
                        let (idle, sys) = (ms(p.idle), ms(p.kernel - p.idle));
                        (ms(p.user) + sys + idle + ms(p.interrupt), idle)
                    })
                    .collect(),
            )
        }
        pub fn loadavg() -> [f64; 3] {
            [0.0; 3]
        }
        pub fn mem() -> (f64, f64) {
            let mut m = MemoryStatusEx {
                length: std::mem::size_of::<MemoryStatusEx>() as u32,
                memory_load: 0,
                total_phys: 0,
                avail_phys: 0,
                total_page_file: 0,
                avail_page_file: 0,
                total_virtual: 0,
                avail_virtual: 0,
                avail_extended_virtual: 0,
            };
            // SAFETY: m is a valid MEMORYSTATUSEX with dwLength set.
            if unsafe { GlobalMemoryStatusEx(&mut m) } == 0 {
                return (0.0, 0.0);
            }
            (m.total_phys as f64, m.avail_phys as f64)
        }
        pub fn uptime_s() -> f64 {
            // SAFETY: no arguments.
            unsafe { GetTickCount64() as f64 / 1000.0 }
        }
    }

    #[cfg(not(any(unix, windows)))]
    mod sys {
        pub fn total_times() -> Option<(f64, f64)> {
            None
        }
        pub fn per_cpu_times() -> Option<Vec<(f64, f64)>> {
            None
        }
        pub fn loadavg() -> [f64; 3] {
            [0.0; 3]
        }
        pub fn mem() -> (f64, f64) {
            (0.0, 0.0)
        }
        pub fn uptime_s() -> f64 {
            0.0
        }
    }
}
