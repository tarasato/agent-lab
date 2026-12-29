//! `agent-lab` binary (owner: cli-dev). Port of main() in server.mjs.

use agent_lab::cli;
use agent_lab::clock::{Clock, RealClock, SharedClock, VirtualClock};
use agent_lab::dev::{self, IpcReceiver, IpcSender};
use agent_lab::server::lab::{Cmd, LabHandle};
use agent_lab::server::{http, lab};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

type SharedSender = Arc<Mutex<IpcSender>>;

/// One worker thread by default: the lab is one actor (like Node's single loop), and with a worker
/// per core every hook post and SSE frame hops threads. Measured with scripts/bench.mjs (burst60,
/// 12 cores): same throughput at about 0.4x the CPU and less RSS. `TOKIO_WORKER_THREADS` overrides.
fn main() {
    let mut rt = tokio::runtime::Builder::new_multi_thread();
    if std::env::var_os("TOKIO_WORKER_THREADS").is_none() {
        rt.worker_threads(1);
    }
    match rt.enable_all().build() {
        Ok(rt) => rt.block_on(run()),
        Err(e) => {
            eprintln!("agent-lab: cannot start the async runtime: {e}");
            std::process::exit(1);
        }
    }
}

async fn run() {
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
    let env_pwd = std::env::var_os("AGENT_LAB_PWD").filter(|p| !p.is_empty()).map(|p| p.to_string_lossy().into_owned());
    let opts = cli::Opts { pwd: opts.pwd.clone().or(env_pwd), ..opts };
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

    // Dev mode under scripts/dev.mjs: state survives restarts through the supervisor (IPC, memory only).
    let ipc = if opts.dev { dev::Ipc::from_env().map(dev::Ipc::split) } else { None };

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
        repos: true,
        agents: (!opts.no_agents && opts.demo.is_none() && !opts.test_clock).then(agent_lab::agents::Roots::from_env),
    };
    let mut the_lab = lab::Lab::new(lab_opts, clock.clone());
    let (change_tx, change_rx) = mpsc::unbounded_channel::<()>();
    if ipc.is_some() {
        the_lab.on_change = Some(Box::new(move || {
            let _ = change_tx.send(());
        }));
    }
    let modes = the_lab.modes.clone();
    let handle = the_lab.spawn();

    let (ipc_tx, restored_tail) = match ipc {
        Some((tx, rx)) => {
            let (tx, t) = dev_ipc(tx, rx, &handle, &clock, change_rx, opts.quiet).await;
            (Some(tx), t)
        }
        None => (None, None),
    };

    let http_opts = http::HttpOpts {
        sounds: opts.sounds.clone().filter(|d| !d.as_os_str().is_empty()).unwrap_or_else(|| root.join("sounds")),
        root,
        lan: opts.lan,
        lan_output: opts.lan_output,
        lan_all: opts.lan_all,
        login: opts.pwd.clone().map(|p| Arc::new(agent_lab::server::login::Login::new(p))),
        port: opts.port,
    };
    if let Err(e) = http::serve(handle.clone(), http_opts).await {
        eprintln!("{}", cli::listen_error(&e, opts.lan, opts.port));
        std::process::exit(1);
    }
    // startSources() throws this before starting anything when --tail has no project to follow.
    if opts.tail
        && opts.project.is_none()
        && restored_tail.is_none()
        && agent_lab::transcript::latest_project(&opts.projects_root).is_none()
    {
        eprintln!("{}", cli::no_project_message(&opts.projects_root));
        std::process::exit(1);
    }
    let project = match handle.start_sources().await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("{}", if e.is_empty() { cli::no_project_message(&opts.projects_root) } else { e });
            std::process::exit(1);
        }
    };
    println!("{}", cli::banner(opts.port, &modes, project.as_deref()));
    if opts.lan {
        for l in cli::lan_lines(opts.port, &cli::lan_addresses(), opts.lan_output, opts.lan_all, opts.pwd.is_some()) {
            println!("{l}");
        }
    }
    if opts.pwd.is_some() {
        println!("(every browser has to give the password first)");
    }
    wait_for_signal().await;
    if let Some(tx) = ipc_tx {
        // Holding the lock until exit: no throttled handoff can start after (or interleave with) this one.
        let mut tx = tx.lock().await;
        send_handoff(&mut tx, &handle).await;
        handle.close().await;
        std::process::exit(0);
    }
    handle.close().await;
    std::process::exit(0);
}

/// hello → restore (at most 1.5 s on the lab clock), then the background halves of the protocol:
/// the throttled handoff after changes, `assets` → AssetsChanged, channel EOF → exit 0.
async fn dev_ipc(
    mut tx: IpcSender,
    mut rx: IpcReceiver,
    handle: &LabHandle,
    clock: &SharedClock,
    mut changes: mpsc::UnboundedReceiver<()>,
    quiet: bool,
) -> (SharedSender, Option<String>) {
    let _ = tx.send(&serde_json::json!({ "type": "hello" })).await;
    let wait_restore = async {
        loop {
            match rx.recv().await {
                None => std::process::exit(0), // supervisor gone: do not linger
                Some(m) if m.get("type").and_then(Value::as_str) == Some("restore") => {
                    return m.get("handoff").cloned().unwrap_or(Value::Null);
                }
                Some(_) => {}
            }
        }
    };
    let h = tokio::select! {
        h = wait_restore => h,
        _ = clock.sleep(dev::RESTORE_WAIT_MS as f64) => Value::Null,
    };
    let mut restored_tail = None;
    if let Some(h) = dev::handoff_from_value(&h) {
        let tail = h.tail.as_ref().map(|t| t.project.clone());
        let ok = handle.restore(h).await;
        if ok {
            restored_tail = tail;
        }
        if ok && !quiet {
            let n = handle
                .hello(false)
                .await
                .and_then(|h| h.state.get("sessions").and_then(Value::as_object).map(|o| o.len()));
            println!("[dev] restored {} session(s) from the previous server", n.unwrap_or(0));
        }
    }

    let h2 = handle.clone();
    tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            if m.get("type").and_then(Value::as_str) == Some("assets") {
                h2.send(Cmd::AssetsChanged);
            }
        }
        std::process::exit(0); // supervisor gone: do not linger on the port
    });

    let tx: SharedSender = Arc::new(Mutex::new(tx));
    let (tx2, h3, clock) = (tx.clone(), handle.clone(), clock.clone());
    tokio::spawn(async move {
        // onChange: the first change arms a 2 s timer; changes until it fires ride along.
        while changes.recv().await.is_some() {
            clock.sleep(dev::HANDOFF_THROTTLE_MS as f64).await;
            while changes.try_recv().is_ok() {}
            let mut tx = tx2.lock().await;
            send_handoff(&mut tx, &h3).await;
        }
    });
    (tx, restored_tail)
}

/// `process.send({type:'handoff', handoff: lab.handoff()})`; errors are ignored like Node's try/catch.
async fn send_handoff(tx: &mut IpcSender, handle: &LabHandle) {
    if let Some(h) = handle.handoff().await {
        let _ = tx.send_raw(&dev::handoff_message(&h)).await;
    }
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
