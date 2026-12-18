//! Port of the sampler checks in test/sysmon.test.mjs (owner: sys): a fake /proc + /sys tree in a
//! temp dir, baseline None then one sample; claude_ancestor; the non-Linux fallback.

use agent_lab::sources::LabAgent;
use agent_lab::sysmon::{claude_ancestor, Sampler, SamplerOpts};
use indexmap::IndexMap;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

const STAT_A: &str = "cpu  100 0 100 800 0 0 0 0 0 0
cpu0 50 0 50 400 0 0 0 0 0 0
cpu1 50 0 50 400 0 0 0 0 0 0
intr 12345
btime 1700000000
processes 999
";
const STAT_B: &str = "cpu  250 0 150 900 0 0 0 0 0 0
cpu0 150 0 100 450 0 0 0 0 0 0
cpu1 100 0 50 450 0 0 0 0 0 0
btime 1700000000
";

struct P {
    pid: i64,
    ppid: i64,
    comm: &'static str,
    cmdline: Option<&'static str>,
    ticks: u64,
    start: u64,
}

/// A temp dir removed on drop.
struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Self {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("lab-proc-{tag}-{}-{n}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        Tmp(d)
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fake_proc(dir: &Path, stat: &str, procs: &[P]) {
    fs::create_dir_all(dir.join("net")).unwrap();
    fs::write(dir.join("stat"), stat).unwrap();
    fs::write(dir.join("meminfo"), "MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n")
        .unwrap();
    fs::write(dir.join("loadavg"), "1.00 0.50 0.25 1/100 9\n").unwrap();
    fs::write(dir.join("uptime"), "1.00 0.50\n").unwrap(); // booted 1 s before the sample clock
    fs::write(dir.join("net").join("dev"), "h\nh\neth0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n").unwrap();
    fs::write(dir.join("diskstats"), "8 0 sda 0 0 0 0 0 0 0 0 0 0 0\n").unwrap();
    for p in procs {
        let d = dir.join(p.pid.to_string());
        fs::create_dir_all(&d).unwrap();
        fs::write(
            d.join("stat"),
            format!(
                "{} ({}) S {} 1 1 0 -1 0 0 0 0 0 {} 0 0 0 20 0 1 0 {} 0 0",
                p.pid, p.comm, p.ppid, p.ticks, p.start
            ),
        )
        .unwrap();
        fs::write(d.join("cmdline"), p.cmdline.unwrap_or(p.comm)).unwrap();
    }
}

fn base() -> Vec<P> {
    vec![
        P {
            pid: 100,
            ppid: 1,
            comm: "node-MainThread",
            cmdline: Some("node\0/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js\0--secret-flag"),
            ticks: 0,
            start: 10,
        },
        P { pid: 200, ppid: 100, comm: "bash", cmdline: None, ticks: 0, start: 10000 },
        P { pid: 201, ppid: 200, comm: "npm test", cmdline: None, ticks: 0, start: 10001 },
        P {
            pid: 202,
            ppid: 201,
            comm: "node-MainThread",
            cmdline: Some("node\0--test\0SECRET_TOKEN=abc"),
            ticks: 0,
            start: 10002,
        },
    ]
}

#[test]
fn sampler_on_fixture_proc_and_sys() {
    let root = Tmp::new("s");
    let (proc_, sys) = (root.0.join("proc"), root.0.join("sys"));
    // sample(2000) with uptime 1.00 → boot at 1000 ms; the shell starts 100 s (10000 jiffies) after boot
    fake_proc(&proc_, STAT_A, &base());
    let card = |n: &str| sys.join("class").join("drm").join(n).join("device");
    fs::create_dir_all(card("card0")).unwrap();
    fs::write(card("card0").join("gpu_busy_percent"), "42\n").unwrap();
    fs::create_dir_all(card("card1")).unwrap(); // no amdgpu files
    let shell_ms = 1000.0 + 100.0 * 1000.0;
    let agents = [LabAgent {
        sid: "S".into(),
        aid: "impl-a2".into(),
        tool: "Bash".into(),
        station: "centrifuge".into(),
        status: "working".into(),
        since: shell_ms + 300.0,
        summary: String::new(),
    }];
    let sid_root: IndexMap<String, i64> = [("S".to_string(), 100)].into_iter().collect();
    let mut s = Sampler::new(SamplerOpts { proc_root: proc_.clone(), sys_root: sys.clone(), platform: "linux".into() });
    assert!(s.linux);
    assert_eq!(s.sample(1000.0, &agents, &sid_root), None, "first call = baseline");
    let mut next = base();
    next[3].ticks = 80;
    fake_proc(&proc_, STAT_B, &next);
    let d = s.sample(2000.0, &agents, &sid_root).unwrap();
    let keys: Vec<&str> = d.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        ["t", "platform", "cpu", "cores", "load", "mem", "net", "disk", "gpu", "uptime", "procs", "nproc"]
    );
    assert_eq!(d["cpu"]["total"], json!(66.7));
    // os.cpus().length of the host, not of the fixture (Node reads the real system there too)
    assert_eq!(d["cores"], json!(agent_lab::sysmon::host_cores()));
    assert_eq!(d["load"], json!([1, 0.5, 0.25]));
    assert_eq!(d["mem"]["used"], json!(600 * 1024));
    assert_eq!(d["gpu"], json!([{"name": "card0", "busy": 42, "vramUsed": null, "vramTotal": null}]));
    assert_eq!(d["uptime"], json!(1));
    assert_eq!(d["nproc"], json!(4));
    let procs = d["procs"].as_array().unwrap();
    let find = |pid: i64| procs.iter().find(|p| p["pid"] == json!(pid)).unwrap();
    assert_eq!(
        find(202),
        &json!({"pid": 202, "name": "node", "cpu": 80, "role": "agent", "test": true, "link": {"sid": "S", "aid": "impl-a2"}})
    );
    assert_eq!(
        find(100)["link"],
        json!({"sid": "S", "aid": "main"}),
        "Claude Code itself = the Lab Head of its session"
    );
    let text = agent_lab::js::stringify(&d);
    for bad in ["SECRET", "secret-flag", "--test", "cli.js", "npm test"] {
        assert!(!text.contains(bad), "no command lines or titles leave the server: {bad}");
    }
    assert!(
        text.starts_with(&format!(
            r#"{{"t":2000,"platform":"linux","cpu":{{"total":66.7,"cores":[75,50]}},"cores":{},"#,
            agent_lab::sysmon::host_cores()
        )),
        "{text}"
    );
    assert_eq!(claude_ancestor(202, &proc_), 100);
    assert_eq!(claude_ancestor(999, &proc_), 0);
    assert_eq!(claude_ancestor(1, &proc_), 0);
}

#[test]
fn claude_ancestor_walks_up_from_a_hook_shell() {
    let root = Tmp::new("a");
    let proc_ = root.0.join("proc");
    let procs = [
        P { pid: 100, ppid: 1, comm: "claude", cmdline: None, ticks: 0, start: 10 },
        P { pid: 150, ppid: 100, comm: "sh", cmdline: None, ticks: 0, start: 9000 },
        P { pid: 151, ppid: 150, comm: "node", cmdline: Some("node\0hook.mjs"), ticks: 0, start: 9001 },
    ];
    fake_proc(&proc_, STAT_A, &procs);
    assert_eq!(claude_ancestor(151, &proc_), 100);
    assert_eq!(claude_ancestor(150, &proc_), 100);
    assert_eq!(claude_ancestor(100, &proc_), 100);
}

#[test]
fn sampler_degrades_on_other_platforms() {
    let mut s = Sampler::new(SamplerOpts {
        proc_root: "/nonexistent".into(),
        sys_root: "/nonexistent".into(),
        platform: "darwin".into(),
    });
    assert!(!s.linux);
    assert_eq!(s.sample(0.0, &[], &IndexMap::new()), None);
    let d = s.sample(1000.0, &[], &IndexMap::new()).unwrap();
    assert_eq!(d["platform"], "darwin");
    let n = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    assert_eq!(d["cpu"]["cores"].as_array().unwrap().len(), n);
    assert_eq!(d["cores"], json!(agent_lab::sysmon::host_cores()));
    assert!(d["mem"]["total"].as_f64().unwrap() > 0.0);
    assert_eq!(json!([d["procs"], d["gpu"], d["net"], d["disk"]]), json!([[], [], null, null]));
    let keys: Vec<&str> = d.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        ["t", "platform", "cpu", "cores", "load", "mem", "net", "disk", "gpu", "procs", "nproc", "uptime"]
    );
}
