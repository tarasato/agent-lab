//! `agent-lab` binary (owner: cli-dev). Port of main() in server.mjs.

use agent_lab::cli;
use agent_lab::clock::{Clock, RealClock, SharedClock, VirtualClock};
use agent_lab::server::{http, lab};
use std::path::PathBuf;
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let port_env = std::env::var("AGENT_LAB_PORT").ok();
    let opts = match cli::parse_args(&argv, port_env.as_deref(), agent_lab::transcript::default_projects_root()) {
        Ok(o) => o,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    if opts.help {
        println!("{}", cli::USAGE);
        return;
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let env_root = std::env::var_os("AGENT_LAB_ROOT").map(PathBuf::from);
    let exe = std::env::current_exe().ok();
    let root = cli::find_root(opts.root.as_deref(), env_root.as_deref(), exe.as_deref(), &cwd);

    let clock: SharedClock = if opts.test_clock {
        let vc = VirtualClock::new(RealClock.now_ms());
        tokio::spawn(agent_lab::clock::drive_from_stdin(vc.clone()));
        vc
    } else {
        Arc::new(RealClock)
    };

    let lab_opts = lab::LabOpts {
        root: root.clone(),
        projects_root: opts.projects_root.clone(),
        demo: opts.demo.clone(),
        tail: opts.tail,
        project: opts.project.clone(),
        dev: opts.dev,
        lan: opts.lan,
        sync_ms: opts.sync_ms.unwrap_or(lab::SYNC_MS),
        agent_idle_ms: opts.agent_idle_ms.unwrap_or(agent_lab::sources::AGENT_IDLE_MS),
        proc_root: opts.proc_root.clone().unwrap_or_else(|| "/proc".into()),
        sys_root: opts.sys_root.clone().unwrap_or_else(|| "/sys".into()),
        sysmon: true,
    };
    let the_lab = lab::Lab::new(lab_opts, clock);
    let modes = the_lab.modes.clone();
    let handle = the_lab.spawn();
    // TODO(cli-dev): dev IPC (hello → restore, throttled handoff, assets, EOF → exit 0).

    let http_opts = http::HttpOpts { root, lan: opts.lan, port: opts.port };
    if let Err(e) = http::serve(handle.clone(), http_opts).await {
        eprintln!("{e}");
        std::process::exit(1);
    }
    let project = match handle.start_sources().await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    println!("{}", cli::banner(opts.port, &modes, project.as_deref()));
    if opts.lan {
        for l in cli::lan_lines(opts.port, &cli::lan_addresses()) {
            println!("{l}");
        }
    }
    wait_for_signal().await;
    // TODO(cli-dev): in dev, send the final handoff before closing.
    handle.close().await;
    std::process::exit(0);
}

async fn wait_for_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
