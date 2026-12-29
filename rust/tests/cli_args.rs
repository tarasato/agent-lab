//! parseArgs / --help / banner pieces of server.mjs (ported from test/server.test.mjs
//! "parseArgs: demo scenarios" and test/live.test.mjs "--dev flag"), plus the binary's CLI behaviour.

use agent_lab::cli::{self, parse_args, Opts};
use std::path::{Path, PathBuf};
use std::process::Command;

fn p(a: &[&str]) -> Opts {
    parse_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>(), None, "/r".into()).unwrap()
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

/// Run `node -e <code>` in the repo root; None when node is not installed.
fn node(code: &str) -> Option<String> {
    let out = Command::new("node").args(["--input-type=module", "-e", code]).current_dir(repo_root()).output().ok()?;
    assert!(out.status.success(), "node failed: {}", String::from_utf8_lossy(&out.stderr));
    Some(String::from_utf8(out.stdout).unwrap())
}

#[test]
fn parse_args_demo_scenarios() {
    assert_eq!(p(&["--demo"]).demo.as_deref(), Some("default"));
    assert_eq!(p(&["--demo=swarm"]).demo.as_deref(), Some("swarm"));
    assert_eq!(p(&["--demo", "swarm"]).demo.as_deref(), Some("swarm"));
    assert_eq!(p(&["--demo=world"]).demo.as_deref(), Some("world"));
    assert_eq!(p(&["--demo", "world"]).demo.as_deref(), Some("world"));
    let o = p(&["--demo", "--lan"]);
    assert_eq!((o.demo.as_deref(), o.lan), (Some("default"), true));
    assert_eq!(p(&["--demo=nope"]).demo.as_deref(), Some("default"));
    assert_eq!(p(&["--demo="]).demo.as_deref(), Some("default"));
    assert_eq!(p(&[]).demo, None);
}

#[test]
fn parse_args_dev_tail_help() {
    assert!(p(&["--dev"]).dev);
    assert!(!p(&[]).dev);
    let t = p(&["--tail", "my-proj", "--quiet"]);
    assert!(t.tail && t.quiet);
    assert_eq!(t.project.as_deref(), Some("my-proj"));
    assert_eq!(p(&["--tail", "--dev"]).project, None, "an option after --tail is not a project");
    assert_eq!(p(&["--tail", "-x"]).project.as_deref(), Some("-x"), "only -- counts as an option");
    assert_eq!(p(&["--tail", ""]).project, None);
    assert!(p(&["-h"]).help && p(&["--help"]).help);
    assert_eq!(p(&["--projects-root", "/tmp/x"]).projects_root, PathBuf::from("/tmp/x"));
    assert_eq!(p(&[]).projects_root, PathBuf::from("/r"));
    assert_eq!(p(&["--port", "6870", "--port", "6871"]).port, 6871, "last one wins");
    let env = |v: &str| parse_args(&[], Some(v), "/r".into()).unwrap().port;
    assert_eq!(env("6801"), 6801);
    assert_eq!(env("nope"), 6767);
    assert_eq!(env("0"), 6767);
}

#[test]
fn parse_args_hidden_flags() {
    let o = p(&[
        "--root",
        "/repo",
        "--proc-root",
        "/fx/proc",
        "--sys-root",
        "/fx/sys",
        "--test-clock",
        "--sync-ms",
        "250",
        "--agent-idle-ms",
        "1000",
    ]);
    assert_eq!(o.root.as_deref(), Some(Path::new("/repo")));
    assert_eq!(o.proc_root.as_deref(), Some(Path::new("/fx/proc")));
    assert_eq!(o.sys_root.as_deref(), Some(Path::new("/fx/sys")));
    assert!(o.test_clock);
    assert_eq!((o.sync_ms, o.agent_idle_ms), (Some(250.0), Some(1000.0)));
}

/// The same argv through Node's parseArgs and ours.
#[test]
fn parse_args_matches_node() {
    let cases: &[&[&str]] = &[
        &[],
        &["--demo"],
        &["--demo", "swarm", "--lan"],
        &["--demo", "x"],
        &["--demo=swarm"],
        &["--demo=world"],
        &["--demo", "world", "--port", "6871"],
        &["--demo=bogus", "--dev"],
        &["--tail"],
        &["--tail", "proj-a", "--quiet"],
        &["--tail", "--lan"],
        &["--lan", "--lan-output"],
        &["--port", "6870", "--projects-root", "/tmp/pr"],
        &["--sounds", "/tmp/s", "--lan", "--lan-all"],
        &["--sounds"],
        &["--lan", "--pwd", "ก b"],
        &["--port", " 0x1AD6 "],
        &["-h"],
    ];
    let json = serde_json::to_string(cases).unwrap();
    let code = format!(
        "process.env.AGENT_LAB_PORT='';delete process.env.AGENT_LAB_PWD;const {{parseArgs}}=await import('./server.mjs');\
         for (const a of {json}) {{ const o=parseArgs(a); console.log(JSON.stringify([o.port,o.lan,o.lanOutput,o.lanAll,o.demo||null,o.tail,o.project,o.quiet,o.dev,!!o.help,a.includes('--projects-root')?o.projectsRoot:null,o.sounds??null,o.pwd])); }}"
    );
    let Some(out) = node(&code) else {
        eprintln!("node not found: skipped");
        return;
    };
    for (a, line) in cases.iter().zip(out.lines()) {
        let o = p(a);
        let pr = a.contains(&"--projects-root").then(|| o.projects_root.to_string_lossy().into_owned());
        let ours = serde_json::json!([
            o.port,
            o.lan,
            o.lan_output,
            o.lan_all,
            o.demo,
            o.tail,
            o.project,
            o.quiet,
            o.dev,
            o.help,
            pr,
            o.sounds,
            o.pwd
        ]);
        let theirs: serde_json::Value = serde_json::from_str(line).unwrap();
        assert_eq!(ours, theirs, "argv {a:?}");
    }
}

#[test]
fn lan_addresses_match_node() {
    let Some(out) = node(
        "import os from 'node:os';const out=[];for (const l of Object.values(os.networkInterfaces())) for (const n of l||[]) if (n.family==='IPv4'&&!n.internal) out.push(n.address);console.log(JSON.stringify(out));",
    ) else {
        eprintln!("node not found: skipped");
        return;
    };
    let theirs: Vec<String> = serde_json::from_str(out.trim()).unwrap();
    assert_eq!(cli::lan_addresses(), theirs);
}

fn bin() -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_agent-lab"));
    c.env_remove("NODE_CHANNEL_FD").env_remove("AGENT_LAB_PORT");
    c
}

#[test]
fn help_prints_the_usage_line() {
    for flag in ["--help", "-h"] {
        let out = bin().args(["--port", "nope", flag]).output().unwrap();
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout), format!("{}\n", cli::USAGE));
    }
    if let Ok(out) = Command::new("node").args(["server.mjs", "--help"]).current_dir(repo_root()).output() {
        assert_eq!(String::from_utf8_lossy(&out.stdout), format!("{}\n", cli::USAGE), "same text as server.mjs");
    }
}

#[test]
fn bad_port_exits_1() {
    let out = bin().args(["--port", "70000"]).output().unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        "options.port should be >= 0 and < 65536. Received type number (70000).\n"
    );
}

#[test]
fn tail_without_a_project_exits_1() {
    let dir = std::env::temp_dir().join(format!("agentlab-cli-empty-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let out = bin()
        .args(["--tail", "--port", "6885", "--projects-root"])
        .arg(&dir)
        .arg("--root")
        .arg(repo_root())
        .output()
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        format!("no Claude Code project transcripts found under {}\n", dir.display())
    );
    assert!(out.stdout.is_empty(), "no banner");
}
