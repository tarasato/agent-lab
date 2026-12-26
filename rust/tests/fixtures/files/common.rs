//! Shared helpers for the files_* tests: fake fixture trees in a temp dir (real ~/.claude data is
//! never read), file times pinned relative to a fixed `NOW`, and a virtual clock at `NOW`.
#![allow(dead_code)]

use agent_lab::clock::{SharedClock, VirtualClock};
use serde_json::Value;
use std::fs::{self, File, FileTimes, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

/// Fixed "now" of every fixture (2023-11-14T22:13:20Z).
pub const NOW: f64 = 1_700_000_000_000.0;
pub const NOW_ISO: &str = "2023-11-14T22:13:20.000Z";

pub fn clock() -> (Arc<VirtualClock>, SharedClock) {
    let c = VirtualClock::new(NOW);
    let s: SharedClock = c.clone();
    (c, s)
}

/// A temp dir removed on drop.
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(prefix: &str) -> TempDir {
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!("{prefix}{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Set the mtime of `p` to `ms` (Unix ms).
pub fn set_mtime(p: &Path, ms: f64) {
    let t = UNIX_EPOCH + Duration::from_micros((ms * 1000.0) as u64);
    // Windows needs write access to change times; directories only open read-only (unix)
    let mut o = File::options();
    o.write(true);
    #[cfg(windows)]
    if p.is_dir() {
        use std::os::windows::fs::OpenOptionsExt;
        o.custom_flags(0x0200_0000); // FILE_FLAG_BACKUP_SEMANTICS: a directory handle
    }
    let f = o.open(p).or_else(|_| File::options().read(true).open(p)).unwrap();
    f.set_times(FileTimes::new().set_modified(t).set_accessed(t)).unwrap();
}

/// Write a file (parents created) and pin its mtime to NOW.
pub fn write(p: &Path, s: &str) {
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(p, s).unwrap();
    set_mtime(p, NOW);
}

/// Append to a file and pin its mtime to NOW.
pub fn append(p: &Path, s: &str) {
    let mut f = OpenOptions::new().append(true).create(true).open(p).unwrap();
    f.write_all(s.as_bytes()).unwrap();
    drop(f);
    set_mtime(p, NOW);
}

pub fn l(v: Value) -> String {
    agent_lab::js::stringify(&v)
}

pub fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

// ---------------------------------------------------------------------------------------------
// test/workflow.test.mjs fixtures

pub fn usage() -> Value {
    serde_json::json!({ "input_tokens": 10, "output_tokens": 5 })
}

pub fn working(id: &str) -> String {
    l(
        serde_json::json!({ "type": "assistant", "timestamp": NOW_ISO, "message": { "id": id, "usage": usage(), "stop_reason": "tool_use",
        "content": [{ "type": "tool_use", "id": format!("t{id}"), "name": "Read", "input": { "file_path": "a.ts" } }] } }),
    )
}

pub fn finished() -> String {
    [
        l(serde_json::json!({ "type": "assistant", "message": { "id": "fin", "usage": usage(), "stop_reason": "tool_use",
            "content": [{ "type": "tool_use", "id": "so", "name": "StructuredOutput", "input": {} }] } })),
        l(serde_json::json!({ "type": "attachment", "attachment": {} })),
        l(serde_json::json!({ "type": "user", "toolEndsTurn": true,
            "message": { "content": [{ "type": "tool_result", "tool_use_id": "so", "content": "ok" }] } })),
    ]
    .join("\n")
}

pub fn end_turn(id: &str) -> String {
    l(
        serde_json::json!({ "type": "assistant", "timestamp": NOW_ISO, "message": { "id": id, "usage": usage(), "stop_reason": "end_turn",
        "content": [{ "type": "text", "text": "done" }] } }),
    )
}

pub fn resume_msg() -> String {
    l(serde_json::json!({ "type": "user", "isMeta": true, "timestamp": NOW_ISO,
        "message": { "content": "The coordinator sent a message while you were working" } }))
}

#[derive(Clone, Copy, PartialEq)]
pub enum AgentState {
    Running,
    Result,
    EndedTranscript,
}

pub struct Fixture {
    pub tmp: TempDir,
    pub root: PathBuf,
    pub dir: PathBuf,
    pub sid: String,
    pub run: String,
    pub wf: PathBuf,
    pub session_dir: PathBuf,
}

impl Fixture {
    pub fn journal(&self) -> PathBuf {
        self.wf.join("journal.jsonl")
    }
    /// `<sessionDir>/workflows/<run>.json` with this status.
    pub fn end_run(&self, status: &str) {
        self.end_run_at(status, NOW);
    }
    /// The same, written at `ms`.
    pub fn end_run_at(&self, status: &str, ms: f64) {
        let p = self.session_dir.join("workflows").join(format!("{}.json", self.run));
        write(&p, &l(serde_json::json!({ "status": status })));
        set_mtime(&p, ms);
    }
    /// A workflow agent at work whose transcript was last written at `ms`.
    pub fn work_at(&self, aid: &str, label: &str, phase: &str, ms: f64) {
        write(
            &self.wf.join(format!("agent-{aid}.meta.json")),
            &l(serde_json::json!({ "description": label, "workflowPhase": phase })),
        );
        let p = self.wf.join(format!("agent-{aid}.jsonl"));
        append(&p, &(working(aid) + "\n"));
        set_mtime(&p, ms);
    }
}

/// project/<sid>.jsonl + one workflow run with agents (aid, phase, label, state).
pub fn fixture(agents: &[(&str, &str, &str, AgentState)]) -> Fixture {
    let tmp = TempDir::new("agentlab-wfl-");
    let root = tmp.path().to_path_buf();
    let dir = root.join("-w-proj");
    let (sid, run) = ("sess1", "wf_run1");
    write(
        &dir.join(format!("{sid}.jsonl")),
        &(l(serde_json::json!({ "type": "assistant", "cwd": "/w/proj",
            "message": { "id": "m1", "usage": usage(), "content": [{ "type": "text", "text": "hi" }] } }))
            + "\n"),
    );
    let wf = dir.join(sid).join("subagents/workflows").join(run);
    fs::create_dir_all(&wf).unwrap();
    let mut journal = vec![l(serde_json::json!({ "type": "launched" }))];
    for &(aid, phase, label, st) in agents {
        journal.push(l(serde_json::json!({ "type": "started", "key": format!("k{aid}"), "agentId": aid, "label": label, "phase": phase })));
        write(
            &wf.join(format!("agent-{aid}.meta.json")),
            &l(
                serde_json::json!({ "agentType": "workflow-subagent", "description": label, "workflowPhase": phase, "inWorkflowRun": true }),
            ),
        );
        let mut t = working(aid) + "\n";
        if st != AgentState::Running {
            t += &(finished() + "\n");
        }
        write(&wf.join(format!("agent-{aid}.jsonl")), &t);
        if st == AgentState::Result {
            journal.push(l(serde_json::json!({ "type": "result", "key": format!("k{aid}"), "agentId": aid, "result": { "secret": "never read" } })));
        }
    }
    write(&wf.join("journal.jsonl"), &(journal.join("\n") + "\n"));
    let session_dir = dir.join(sid);
    Fixture { tmp, root, dir, sid: sid.into(), run: run.into(), wf, session_dir }
}

/// A tailer over `dir` whose batches land in the returned vector.
pub fn tailer(dir: &Path, clock: SharedClock) -> (agent_lab::transcript::Tailer, Arc<std::sync::Mutex<Vec<Value>>>) {
    let got = Arc::new(std::sync::Mutex::new(Vec::new()));
    let g = got.clone();
    let t = agent_lab::transcript::Tailer::new(
        dir.to_path_buf(),
        agent_lab::transcript::TailerOpts::default(),
        clock,
        Box::new(move |evs| g.lock().unwrap().extend(evs)),
    );
    (t, got)
}

/// `await sleep(...)` of the JS tests: `n` scan rounds (3 poll ticks each, the third one rescans).
pub fn rounds(t: &mut agent_lab::transcript::Tailer, n: usize) {
    for _ in 0..n * 3 {
        t.poll_all();
    }
}

pub fn count(got: &[Value], typ: &str, aid: &str) -> usize {
    got.iter().filter(|e| s(e, "type") == typ && s(e, "aid") == aid).count()
}

pub fn aids(got: &[Value], typ: &str) -> Vec<String> {
    let mut v: Vec<String> = got.iter().filter(|e| s(e, "type") == typ).map(|e| s(e, "aid")).collect();
    v.sort();
    v
}
