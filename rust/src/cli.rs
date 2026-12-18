//! Command line (owner: cli-dev). Port of parseArgs() + main()'s banner / help in server.mjs,
//! plus hidden flags for the parity harness and root discovery.

use std::path::{Path, PathBuf};

pub const DEMO_SCENARIOS: &[&str] = &["default", "swarm"];
pub const DEFAULT_PORT: u16 = 6767;
pub const USAGE: &str =
    "agent-lab [--port 6767] [--lan] [--demo[=default|swarm]] [--tail [project-folder]] [--projects-root dir] [--dev]";

/// Parsed options (parseArgs + hidden test flags).
#[derive(Clone, Debug, PartialEq)]
pub struct Opts {
    pub port: u16,
    pub lan: bool,
    /// Some("default" | "swarm") with --demo
    pub demo: Option<String>,
    pub tail: bool,
    pub project: Option<String>,
    pub projects_root: PathBuf,
    pub quiet: bool,
    pub dev: bool,
    pub help: bool,
    // hidden
    pub root: Option<PathBuf>,
    pub proc_root: Option<PathBuf>,
    pub sys_root: Option<PathBuf>,
    pub test_clock: bool,
    pub sync_ms: Option<f64>,
    pub agent_idle_ms: Option<f64>,
}

/// `Number(process.env.AGENT_LAB_PORT) || 6767`.
pub fn env_port(v: Option<&str>) -> u16 {
    v.and_then(|s| s.trim().parse::<u16>().ok()).filter(|p| *p != 0).unwrap_or(DEFAULT_PORT)
}

/// `parseArgs(argv)`. `port_env` = $AGENT_LAB_PORT, `projects_root` = default projects root.
/// Err for a --port value Node would fail to listen on.
pub fn parse_args(argv: &[String], port_env: Option<&str>, projects_root: PathBuf) -> Result<Opts, String> {
    let mut o = Opts {
        port: env_port(port_env),
        lan: false,
        demo: None,
        tail: false,
        project: None,
        projects_root,
        quiet: false,
        dev: false,
        help: false,
        root: None,
        proc_root: None,
        sys_root: None,
        test_clock: false,
        sync_ms: None,
        agent_idle_ms: None,
    };
    let mut i = 0;
    let next = |i: &mut usize| -> Option<String> {
        *i += 1;
        argv.get(*i).cloned()
    };
    while i < argv.len() {
        let a = argv[i].as_str();
        match a {
            "--port" => {
                let v = next(&mut i).unwrap_or_default();
                o.port = v.trim().parse::<u16>().map_err(|_| format!("invalid --port value: {v:?}"))?;
            }
            "--lan" => o.lan = true,
            "--demo" => {
                o.demo = Some("default".into());
                if let Some(n) = argv.get(i + 1).filter(|n| DEMO_SCENARIOS.contains(&n.as_str())) {
                    o.demo = Some(n.clone());
                    i += 1;
                }
            }
            "--tail" => {
                o.tail = true;
                if let Some(n) = argv.get(i + 1).filter(|n| !n.is_empty() && !n.starts_with("--")) {
                    o.project = Some(n.clone());
                    i += 1;
                }
            }
            "--projects-root" => o.projects_root = next(&mut i).unwrap_or_default().into(),
            "--quiet" => o.quiet = true,
            "--dev" => o.dev = true,
            "--help" | "-h" => o.help = true,
            "--root" => o.root = next(&mut i).map(PathBuf::from),
            "--proc-root" => o.proc_root = next(&mut i).map(PathBuf::from),
            "--sys-root" => o.sys_root = next(&mut i).map(PathBuf::from),
            "--test-clock" => o.test_clock = true,
            "--sync-ms" => o.sync_ms = next(&mut i).and_then(|v| v.parse().ok()),
            "--agent-idle-ms" => o.agent_idle_ms = next(&mut i).and_then(|v| v.parse().ok()),
            _ => {
                if let Some(x) = a.strip_prefix("--demo=") {
                    o.demo = Some(if DEMO_SCENARIOS.contains(&x) { x } else { "default" }.into());
                }
            }
        }
        i += 1;
    }
    Ok(o)
}

/// Does `dir` look like the repo root (public/index.html + lib/state.mjs)?
pub fn is_repo_root(dir: &Path) -> bool {
    dir.join("public").join("index.html").is_file() && dir.join("lib").join("state.mjs").is_file()
}

/// Repo root: --root, then $AGENT_LAB_ROOT, then walk up from the exe, then cwd.
pub fn find_root(cli: Option<&Path>, env: Option<&Path>, exe: Option<&Path>, cwd: &Path) -> PathBuf {
    if let Some(p) = cli.or(env) {
        return p.to_path_buf();
    }
    if let Some(exe) = exe {
        let mut d = exe.parent();
        while let Some(dir) = d {
            if is_repo_root(dir) {
                return dir.to_path_buf();
            }
            d = dir.parent();
        }
    }
    cwd.to_path_buf()
}

/// `Agent Lab running: http://localhost:P  (mode: hooks + tail, project X)`.
pub fn banner(port: u16, modes: &[String], project: Option<&str>) -> String {
    let p = project.map(|p| format!(", project {p}")).unwrap_or_default();
    format!("Agent Lab running: http://localhost:{port}  (mode: {}{p})", modes.join(" + "))
}

/// The two --lan lines printed after the banner.
pub fn lan_lines(port: u16, addrs: &[String]) -> [String; 2] {
    let urls: Vec<String> = addrs.iter().map(|a| format!("http://{a}:{port}")).collect();
    [
        format!("LAN mode: viewable from other devices at {}", urls.join(" , ")),
        "(hook posts are still accepted from this machine only)".to_string(),
    ]
}

/// Non-internal IPv4 addresses (`os.networkInterfaces()`). TODO(cli-dev): getifaddrs on unix.
pub fn lan_addresses() -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(a: &[&str]) -> Opts {
        parse_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>(), None, "/r".into()).unwrap()
    }

    #[test]
    fn parses_like_node() {
        let o = p(&["--demo", "swarm", "--port", "6870", "--tail", "proj", "--quiet"]);
        assert_eq!(o.demo.as_deref(), Some("swarm"));
        assert_eq!(o.port, 6870);
        assert!(o.tail && o.quiet);
        assert_eq!(o.project.as_deref(), Some("proj"));
        assert_eq!(p(&["--demo=nope"]).demo.as_deref(), Some("default"));
        assert_eq!(p(&["--demo", "x"]).demo.as_deref(), Some("default"));
        let t = p(&["--tail", "--lan"]);
        assert!(t.tail && t.lan && t.project.is_none());
        assert_eq!(env_port(Some("abc")), 6767);
        assert_eq!(env_port(Some("6801")), 6801);
    }

    #[test]
    fn banner_text() {
        let m = vec!["hooks".to_string(), "tail".to_string()];
        assert_eq!(
            banner(6767, &m, Some("X")),
            "Agent Lab running: http://localhost:6767  (mode: hooks + tail, project X)"
        );
    }
}
