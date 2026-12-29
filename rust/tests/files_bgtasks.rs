//! Background jobs from transcript and output files (twin of test/bgtasks.test.mjs; how far a job is
//! and what a list still needs are covered by the progressOf / jobEvents parity corpus).
use agent_lab::bgtasks::{job_detail, JobReader, Work};
use agent_lab::{mapping, state};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;

const T0: f64 = 1_797_674_400_000.0; // 2026-12-19T10:00:00Z
const SID: &str = "abc-1";

fn iso(s: u32) -> String {
    format!("2026-12-19T10:{:02}:{:02}Z", s / 60, s % 60)
}

/// A session on disk (its transcripts, the output files of its jobs) and what the lab knows of it.
struct Lab {
    root: PathBuf,
    files: Vec<(String, PathBuf)>,
    state: state::State,
    reader: JobReader,
    gone: bool,
}

impl Drop for Lab {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Lab {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("alab-jobs-{}-{name}", std::process::id()));
        fs::create_dir_all(root.join("tasks")).unwrap();
        let mut lab =
            Self { root, files: vec![], state: state::State::new(), reader: JobReader::default(), gone: false };
        lab.tell(json!({ "ts": T0, "sid": SID, "aid": "main", "type": "prompt" }));
        lab.follow("main");
        lab
    }
    fn tell(&mut self, ev: Value) {
        state::apply(&mut self.state, &mapping::sanitize(&ev, T0).unwrap(), T0);
    }
    fn follow(&mut self, aid: &str) {
        let f = self.root.join(format!("{aid}.jsonl"));
        fs::write(&f, "").unwrap();
        self.files.push((aid.into(), f));
    }
    fn say(&self, aid: &str, rec: Value) {
        let f = &self.files.iter().find(|(a, _)| a == aid).unwrap().1;
        writeln!(fs::OpenOptions::new().append(true).open(f).unwrap(), "{rec}").unwrap();
    }
    fn call(&self, aid: &str, s: u32, id: &str, tool: &str, input: Value) {
        self.say(aid, json!({ "type": "assistant", "timestamp": iso(s), "message": { "content": [{ "type": "tool_use", "id": format!("use-{id}"), "name": tool, "input": input }] } }));
    }
    fn result(&self, aid: &str, s: u32, id: &str, result: Value) {
        self.say(aid, json!({ "type": "user", "timestamp": iso(s), "message": { "content": [{ "type": "tool_result", "tool_use_id": format!("use-{id}") }] }, "toolUseResult": result }));
    }
    /// A Bash call that goes on in the background as task `id`.
    fn start(&self, aid: &str, s: u32, id: &str, input: Value) {
        self.call(aid, s, id, "Bash", input);
        self.result(aid, s, id, json!({ "backgroundTaskId": id, "backgroundOutputPath": self.output(id) }));
    }
    fn output(&self, id: &str) -> PathBuf {
        self.root.join("tasks").join(format!("{id}.output"))
    }
    fn notice(&self, s: u32, body: &str) {
        let content = format!("<task-notification>\n{body}\n</task-notification>");
        self.say(
            "main",
            json!({ "type": "queue-operation", "operation": "enqueue", "timestamp": iso(s), "content": content }),
        );
    }
    fn end(&self, s: u32, id: &str, status: &str) {
        self.notice(s, &format!("<task-id>{id}</task-id>\n<status>{status}</status>\n<summary>x</summary>"));
    }
    /// One round of the server at `s` seconds: what the reader finds goes into the lab.
    fn round(&mut self, s: u32) -> Vec<String> {
        let now = T0 + f64::from(s) * 1000.0;
        let ses = self.state.sessions.get(SID).unwrap();
        let mut files = self.files.clone();
        files.retain(|(aid, _)| ses.agents.get(aid).is_some_and(|a| a.status != "done"));
        let evs = self.reader.update(&[Work { ses, files, gone: self.gone }], now);
        let word = |v: &Value| v.as_str().unwrap_or("").to_string();
        for ev in &evs {
            self.tell(ev.clone());
        }
        evs.iter().map(|e| word(&e["bg"]["id"]) + " " + &word(&e["runState"])).collect()
    }
    fn jobs(&self) -> &[state::Job] {
        &self.state.sessions.get(SID).unwrap().background
    }
}

#[test]
fn who_what_since_when_and_how_it_ended_but_never_a_command_or_path() {
    let mut l = Lab::new("job");
    l.tell(json!({ "ts": T0, "sid": SID, "aid": "a7", "type": "agent_start", "label": "Check the maps" }));
    l.follow("a7");
    l.start("main", 5, "b1", json!({ "command": "./draw --key hunter2hunter2", "description": "Draw the harbour" }));
    l.start("a7", 6, "b2", json!({ "command": "npm run build -- --secret-flag" }));
    fs::write(l.output("b1"), "x\n[2/9] harbour\n").unwrap();
    assert_eq!(l.round(7), ["b1 running", "b2 running"]);
    let (a, b) = (&l.jobs()[0], &l.jobs()[1]);
    assert_eq!((a.aid.as_str(), a.label.as_str(), a.at.0), ("main", "Draw the harbour", T0 + 5000.0));
    assert_eq!((a.progress.n.unwrap().0, a.progress.of.unwrap().0), (2.0, 9.0));
    assert!(a.progress.said.unwrap().0 > T0 / 2.0);
    assert_eq!((b.aid.as_str(), b.label.as_str(), b.station.as_str()), ("a7", "npm run build", "centrifuge"));
    assert!(l.round(8).is_empty(), "nothing new");
    fs::write(l.output("b1"), format!("{}\n 55.5%", "x".repeat(5000))).unwrap();
    assert_eq!(l.round(9), ["b1 running"]);
    assert_eq!(l.jobs()[0].progress.pct.unwrap().0, 55.5);
    l.end(10, "zz", "completed");
    l.end(11, "b1", "failed");
    l.notice(12, "<task-id>b2</task-id>\n<task-id>b9</task-id>\n<status>stopped</status>\n<summary>2 tasks</summary>");
    assert_eq!(l.round(13), ["b1 failed", "b2 stopped"]);
    assert_eq!(l.jobs()[0].progress.pct.unwrap().0, 55.5, "it ended there");
    let all = state::snapshot(&l.state).to_string();
    for word in ["hunter2", "draw --", "output", "secret-flag", "alab-jobs"] {
        assert!(!all.contains(word), "{word}");
    }
    assert!(l.round(1000).is_empty());
}

#[test]
fn a_watch_ends_with_its_time_a_stopped_task_without_a_notice() {
    let mut l = Lab::new("watch");
    l.start("main", 0, "b1", json!({ "command": "sleep 900" }));
    l.call("main", 1, "w1", "Monitor", json!({ "command": "tail -f x", "description": "Watch the harbour" }));
    l.result("main", 1, "w1", json!({ "taskId": "w1", "timeoutMs": 1_800_000, "persistent": false }));
    fs::write(l.output("w1"), "ship 3/9 came in\n").unwrap();
    assert_eq!(l.round(2), ["b1 running", "w1 running"]);
    let w = &l.jobs()[1];
    assert_eq!((w.kind.as_str(), w.progress.n, w.progress.said.is_some()), ("watch", None, true));
    assert_eq!(w.last.as_deref(), Some("ship 3/9 came in"));
    l.notice(3, "<task-id>w1</task-id>\n<summary>x</summary>\n<event><status>failed</status></event>");
    l.result("main", 4, "stop", json!({ "message": "Stopped", "task_id": "b1", "task_type": "local_bash" }));
    assert_eq!(l.round(5), ["b1 stopped"]);
    l.notice(1801, "<task-id>w1</task-id>\n<summary>x</summary>\n<event>[Monitor expired after 30m]</event>");
    assert_eq!(l.round(1802), ["w1 stopped"]);
}

#[test]
fn without_numbers_the_last_line_is_told_masked_and_kept_at_the_end() {
    let mut l = Lab::new("last");
    l.start("main", 1, "b1", json!({ "command": "make" }));
    // each text with its own time: one that is no newer than the last is no news
    let mut look = |s: u32, text: &str| {
        fs::write(l.output("b1"), text).unwrap();
        let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(T0 as u64 / 1000 + u64::from(s));
        fs::File::options().write(true).open(l.output("b1")).unwrap().set_modified(at).unwrap();
        l.round(s);
        (l.jobs()[0].last.clone(), l.jobs()[0].progress.n.map(|n| n.0))
    };
    assert_eq!(look(2, ""), (None, None));
    assert_eq!(look(3, "one\nlistening on :8080\n").0.as_deref(), Some("listening on :8080"));
    let secret = look(4, "x\ntoken=hunter2hunter2 for /home/anna/x\n");
    assert_eq!(secret.0.as_deref(), Some("token=*** for ~/x"));
    assert_eq!(look(5, "[1/9] a\n"), (None, Some(1.0)), "its own numbers say more");
    assert_eq!(look(6, &"x".repeat(5000)), (None, None), "not the end of a line that is too long");
    assert_eq!(look(7, "cannot find map.ts\n").0.as_deref(), Some("cannot find map.ts"));
    fs::write(l.output("b1"), "cannot find map.ts\n\n[exited with code 1]\n").unwrap();
    l.end(8, "b1", "failed");
    assert_eq!(l.round(9), ["b1 failed"]);
    assert_eq!(l.jobs()[0].last.as_deref(), Some("cannot find map.ts"));
}

#[test]
fn how_it_was_called_its_script_and_its_output_masked() {
    let mut l = Lab::new("detail");
    let script = l.root.join("draw.sh");
    fs::write(&script, "#!/bin/sh\nexport API_KEY=hunter2hunter2\n\tdraw /home/anna/x\n").unwrap();
    let input = json!({ "command": "TOKEN=hunter2hunter2 sh ./draw.sh" });
    let call = json!([{ "type": "tool_use", "id": "use-b1", "name": "Bash", "input": input }]);
    l.say("main", json!({ "type": "assistant", "timestamp": iso(1), "cwd": l.root, "message": { "content": call } }));
    l.result("main", 1, "b1", json!({ "backgroundTaskId": "b1", "backgroundOutputPath": l.output("b1") }));
    fs::write(l.output("b1"), "map 1\n  map 2\npassword=hunter2hunter2\n").unwrap();
    l.round(2);
    let source = l.reader.source(SID, "b1").unwrap();
    let want = json!({ "tool": "Bash", "command": "TOKEN=*** sh ./draw.sh", "cwd": l.root,
        "script": { "name": script, "text": "#!/bin/sh\nexport API_KEY=***\n\tdraw ~/x\n" },
        "output": "map 1\n  map 2\npassword=***" });
    assert_eq!(job_detail(&source, "/home/anna"), want);
    fs::write(&script, "a\0b").unwrap();
    fs::remove_file(l.output("b1")).unwrap();
    let gone = job_detail(&source, "/home/anna");
    assert_eq!((&gone["script"], &gone["output"]), (&Value::Null, &json!("")));
    assert!(l.reader.source(SID, "b2").is_none() && l.reader.source("x", "b1").is_none());
}

#[test]
fn a_push_that_git_refused_has_failed_whatever_its_exit_code_says() {
    let refused = "error: failed to push some refs to 'git.example:anna/harbour.git'\n";
    let went = "   1a2b3c4..5d6e7f8  main -> main\n";
    let mut l = Lab::new("push");
    for (s, id, command, text, end, want) in [
        (10, "b1", "git push 2>&1 | tail -1", refused, "completed", "failed"),
        (20, "b2", "git push", went, "completed", "done"),
        (30, "b3", "tail -1 push.log", refused, "completed", "done"),
        (40, "b4", "git push", refused, "killed", "stopped"),
    ] {
        l.start("main", s, id, json!({ "command": command }));
        fs::write(l.output(id), text).unwrap();
        assert_eq!(l.round(s + 1), [format!("{id} running")]);
        l.end(s + 2, id, end);
        assert_eq!(l.round(s + 3), [format!("{id} {want}")]);
    }
}

#[test]
fn half_lines_wait_long_files_take_several_rounds_and_a_restart_finds_what_runs() {
    let mut l = Lab::new("read");
    l.start("main", 1, "b1", json!({ "command": "make" }));
    l.start("main", 2, "b2", json!({ "command": "make" }));
    let (file, text) = (l.files[0].1.clone(), fs::read_to_string(&l.files[0].1).unwrap());
    fs::write(&file, &text[..text.len() - 40]).unwrap();
    assert_eq!(l.round(3), ["b1 running"]);
    write!(fs::OpenOptions::new().append(true).open(&file).unwrap(), "{}", &text[text.len() - 40..]).unwrap();
    assert_eq!(l.round(4), ["b2 running"]);
    l.end(5, "b2", "completed");
    l.reader = JobReader::default(); // the list came with the handoff
    l.reader.budget = 100;
    let mut rounds = 1;
    while l.round(6).is_empty() {
        rounds += 1;
    }
    assert!(rounds >= text.len() / 100, "{rounds} rounds");
    l.reader = JobReader::default(); // it did not
    l.state.sessions.get_mut(SID).unwrap().background.clear();
    assert_eq!(l.round(700), ["b1 running"], "one that ended long ago stays away");
    fs::write(&file, "").unwrap();
    l.start("main", 701, "b3", json!({ "command": "make" }));
    assert_eq!(l.round(702), ["b3 running"], "a file that was replaced is read again");
}

#[test]
fn jobs_end_with_their_session_its_process_its_folder_and_their_agent() {
    type End = fn(&mut Lab);
    let ends: [(&str, End); 4] = [
        ("session", |l| l.tell(json!({ "ts": T0 + 3000.0, "sid": SID, "aid": "main", "type": "session_end" }))),
        ("process", |l| l.gone = true),
        ("folder", |l| fs::remove_dir_all(l.root.join("tasks")).unwrap()),
        ("agent", |l| l.tell(json!({ "ts": T0 + 3000.0, "sid": SID, "aid": "a7", "type": "agent_stop" }))),
    ];
    for (name, end) in ends {
        let mut l = Lab::new(name);
        l.tell(json!({ "ts": T0, "sid": SID, "aid": "a7", "type": "agent_start" }));
        l.follow("a7");
        l.start("a7", 1, "b1", json!({ "command": "make" }));
        assert_eq!(l.round(2), ["b1 running"], "{name}");
        end(&mut l);
        l.round(40);
        assert_eq!(l.jobs()[0].state, "stopped", "{name}");
        l.state.sessions.get_mut(SID).unwrap().ended = false;
        assert!(l.round(41).is_empty(), "{name}: it does not come back");
    }
}
