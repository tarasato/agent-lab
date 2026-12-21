//! Port of test/winsys.test.mjs (owner: sys): parseWinSnap on the shared fixture and the real
//! helper on Windows.

use agent_lab::winsys::*;
use serde_json::json;

fn line() -> String {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../test/fixtures/winsnap.json");
    std::fs::read_to_string(p).unwrap().trim().to_string()
}
const GIB: f64 = 1073741824.0;

#[test]
fn win_snap_processes_and_command_lines() {
    let s = parse_win_snap(&line(), 16.0 * GIB).unwrap();
    assert_eq!(s.t, 1797823598305.0);
    assert!(!s.quick);
    let ids: Vec<(i64, i64, &str)> = s.procs.iter().map(|p| (p.pid, p.ppid, p.comm.as_str())).collect();
    assert_eq!(
        ids,
        [
            (4, 0, "System"),
            (700, 600, "claude"),
            (710, 700, "bash"),
            (720, 710, "node"),
            (800, 600, "node"),
            (810, 800, "bash")
        ]
    );
    let n = s.procs.iter().find(|p| p.pid == 720).unwrap();
    assert_eq!(n.ticks, 3000.0);
    assert_eq!(n.rss, 20000.0);
    assert_eq!(n.start_ms, 1797823591000.0);
    assert_eq!(s.cmds.len(), 4);
    assert!(s.cmds[&800].contains("@anthropic-ai\\claude-code"));
    assert!(parse_win_snap("not json", 0.0).is_none());
    assert!(parse_win_snap("{\"v\":1}", 0.0).is_none());
    assert!(parse_win_snap("{\"v\":1,\"quick\":1,\"t\":5,\"procs\":[],\"cmd\":[]}", 0.0).unwrap().quick);
}

#[test]
fn win_snap_hardware() {
    let s = parse_win_snap(&line(), 16.0 * GIB).unwrap();
    let d: Vec<(&str, &str, Option<&str>, &str)> =
        s.disks.iter().map(|d| (d.c.name.as_str(), d.kind, d.model.as_deref(), d.mount.as_str())).collect();
    assert_eq!(d, [("disk0", "nvme", Some("Phison 512GB"), "C:"), ("disk1", "sata", Some("WD Blue SA510"), "D: E:")]);
    let n: Vec<(&str, &str, bool, Option<f64>)> =
        s.nets.iter().map(|x| (x.c.name.as_str(), x.kind, x.up, x.speed)).collect();
    assert_eq!(
        n,
        [
            ("Wi-Fi", "wifi", true, Some(1922.0)),
            ("Ethernet", "eth", false, None),
            ("vEthernet (WSL (Hyper-V firewall))", "virtual", true, Some(10000.0))
        ]
    );
    assert_eq!(s.cpu_model.as_deref(), Some("13th Gen Intel(R) Core(TM) i5-13420H"));
    assert_eq!(s.freq, [3843.0, 3990.0]);
    let m = s.mem_parts.clone().unwrap();
    assert_eq!((m.free, m.cache, m.kernel), (60000000.0, 6150000000.0, 1600000000.0));
    assert_eq!(m.apps + m.free + m.cache + m.kernel, 16.0 * GIB);
    assert!(parse_win_snap(&line(), 0.0).unwrap().mem_parts.is_none());
    assert_eq!(s.swaps.len(), 1);
    assert_eq!(
        s.swaps[0].to_value(),
        json!({"name": "C:\\pagefile.sys", "kind": "file", "size": 27648u64 * 1048576, "used": 228 * 1048576, "prio": 0})
    );
    assert_eq!(s.dimms.len(), 4);
    assert_eq!(
        s.dimms[0].to_value(),
        json!({"locator": "DIMM 0", "bank": "MC0 CH A", "size": 8589934592u64, "type": "DDR4", "speed": 3200, "conf": 3200,
               "maker": "Samsung", "part": "M471A1K43EB1-CWE", "rank": 1, "volt": 1.2})
    );
    assert_eq!(
        s.dimms[1].to_value(),
        json!({"locator": "ChannelB-DIMM1", "bank": "BANK 2", "size": 17179869184u64, "type": "DDR5", "speed": 5600, "conf": null,
               "maker": null, "part": null, "rank": null, "volt": null})
    );
    assert_eq!(s.dimms[3].locator, "DIMM 3");
    assert!(s.dimms[3].size.is_none());
    assert!(s.nv.as_deref().unwrap().contains("RTX 4050"));
}

#[test]
fn win_comm_and_ancestry() {
    assert_eq!(win_comm("node.exe"), "node");
    assert_eq!(win_comm("Claude.EXE"), "Claude");
    assert_eq!(win_comm("exe"), "exe");
    let s = parse_win_snap(&line(), 0.0).unwrap();
    assert_eq!(claude_ancestor_in(720, &s), 700);
    assert_eq!(claude_ancestor_in(810, &s), 800);
    assert_eq!(claude_ancestor_in(4, &s), 0);
    assert_eq!(claude_ancestor_in(9999, &s), 0);
}

#[test]
fn script_is_embedded_lf_only() {
    assert!(SCRIPT.contains("NtQuerySystemInformation"));
    assert!(!SCRIPT.contains('\r'));
    assert!(SCRIPT.len() < 30000);
}

#[cfg(windows)]
#[test]
fn real_helper_lists_this_process() {
    let mut h = WinHelper::new(1000, std::time::Duration::from_secs(30));
    let mut got = None;
    for _ in 0..400 {
        got = h.poll();
        if got.is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let (_, l) = got.expect("a snapshot within 40 s");
    let s = parse_win_snap(&l, 1.0).unwrap();
    let me = s.procs.iter().find(|p| p.pid == std::process::id() as i64).expect("this test process is listed");
    assert!(me.comm.starts_with("sys_win"));
    h.stop();
}
