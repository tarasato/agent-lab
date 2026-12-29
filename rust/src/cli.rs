//! Command line (owner: cli-dev). Port of parseArgs() + main()'s banner / help in server.mjs,
//! plus hidden flags for the parity harness and root discovery.

use std::path::{Path, PathBuf};

pub const DEMO_SCENARIOS: &[&str] = &["default", "swarm", "world"];
pub const DEFAULT_PORT: u16 = 6767;
pub const USAGE: &str =
    "agent-lab [--port 6767] [--lan] [--lan-output] [--lan-all] [--pwd password] [--demo[=default|swarm|world]] [--tail [project-folder]] [--projects-root dir] [--sounds dir] [--no-agents] [--dev]";

/// Parsed options (parseArgs + hidden test flags).
#[derive(Clone, Debug, PartialEq)]
pub struct Opts {
    pub port: u16,
    pub lan: bool,
    /// other devices get the last line of background commands too
    pub lan_output: bool,
    /// other devices see all that this machine sees (thought logs too)
    pub lan_all: bool,
    /// the password of the page
    pub pwd: Option<String>,
    /// Some("default" | "swarm" | "world") with --demo
    pub demo: Option<String>,
    pub tail: bool,
    pub project: Option<String>,
    pub projects_root: PathBuf,
    /// where the user's own sounds are kept (default: sounds/ in the repo)
    pub sounds: Option<PathBuf>,
    pub quiet: bool,
    pub dev: bool,
    pub help: bool,
    /// Claude Code only
    pub no_agents: bool,
    // hidden
    pub root: Option<PathBuf>,
    pub proc_root: Option<PathBuf>,
    pub sys_root: Option<PathBuf>,
    pub test_clock: bool,
    pub sync_ms: Option<f64>,
    pub agent_idle_ms: Option<f64>,
}

/// `Number(s)` for a CLI / env string: trims, empty → 0, 0x / 0o / 0b prefixes, NaN when invalid.
pub fn js_number_arg(s: &str) -> f64 {
    let t = s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if t.is_empty() {
        return 0.0;
    }
    for (pre, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(d) = t.strip_prefix(pre) {
            return u64::from_str_radix(d, radix).map(|v| v as f64).unwrap_or(f64::NAN);
        }
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust also accepts "inf" / "nan" / "infinity"; JS does not.
    if t.bytes().any(|b| b.is_ascii_alphabetic() && b != b'e' && b != b'E') {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `server.listen(port)`'s check: an integer in 0..=65535, else Node's ERR_SOCKET_BAD_PORT message.
pub fn check_port(n: f64) -> Result<u16, String> {
    if n.is_finite() && n.fract() == 0.0 && (0.0..=65535.0).contains(&n) {
        Ok(n as u16)
    } else {
        Err(format!("options.port should be >= 0 and < 65536. Received type number ({}).", crate::js::js_number(n)))
    }
}

/// `Number(process.env.AGENT_LAB_PORT) || 6767` (as a number; listen() checks it later).
pub fn env_port_num(v: Option<&str>) -> f64 {
    let n = v.map(js_number_arg).unwrap_or(f64::NAN);
    if n.is_nan() || n == 0.0 {
        DEFAULT_PORT as f64
    } else {
        n
    }
}

/// `Number(process.env.AGENT_LAB_PORT) || 6767`, 6767 when it is not a valid port.
pub fn env_port(v: Option<&str>) -> u16 {
    check_port(env_port_num(v)).unwrap_or(DEFAULT_PORT)
}

pub const PWD_MISSING: &str = "--pwd needs a password (one that does not start with --)";

/// `parseArgs(argv)`. `port_env` = $AGENT_LAB_PORT, `projects_root` = default projects root.
/// Err for a port Node would fail to listen on (not with --help: Node prints the usage first).
pub fn parse_args(argv: &[String], port_env: Option<&str>, projects_root: PathBuf) -> Result<Opts, String> {
    let mut port = env_port_num(port_env);
    let mut o = Opts {
        port: DEFAULT_PORT,
        lan: false,
        lan_output: false,
        lan_all: false,
        pwd: None,
        demo: None,
        tail: false,
        project: None,
        projects_root,
        sounds: None,
        quiet: false,
        dev: false,
        help: false,
        no_agents: false,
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
            // Number(undefined) = NaN
            "--port" => port = next(&mut i).map(|v| js_number_arg(&v)).unwrap_or(f64::NAN),
            "--lan" => o.lan = true,
            "--lan-output" => o.lan_output = true,
            "--lan-all" => o.lan_all = true,
            "--pwd" => o.pwd = Some(next(&mut i).unwrap_or_default()),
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
            "--sounds" => o.sounds = next(&mut i).map(PathBuf::from),
            "--quiet" => o.quiet = true,
            "--dev" => o.dev = true,
            "--no-agents" => o.no_agents = true,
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
    if !o.help && o.pwd.as_ref().is_some_and(|p| p.is_empty() || p.starts_with("--")) {
        return Err(PWD_MISSING.into()); // never open by mistake
    }
    match check_port(port) {
        Ok(p) => o.port = p,
        Err(e) if !o.help => return Err(e),
        Err(_) => {}
    }
    Ok(o)
}

/// `listen()`'s error message as Node prints it (`listen EADDRINUSE: address already in use 127.0.0.1:6767`).
pub fn listen_error(e: &std::io::Error, lan: bool, port: u16) -> String {
    let host = if lan { "0.0.0.0" } else { "127.0.0.1" };
    let (code, text) = match e.kind() {
        std::io::ErrorKind::AddrInUse => ("EADDRINUSE", "address already in use"),
        std::io::ErrorKind::PermissionDenied => ("EACCES", "permission denied"),
        std::io::ErrorKind::AddrNotAvailable => ("EADDRNOTAVAIL", "address not available"),
        _ => return e.to_string(),
    };
    format!("listen {code}: {text} {host}:{port}")
}

/// What main prints (and exits 1 with) when --tail finds no project.
pub fn no_project_message(projects_root: &Path) -> String {
    format!("no Claude Code project transcripts found under {}", projects_root.display())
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

/// The --lan lines printed after the banner. `output`: with --lan-output, `all`: with --lan-all, `pwd`: with --pwd.
pub fn lan_lines(port: u16, addrs: &[String], output: bool, all: bool, pwd: bool) -> Vec<String> {
    let urls: Vec<String> = addrs.iter().map(|a| format!("http://{a}:{port}")).collect();
    let mut lines = vec![
        format!("LAN mode: viewable from other devices at {}", urls.join(" , ")),
        "(hook posts are still accepted from this machine only)".to_string(),
    ];
    if all {
        lines.push(
            "(other devices also see the thought logs and the background jobs: command, script and output)".to_string(),
        );
    } else if output {
        lines.push("(other devices also see the last line that a background command wrote)".to_string());
    }
    if !pwd {
        lines.push("(no password: whoever reaches this port sees the page; --pwd <password> asks for one)".to_string());
    }
    lines
}

/// Non-internal IPv4 addresses, in `Object.values(os.networkInterfaces())` order: libuv walks
/// getifaddrs (skipping interfaces that are not up + running, or have no address), Node groups the
/// entries by interface name (first appearance; array-index-like names first, as JS objects do).
pub fn lan_addresses() -> Vec<String> {
    let mut groups: crate::js::JsMap<Vec<String>> = crate::js::JsMap::new();
    for (name, addr) in ipv4_interfaces() {
        if !groups.contains_key(&name) {
            groups.insert(name.clone(), Vec::new());
        }
        if let Some(a) = addr {
            if let Some(g) = groups.get_mut(&name) {
                g.push(a);
            }
        }
    }
    groups.values().flatten().cloned().collect()
}

/// (interface name, Some(non-internal IPv4) | None for any other entry libuv keeps), getifaddrs order.
#[cfg(unix)]
fn ipv4_interfaces() -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list we only read and then free once.
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return out;
    }
    let mut cur = head;
    while !cur.is_null() {
        // SAFETY: `cur` is a node of the list returned by getifaddrs (freed below, after the walk).
        let ent = unsafe { &*cur };
        cur = ent.ifa_next;
        let flags = ent.ifa_flags as libc::c_int;
        let up = flags & libc::IFF_UP != 0 && flags & libc::IFF_RUNNING != 0;
        if !up || ent.ifa_addr.is_null() || ent.ifa_name.is_null() {
            continue;
        }
        // SAFETY: non-null sockaddr from getifaddrs.
        let family = unsafe { (*ent.ifa_addr).sa_family } as libc::c_int;
        #[cfg(any(target_os = "linux", target_os = "android"))]
        if family == libc::AF_PACKET {
            continue;
        }
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd"))]
        if family == libc::AF_LINK {
            continue;
        }
        // SAFETY: ifa_name is a NUL-terminated C string.
        let name = unsafe { std::ffi::CStr::from_ptr(ent.ifa_name) }.to_string_lossy().into_owned();
        let internal = flags & libc::IFF_LOOPBACK != 0;
        let addr = if family == libc::AF_INET && !internal {
            // SAFETY: AF_INET entries carry a sockaddr_in.
            let sin = unsafe { &*(ent.ifa_addr as *const libc::sockaddr_in) };
            Some(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)).to_string())
        } else {
            None
        };
        out.push((name, addr));
    }
    // SAFETY: `head` came from a successful getifaddrs.
    unsafe { libc::freeifaddrs(head) };
    out
}

/// Windows: GetAdaptersAddresses (what libuv's uv_interface_addresses reads): adapters that are
/// up, by friendly name, loopback (IfType 24) internal. 64-bit layouts of IP_ADAPTER_ADDRESSES_LH /
/// IP_ADAPTER_UNICAST_ADDRESS_LH.
#[cfg(all(windows, target_pointer_width = "64"))]
fn ipv4_interfaces() -> Vec<(String, Option<String>)> {
    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetAdaptersAddresses(family: u32, flags: u32, reserved: *mut u8, buf: *mut u8, len: *mut u32) -> u32;
    }
    const SKIP: u32 = 0x2 | 0x4 | 0x8; // GAA_FLAG_SKIP_ANYCAST | MULTICAST | DNS_SERVER
    let mut out = Vec::new();
    let mut len: u32 = 16 * 1024;
    let mut buf: Vec<u64> = Vec::new(); // u64: 8-byte aligned
    for _ in 0..4 {
        buf = vec![0u64; (len as usize).div_ceil(8)];
        // SAFETY: buf holds `len` writable bytes; on ERROR_BUFFER_OVERFLOW (111) len is the size needed.
        let r = unsafe { GetAdaptersAddresses(0, SKIP, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len) };
        if r == 0 {
            break;
        }
        if r != 111 {
            return out;
        }
        buf.clear();
    }
    if buf.is_empty() {
        return out;
    }
    /// SAFETY (callers): `p + off` lies inside a structure GetAdaptersAddresses wrote.
    unsafe fn rd<T: Copy>(p: *const u8, off: usize) -> T {
        std::ptr::read_unaligned(p.add(off).cast::<T>())
    }
    unsafe fn wide(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut n = 0;
        while *p.add(n) != 0 && n < 512 {
            n += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
    }
    let mut a: *const u8 = buf.as_ptr().cast();
    // SAFETY: walking the linked lists GetAdaptersAddresses built inside `buf` (alive until return).
    unsafe {
        while !a.is_null() {
            let next: *const u8 = rd(a, 8);
            let oper: u32 = rd(a, 104);
            let if_type: u32 = rd(a, 100);
            if oper == 1 {
                let name = wide(rd::<*const u16>(a, 72));
                let internal = if_type == 24;
                let mut u: *const u8 = rd(a, 24);
                while !u.is_null() {
                    let sa: *const u8 = rd(u, 16);
                    let addr = if !sa.is_null() && rd::<u16>(sa, 0) == 2 && !internal {
                        let b: [u8; 4] = rd(sa, 4);
                        Some(std::net::Ipv4Addr::from(b).to_string())
                    } else {
                        None
                    };
                    out.push((name.clone(), addr));
                    u = rd(u, 8);
                }
            }
            a = next;
        }
    }
    out
}

#[cfg(not(any(unix, all(windows, target_pointer_width = "64"))))]
fn ipv4_interfaces() -> Vec<(String, Option<String>)> {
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
    fn port_numbers_like_node() {
        assert_eq!(js_number_arg(" 6870 "), 6870.0);
        assert_eq!(js_number_arg(""), 0.0);
        assert_eq!(js_number_arg("0x1A"), 26.0);
        assert_eq!(js_number_arg("1e3"), 1000.0);
        assert!(js_number_arg("inf").is_nan());
        assert!(js_number_arg("12abc").is_nan());
        let bad = |a: &[&str]| parse_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>(), None, "/r".into());
        for a in [&["--pwd"][..], &["--pwd", ""], &["--pwd", "--lan"]] {
            assert_eq!(bad(a).unwrap_err(), PWD_MISSING, "never open by mistake");
        }
        assert_eq!(p(&["--port", "0"]).port, 0);
        assert_eq!(
            bad(&["--port"]).unwrap_err(),
            "options.port should be >= 0 and < 65536. Received type number (NaN)."
        );
        assert!(bad(&["--port", "70000"]).is_err());
        assert!(bad(&["--port", "1.5"]).is_err());
        assert!(bad(&["--port", "x", "--help"]).unwrap().help, "-h wins over a bad port, as in Node");
        assert_eq!(env_port(Some("0")), 6767);
        assert_eq!(env_port(Some("")), 6767);
        assert_eq!(env_port(Some("70000")), 6767);
    }

    #[test]
    fn banner_text() {
        let m = vec!["hooks".to_string(), "tail".to_string()];
        assert_eq!(
            banner(6767, &m, Some("X")),
            "Agent Lab running: http://localhost:6767  (mode: hooks + tail, project X)"
        );
        assert_eq!(banner(6870, &["demo".to_string()], None), "Agent Lab running: http://localhost:6870  (mode: demo)");
        assert_eq!(
            lan_lines(6767, &["192.168.1.5".into(), "10.0.0.2".into()], false, false, true),
            [
                "LAN mode: viewable from other devices at http://192.168.1.5:6767 , http://10.0.0.2:6767".to_string(),
                "(hook posts are still accepted from this machine only)".to_string(),
            ]
        );
        assert_eq!(lan_lines(1, &[], false, false, true)[0], "LAN mode: viewable from other devices at ");
        assert_eq!(lan_lines(1, &[], true, false, false).len(), 4);
        assert!(lan_lines(1, &[], true, true, true)[2].contains("thought logs"));
        assert_eq!(
            no_project_message(Path::new("/x/projects")),
            "no Claude Code project transcripts found under /x/projects"
        );
    }

    #[test]
    fn listen_errors_like_node() {
        let e = std::io::Error::from(std::io::ErrorKind::AddrInUse);
        assert_eq!(listen_error(&e, false, 6767), "listen EADDRINUSE: address already in use 127.0.0.1:6767");
        assert_eq!(listen_error(&e, true, 80), "listen EADDRINUSE: address already in use 0.0.0.0:80");
    }

    #[test]
    fn lan_addresses_are_ipv4_and_not_loopback() {
        for a in lan_addresses() {
            let ip: std::net::Ipv4Addr = a.parse().unwrap();
            assert!(!ip.is_loopback(), "{a}");
        }
    }
}
