//! Port of the parser / classify / link / pick checks in test/sysmon.test.mjs (owner: sys).

use agent_lab::sources::LabAgent;
use agent_lab::sysparse::*;
use indexmap::IndexMap;
use serde_json::json;

pub const STAT_A: &str = "cpu  100 0 100 800 0 0 0 0 0 0
cpu0 50 0 50 400 0 0 0 0 0 0
cpu1 50 0 50 400 0 0 0 0 0 0
intr 12345
btime 1700000000
processes 999
";
pub const STAT_B: &str = "cpu  250 0 150 900 0 0 0 0 0 0
cpu0 150 0 100 450 0 0 0 0 0 0
cpu1 100 0 50 450 0 0 0 0 0 0
btime 1700000000
";

#[test]
fn proc_stat_per_core_busy_and_boot_time() {
    let a = parse_proc_stat(STAT_A);
    let b = parse_proc_stat(STAT_B);
    assert_eq!(a.btime, 1700000000.0);
    assert_eq!(a.cpus.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["cpu", "cpu0", "cpu1"]);
    let p = cpu_percents(&a.cpus, &b.cpus);
    assert_eq!(p.total, 66.7); // 200 busy of 300
    assert_eq!(p.cores, [75.0, 50.0]);
    assert_eq!(cpu_percents(&[], &b.cpus).cores, [0.0, 0.0], "no baseline: zeros, never NaN");
}

#[test]
fn meminfo_and_loadavg() {
    let m = parse_meminfo("MemTotal:       16000000 kB\nMemFree:  1000 kB\nMemAvailable:    4000000 kB\nSwapTotal:  2000000 kB\nSwapFree:   1500000 kB\nActive(anon): 12 kB\n");
    assert_eq!(m.total, 16000000.0 * 1024.0);
    assert_eq!(m.used, 12000000.0 * 1024.0);
    assert_eq!(m.swap_used, 500000.0 * 1024.0);
    let old = parse_meminfo("MemTotal: 100 kB\nMemFree: 10 kB\nBuffers: 5 kB\nCached: 25 kB\n"); // no MemAvailable
    assert_eq!(old.used, 60.0 * 1024.0);
    assert_eq!(parse_loadavg("0.52 1.10 2.00 3/1920 4242\n"), Some([0.52, 1.1, 2.0]));
    assert_eq!(parse_loadavg(""), None);
}

#[test]
fn net_dev_skips_loopback_and_bridges_diskstats_whole_disks_only() {
    let net = "Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999    100    0    0    0     0          0         0 9999999     100    0    0    0     0       0          0
enp5s0: 1000     10    0    0    0     0          0         0     2000      20    0    0    0     0       0          0
wlan0:500 5 0 0 0 0 0 0 700 7 0 0 0 0 0 0
docker0: 777 1 0 0 0 0 0 0 777 1 0 0 0 0 0 0
vethab12: 777 1 0 0 0 0 0 0 777 1 0 0 0 0 0 0
";
    assert_eq!(parse_net_dev(net), (1500.0, 2700.0));
    let disk = "   8       0 sda 133 0 100 1325 0 0 10 0 0 965 1325 0 0 0 0 0 0
   8       1 sda1 61 0 100 665 0 0 10 0 0 478 665 0 0 0 0 0 0
 259       0 nvme1n1 57108 16799 1000 18698 148646 49780 2000 559049 0 42059 578449 0 0 0 0 2601 701
 259       2 nvme1n1p1 66 0 1000 9 0 0 2000 0 0 9 9 0 0 0 0 0 0
   7       0 loop0 5 0 999 0 0 0 0 0 0 0 0
";
    assert_eq!(parse_diskstats(disk), (1100.0 * 512.0, 2010.0 * 512.0));
    assert_eq!(rate(1000.0, 3000.0, 2000.0), 1000.0);
    assert_eq!(rate(3000.0, 1000.0, 1000.0), 0.0, "counter reset → 0");
}

#[test]
fn pid_stat_comm_with_spaces_and_parens() {
    let s = parse_pid_stat(
        "4242 (npm test (x)) S 4200 4242 4200 0 -1 4194304 100 0 0 0 150 50 0 0 20 0 1 0 763940 6414336 568 1844 0",
    )
    .unwrap();
    assert_eq!(
        (s.pid, s.comm.as_str(), s.state.as_str(), s.ppid, s.ticks, s.start),
        (4242, "npm test (x)", "S", 4200, 200.0, 763940.0)
    );
    assert_eq!(parse_pid_stat("garbage"), None);
}

#[test]
fn process_names_first_word_only() {
    assert_eq!(proc_name("node-MainThread"), "node");
    assert_eq!(proc_name("npm test --token=abc"), "npm");
    assert_eq!(proc_name("  "), "?");
    assert_eq!(proc_name("kworker/u48:9-a"), "kworkeru48:9-a");
    assert!(looks_like_test("npm test"));
    assert!(looks_like_test("flutter_tester"));
    assert!(!looks_like_test("node"));
    assert!(!looks_like_test("attestd"));
    assert!(is_claude_proc("claude", ""));
    assert!(is_claude_proc("node", "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"));
    assert!(!is_claude_proc("node", "node server.mjs"));
    assert_eq!(RUNNER_NAMES.len(), 26);
}

fn p(pid: i64, ppid: i64, comm: &str, claude: bool) -> ProcInfo {
    ProcInfo { pid, ppid, comm: comm.into(), claude, ..Default::default() }
}

fn tag(role: &str, root: i64, shell: i64, test: bool) -> ProcTag {
    ProcTag { role: role.into(), root, shell, test }
}

#[test]
fn classify_claude_shells_tests_and_dev_tools() {
    // claude(100) → bash(200) → npm test(201) → node(202); claude → bash(300) → sleep(301)
    let tree = [
        p(1, 0, "systemd", false),
        p(90, 1, "bash", false),
        p(100, 90, "claude", true),
        p(200, 100, "bash", false),
        p(201, 200, "npm test", false),
        p(202, 201, "node-MainThread", false),
        p(300, 100, "bash", false),
        p(301, 300, "sleep", false),
        p(500, 1, "chromium", false),
        p(600, 1, "sshd", false),
    ];
    let t = classify_procs(&tree);
    assert_eq!(t[&100].role, "claude");
    assert_eq!(t[&202], tag("agent", 100, 200, true));
    assert_eq!(t[&200], tag("agent", 100, 200, false));
    assert_eq!(t[&301], tag("agent", 100, 300, false));
    assert_eq!(t[&500].role, "runner");
    assert_eq!(t[&600].role, "");
    assert_eq!(t[&90].role, "");
    assert_eq!(t.keys().copied().collect::<Vec<_>>(), [1, 90, 100, 200, 201, 202, 300, 301, 500, 600]);
}

fn ag(sid: &str, aid: &str, tool: &str, station: &str, status: &str, since: f64, summary: &str) -> LabAgent {
    LabAgent {
        sid: sid.into(),
        aid: aid.into(),
        tool: tool.into(),
        station: station.into(),
        status: status.into(),
        since,
        summary: summary.into(),
    }
}

fn sh(shell: i64, root: i64, start_ms: f64, cmd: &str) -> Shell {
    Shell { shell, root, start_ms, cmd: cmd.into() }
}

fn link(sid: &str, aid: &str) -> Link {
    Link { sid: sid.into(), aid: aid.into() }
}

fn ls(
    shells: &[Shell],
    agents: &[LabAgent],
    sid_root: &IndexMap<String, i64>,
    sticky: &mut IndexMap<i64, StickyLink>,
) -> IndexMap<i64, Link> {
    link_shells(shells, agents, sid_root, sticky, 2000.0, 5000.0)
}

#[test]
fn link_shells_closest_bash_call_per_session() {
    let mut agents = vec![
        ag("S", "main", "Read", "microscope", "working", 1000.0, ""),
        ag("S", "impl-a2", "Bash", "centrifuge", "working", 10_000.0, ""),
        ag("S", "rev-b1", "Bash", "flask", "working", 12_500.0, ""),
        ag("S", "gone", "Bash", "flask", "done", 10_100.0, ""),
        ag("T", "other", "Bash", "flask", "working", 10_050.0, ""),
    ];
    let mut sticky = IndexMap::new();
    let sid_root: IndexMap<String, i64> = [("S".to_string(), 100), ("T".to_string(), 999)].into_iter().collect();
    let l = ls(&[sh(200, 100, 10_040.0, ""), sh(300, 100, 12_400.0, "")], &agents, &sid_root, &mut sticky);
    assert_eq!(l.get(&200), Some(&link("S", "impl-a2")), "not the done agent, not the other Claude Code session");
    assert_eq!(l.get(&300), Some(&link("S", "rev-b1")));
    // the agent moves on (background test keeps running): the link sticks while the shell lives
    agents[1].tool = "Edit".into();
    agents[1].station = "computer".into();
    assert_eq!(
        ls(&[sh(200, 100, 10_040.0, "")], &agents, &sid_root, &mut sticky).get(&200),
        Some(&link("S", "impl-a2"))
    );
    assert!(!sticky.contains_key(&300), "finished shells are forgotten");
    // too far apart in time: no guess
    assert_eq!(ls(&[sh(400, 100, 60_000.0, "")], &agents, &sid_root, &mut IndexMap::new()).len(), 0);
    // unknown Claude Code pid for a session (tail mode): timing alone decides
    assert_eq!(
        ls(&[sh(500, 7, 10_060.0, "")], &agents, &IndexMap::new(), &mut IndexMap::new()).get(&500),
        Some(&link("T", "other"))
    );
}

#[test]
fn link_shells_parallel_agents_told_apart_by_command_head() {
    let agents = [
        ag("S", "impl-a2", "Bash", "centrifuge", "working", 5000.0, "npm test"),
        ag("S", "rev-b1", "Bash", "flask", "working", 5000.0, "flutter analyze"),
    ];
    let shells = [
        sh(10, 1, 5050.0, "/bin/bash -c -l eval 'cd app && flutter analyze 2>&1 | tail -5'"),
        sh(11, 1, 5040.0, "/bin/bash -c -l eval 'npm test --silent'"),
    ];
    let l = ls(&shells, &agents, &IndexMap::new(), &mut IndexMap::new());
    assert_eq!(l[&10].aid, "rev-b1");
    assert_eq!(l[&11].aid, "impl-a2");
    assert!(cmd_matches("git push", "bash -c \"git -C x push\" ; git push origin"));
    assert!(!cmd_matches("npm test", "bash -c \"npm install\""));
    assert!(!cmd_matches("node", "bash -c \"nodemon x\""));
    assert!(!cmd_matches("", "anything"));
    assert!(cmd_matches("pytest", "/bin/bash -c pytest"));
}

#[test]
fn link_shells_background_run_and_parallel_calls_of_one_agent() {
    let mut a1 = ag("S", "impl-a2", "Bash", "flask", "working", 0.0, "npm run");
    let mut sticky = IndexMap::new();
    let none = IndexMap::new();
    // the dev server starts in the background
    let l = ls(&[sh(10, 1, 100.0, "bash -c npm run dev")], std::slice::from_ref(&a1), &none, &mut sticky);
    assert_eq!(l.get(&10), Some(&link("S", "impl-a2")));
    // 60 s later the same agent runs the tests: both shells belong to it
    a1.since = 60_000.0;
    a1.summary = "npm test".into();
    a1.station = "centrifuge".into();
    let l = ls(
        &[sh(10, 1, 100.0, "bash -c npm run dev"), sh(20, 1, 60_100.0, "bash -c npm test")],
        std::slice::from_ref(&a1),
        &none,
        &mut sticky,
    );
    let mut e: Vec<_> = l.into_iter().collect();
    e.sort_by_key(|(k, _)| *k);
    assert_eq!(e, vec![(10, link("S", "impl-a2")), (20, link("S", "impl-a2"))]);
    // a shell that showed up a sample later for the same tool call still links (sticky of THIS call)
    let l = ls(&[sh(20, 1, 60_100.0, ""), sh(21, 1, 60_200.0, "")], std::slice::from_ref(&a1), &none, &mut sticky);
    assert_eq!(l[&21].aid, "impl-a2");
    // parallel Bash calls in one message (only the last command head is shown)
    let solo = [ag("S", "rev-b1", "Bash", "flask", "working", 5000.0, "git status")];
    let p = ls(
        &[sh(30, 1, 4990.0, "bash -c git log"), sh(31, 1, 5010.0, "bash -c git status")],
        &solo,
        &none,
        &mut IndexMap::new(),
    );
    assert_eq!(p[&30].aid, "rev-b1");
    assert_eq!(p[&31].aid, "rev-b1");
    // two agents in the same moment, three shells: the extra one goes only where its command head matches
    let two = [
        ag("S", "impl-a1", "Bash", "centrifuge", "working", 5000.0, "npm test"),
        ag("S", "impl-a2", "Bash", "flask", "working", 5000.0, "flutter analyze"),
    ];
    let t = ls(
        &[
            sh(40, 1, 5010.0, "bash -c npm test"),
            sh(41, 1, 5020.0, "bash -c flutter analyze"),
            sh(42, 1, 5030.0, "bash -c ls"),
        ],
        &two,
        &none,
        &mut IndexMap::new(),
    );
    assert_eq!(t[&40].aid, "impl-a1");
    assert_eq!(t[&41].aid, "impl-a2");
    assert!(!t.contains_key(&42), "ambiguous between two agents: no guess");
}

fn row(pid: i64, name: &str, cpu: f64, role: &str, test: bool, l: Option<Link>) -> ProcRow {
    ProcRow { pid, name: name.into(), cpu, role: role.into(), test, link: l }
}

#[test]
fn pick_procs_busiest_plus_busy_or_linked_capped() {
    let mut rows: Vec<ProcRow> =
        (0..30).map(|i| row(1000 + i, &format!("p{i}"), 50.0 - i as f64, "", false, None)).collect();
    rows.push(row(5, "node", 0.0, "agent", true, Some(link("S", "a"))));
    rows.push(row(6, "claude", 0.1, "claude", false, None));
    rows.push(row(7, "sleep", 0.0, "agent", false, None));
    let out = pick_procs(&rows, 5, 8, 0.5);
    assert_eq!(out.len(), 7);
    assert_eq!(out[0].pid, 1000);
    assert!(out.iter().any(|r| r.pid == 5) && out.iter().any(|r| r.pid == 6));
    assert!(!out.iter().any(|r| r.pid == 7), "idle unlinked helpers stay out");
}

fn gpu_nulls(
    name: &str,
    busy: serde_json::Value,
    used: serde_json::Value,
    total: serde_json::Value,
) -> serde_json::Value {
    json!({"name": name, "busy": busy, "vramUsed": used, "vramTotal": total, "vendor": null, "model": null, "memBusy": null, "gttUsed": null, "gttTotal": null,
        "sclk": null, "sclkMax": null, "mclk": null, "mclkMax": null, "enc": null, "dec": null, "encShared": false, "temp": null, "tempHot": null, "tempMem": null,
        "power": null, "powerCap": null, "fan": null, "fanMax": null, "fanPct": null, "procs": []})
}

#[test]
fn gpu_sysfs_values() {
    let f = |b: Option<&str>, u: Option<&str>, t: Option<&str>| GpuFiles {
        busy: b.map(String::from),
        vram_used: u.map(String::from),
        vram_total: t.map(String::from),
        ..Default::default()
    };
    assert_eq!(
        parse_gpu("card0", &f(Some("7\n"), Some("1024\n"), Some("8192\n"))),
        Some(gpu_nulls("card0", json!(7), json!(1024), json!(8192)))
    );
    assert_eq!(
        parse_gpu("card1", &f(None, None, Some("4096"))),
        Some(gpu_nulls("card1", json!(null), json!(null), json!(4096)))
    );
    assert_eq!(parse_gpu("card2", &f(None, None, None)), None, "no amdgpu files: no GPU row");
}

#[test]
fn nvtop_fdinfo_and_proc_rows() {
    let c = parse_fdinfo("drm-driver:\tamdgpu\ndrm-client-id:\t20\ndrm-pdev:\t0000:03:00.0\ndrm-memory-vram:\t95168 KiB\ndrm-engine-gfx:\t2000000000 ns\ndrm-engine-dec:\t5 ns\ndrm-engine-sdma:\t9 ns\n").unwrap();
    assert_eq!((c.client.as_str(), c.vram, c.gpu_ns, c.media_ns), ("20", Some(95168.0 * 1024.0), Some(2e9), Some(5.0)));
    assert_eq!(parse_fdinfo("pos: 0\n"), None);
    let cl = |pid: i64, g: f64, prev: Option<f64>| GpuClient {
        card: "card0".into(),
        pid,
        name: "x".into(),
        vram: Some(1.0),
        gtt: None,
        gpu_ns: Some(g),
        media_ns: None,
        prev: prev.map(|p| (Some(p), None, 0.0)),
    };
    let rows = gpu_proc_rows(&[cl(7, 3e9, Some(1.5e9)), cl(9, 1e9, None)], 2000.0, 16);
    assert_eq!((rows[0].pid, rows[0].gpu), (7, Some(75.0)));
    assert_eq!((rows[1].pid, rows[1].gpu), (9, None));
    assert_eq!(
        pci_name("1002  AMD\n\t7590  Navi 44 [Radeon RX 9060 XT]\n", "1002", "7590").as_deref(),
        Some("AMD Radeon RX 9060 XT")
    );
}
