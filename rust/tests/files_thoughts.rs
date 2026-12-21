//! Port of the lib-level cases of test/thoughts.test.mjs (the route cases live with the server
//! wiring) and of the redactText cases (the `clean()` test there).

#[path = "fixtures/files/common.rs"]
mod common;

use agent_lab::js::stringify;
use agent_lab::thoughts::*;
use common::TempDir;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Date.parse('2026-12-19T10:00:00Z')
const T0: i64 = 1_797_674_400_000;

fn ts(i: i64) -> String {
    format!("2026-12-19T10:{:02}:{:02}.000Z", i / 60, i % 60)
}
fn asst(i: i64, content: Value) -> Value {
    json!({ "type": "assistant", "timestamp": ts(i), "message": { "role": "assistant", "content": content } })
}
fn user(i: i64, content: Value) -> Value {
    json!({ "type": "user", "timestamp": ts(i), "message": { "role": "user", "content": content } })
}
fn user_x(i: i64, content: Value, extra: Value) -> Value {
    let mut u = user(i, content);
    for (k, v) in extra.as_object().unwrap() {
        u.as_object_mut().unwrap().insert(k.clone(), v.clone());
    }
    u
}
fn jsonl(recs: &[Value]) -> String {
    recs.iter().map(stringify).collect::<Vec<_>>().join("\n") + "\n"
}
fn write(file: &Path, recs: &[Value]) -> PathBuf {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, jsonl(recs)).unwrap();
    file.to_path_buf()
}
fn append(file: &Path, s: &str) {
    fs::OpenOptions::new().append(true).open(file).unwrap().write_all(s.as_bytes()).unwrap();
}
fn numbered(n: i64) -> Vec<Value> {
    (0..n).map(|i| asst(i, json!([{ "type": "text", "text": format!("step {i}") }]))).collect()
}
fn rt(file: &Path, before: Option<u64>, after: Option<u64>, limit: Option<u64>, main: bool) -> Value {
    read_thoughts(file, &ThoughtsOpts { before, after, limit, main, peer_name: None })
}
fn entries(r: &Value) -> &Vec<Value> {
    r["entries"].as_array().unwrap()
}
fn texts(r: &Value) -> Vec<String> {
    entries(r).iter().map(|e| e["text"].as_str().unwrap_or("").to_string()).collect()
}
fn next(r: &Value) -> Option<u64> {
    r["next"].as_u64()
}
fn size(f: &Path) -> u64 {
    fs::metadata(f).unwrap().len()
}
fn plain(main: bool) -> EntryOpts<'static> {
    EntryOpts { main, peer_name: None }
}

#[test]
fn newest_first_before_cursor_paging_walks_the_whole_file_once() {
    let dir = TempDir::new("lab-thoughts-");
    let f = write(&dir.path().join("p/s.jsonl"), &numbered(25));
    let a = rt(&f, None, None, Some(10), false);
    assert_eq!(a["end"].as_u64(), Some(size(&f)));
    assert_eq!(texts(&a), (0..10).map(|i| format!("step {}", 24 - i)).collect::<Vec<_>>());
    assert_eq!(entries(&a)[0]["at"], json!(T0 + 24000));
    assert!(next(&a).unwrap() > 0);
    let mut seen = texts(&a);
    let mut nx = next(&a);
    let mut pages = 1;
    while let Some(b) = nx {
        let p = rt(&f, Some(b), None, Some(10), false);
        seen.extend(texts(&p));
        nx = next(&p);
        pages += 1;
        assert!(pages < 10);
    }
    assert_eq!(pages, 3);
    assert_eq!(seen, (0..25).map(|i| format!("step {}", 24 - i)).collect::<Vec<_>>());
}

#[test]
fn after_reads_forward_newest_first_and_carries_on_with_next() {
    let dir = TempDir::new("lab-thoughts-");
    let f = write(&dir.path().join("s.jsonl"), &numbered(5));
    let first = rt(&f, None, None, None, false);
    append(&f, &jsonl(&numbered(12)[5..]));
    let half = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"half"#;
    append(&f, half); // line still being written
    let first_end = first["end"].as_u64().unwrap();
    let live = rt(&f, None, Some(first_end), Some(4), false);
    assert_eq!(texts(&live), ["step 8", "step 7", "step 6", "step 5"]);
    assert!(next(&live).unwrap() > first_end);
    let rest = rt(&f, None, next(&live), Some(40), false);
    assert_eq!(texts(&rest), ["step 11", "step 10", "step 9"]);
    assert_eq!(rest["next"], Value::Null);
    assert_eq!(rest["end"].as_u64(), Some(size(&f) - half.len() as u64), "end stops at the last complete line");
    assert!(entries(&rt(&f, None, rest["end"].as_u64(), None, false)).is_empty());
}

#[test]
fn thinking_text_kept_empty_or_signature_only_is_redacted() {
    let dir = TempDir::new("lab-thoughts-");
    let f = write(
        &dir.path().join("s.jsonl"),
        &[
            asst(1, json!([{ "type": "thinking", "thinking": "plan the fix", "signature": "abc" }])),
            asst(2, json!([{ "type": "thinking", "thinking": "", "signature": "EqQBCkgIBxABGAIqQ" }])),
            asst(3, json!([{ "type": "redacted_thinking", "data": "xyz" }])),
            asst(4, json!([{ "type": "thinking", "thinking": "   " }])),
        ],
    );
    let r = rt(&f, None, None, None, false);
    assert_eq!(
        stringify(&r),
        stringify(&json!({ "entries": [
            { "at": T0 + 4000, "kind": "thinking", "redacted": true },
            { "at": T0 + 3000, "kind": "thinking", "redacted": true },
            { "at": T0 + 2000, "kind": "thinking", "redacted": true },
            { "at": T0 + 1000, "kind": "thinking", "text": "plan the fix" },
        ], "next": null, "end": size(&f), "redactedThinking": 3 }))
    );
}

#[test]
fn text_tool_result_mapping() {
    let dir = TempDir::new("lab-thoughts-");
    let long = "x ".repeat(400);
    let f = write(
        &dir.path().join("s.jsonl"),
        &[
            asst(
                1,
                json!([{ "type": "text", "text": "Let me run the tests." }, { "type": "tool_use", "id": "t1", "name": "Bash",
                "input": { "command": "npm test -- --grep thoughts", "description": "Run tests", "timeout": 5000 } }]),
            ),
            user(2, json!([{ "type": "tool_result", "tool_use_id": "t1", "content": "all passed ".repeat(50) }])),
            asst(
                3,
                json!([{ "type": "tool_use", "id": "t2", "name": "Read", "input": { "file_path": "/home/u/proj/lib/a.mjs", "offset": 10 } },
                { "type": "tool_use", "id": "t3", "name": "Grep", "input": { "pattern": "foo", "content": long } }]),
            ),
            user(
                4,
                json!([{ "type": "tool_result", "tool_use_id": "t2", "content": [{ "type": "text", "text": format!("File does not exist. {}", "y".repeat(400)) }], "is_error": true },
                { "type": "tool_result", "tool_use_id": "t3", "content": "ok" }]),
            ),
        ],
    );
    let r = rt(&f, None, None, None, false);
    let e = entries(&r);
    let (res3, res2, grep, read, res1, bash, text) = (&e[0], &e[1], &e[2], &e[3], &e[4], &e[5], &e[6]);
    assert_eq!(
        stringify(text),
        stringify(&json!({ "at": T0 + 1000, "kind": "text", "text": "Let me run the tests." }))
    );
    assert_eq!(bash["kind"], "tool");
    assert_eq!(bash["tool"], "Bash");
    assert_eq!(bash["summary"], "npm test");
    assert_eq!(bash["input"], "description: Run tests · command: npm test -- --grep thoughts");
    assert_eq!(
        stringify(res1),
        stringify(&json!({ "at": T0 + 2000, "kind": "result", "ok": true, "tool": "Bash" })),
        "a passing result carries no text"
    );
    assert_eq!(read["summary"], "a.mjs");
    assert_eq!(read["input"], "file_path: /home/u/proj/lib/a.mjs");
    assert_eq!(grep["input"], "pattern: foo", "only command / file_path / pattern / description");
    assert_eq!(res2["ok"], false);
    assert_eq!(res2["tool"], "Read");
    let t2 = res2["text"].as_str().unwrap();
    assert!(t2.starts_with("File does not exist.") && t2.chars().count() <= 200);
    assert_eq!(stringify(res3), stringify(&json!({ "at": T0 + 4000, "kind": "result", "ok": true, "tool": "Grep" })));
    // internal ids never leave readThoughts
    assert!(!stringify(&r).contains("\"_id\"") && !stringify(&r).contains("\"_ref\""));
    let big = record_entries(
        &asst(
            1,
            json!([{ "type": "tool_use", "id": "z", "name": "Bash", "input": { "command": format!("echo {}", "word ".repeat(200)) } }]),
        ),
        &plain(false),
    );
    assert!(big[0]["input"].as_str().unwrap().chars().count() <= 300);
    assert_eq!(big[0]["_id"], "z", "recordEntries keeps the internal id, as JS");
}

#[test]
fn secrets_are_masked_in_every_text() {
    let dir = TempDir::new("lab-thoughts-");
    let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    let f = write(
        &dir.path().join("s.jsonl"),
        &[
            asst(
                1,
                json!([{ "type": "thinking", "thinking": format!("key is sk-ant-api03-abcdefghijkl and jwt {jwt}") }]),
            ),
            asst(
                2,
                json!([{ "type": "text", "text": "use password=hunter2 here" }, { "type": "tool_use", "id": "t", "name": "Bash",
                "input": { "command": "curl -H \"Authorization: Bearer abcdef123456\" https://x", "description": "token: s3cr3tvalue" } }]),
            ),
            user(
                3,
                json!([{ "type": "tool_result", "tool_use_id": "t", "is_error": true, "content": "failed with apikey=zzzzzz999" }]),
            ),
            user(4, json!("my password=letmein please")),
        ],
    );
    let body = stringify(&rt(&f, None, None, None, true));
    for s in [
        "sk-ant-api03-abcdefghijkl",
        jwt,
        "eyJhbGciOiJIUzI1NiJ9",
        "hunter2",
        "abcdef123456",
        "s3cr3tvalue",
        "zzzzzz999",
        "letmein",
    ] {
        assert!(!body.contains(s), "{s}");
    }
    assert!(body.contains("***"));
}

#[test]
fn caps_text_2000_response_64k_oldest_dropped_paging_keeps_them() {
    let dir = TempDir::new("lab-thoughts-");
    let words = |n: usize, tag: &str| (0..n).map(|i| format!("{tag}{i}")).collect::<Vec<_>>().join(" ");
    let recs: Vec<Value> =
        (0..60).map(|i| asst(i, json!([{ "type": "text", "text": words(2000, &format!("w{i}_")) }]))).collect();
    let f = write(&dir.path().join("s.jsonl"), &recs);
    let r = rt(&f, None, None, Some(60), false);
    for e in entries(&r) {
        assert!(e["text"].as_str().unwrap().encode_utf16().count() <= TEXT_MAX);
    }
    assert!(stringify(&r).len() <= RESPONSE_MAX);
    let n = entries(&r).len();
    assert!(n < 60 && n > 10, "{n}");
    assert_eq!(entries(&r)[0]["at"], json!(T0 + 59000), "the newest are kept");
    let oldest_kept = (entries(&r)[n - 1]["at"].as_i64().unwrap() - T0) / 1000;
    let p2 = rt(&f, next(&r), None, Some(60), false);
    assert_eq!(entries(&p2)[0]["at"], json!(T0 + (oldest_kept - 1) * 1000), "the dropped ones come on the next page");
}

#[test]
fn scan_cap_a_huge_line_is_skipped_across_pages_both_directions() {
    let dir = TempDir::new("lab-thoughts-");
    let huge = asst(1, json!([{ "type": "text", "text": "h".repeat(3 * 1024 * 1024) }]));
    let f = write(
        &dir.path().join("s.jsonl"),
        &[
            asst(0, json!([{ "type": "text", "text": "first" }])),
            huge,
            asst(2, json!([{ "type": "text", "text": "last" }])),
        ],
    );
    let mut got = Vec::new();
    let mut r = rt(&f, None, None, None, false);
    got.extend(texts(&r));
    let mut n = 0;
    while let Some(b) = next(&r) {
        n += 1;
        assert!(n < 10);
        r = rt(&f, Some(b), None, None, false);
        got.extend(texts(&r));
    }
    assert_eq!(got, ["last", "first"]);
    let mut fw = Vec::new();
    r = rt(&f, None, Some(0), None, false);
    fw.extend(texts(&r));
    n = 0;
    while let Some(a) = next(&r) {
        n += 1;
        assert!(n < 10);
        r = rt(&f, None, Some(a), None, false);
        fw.extend(texts(&r));
    }
    assert_eq!(fw, ["first", "last"]);
}

#[test]
fn system_reminders_and_meta_dropped_user_prompts_only_for_the_head() {
    let dir = TempDir::new("lab-thoughts-");
    let recs = [
        user(1, json!("fix the login bug<system-reminder>secret context here</system-reminder>")),
        user(2, json!([{ "type": "text", "text": "<system-reminder>only a reminder</system-reminder>" }])),
        user_x(3, json!("Caveat: meta stuff"), json!({ "isMeta": true })),
        user_x(
            4,
            json!("<channel source=\"plugin:telegram:telegram\" chat_id=\"1\">ship it</channel>"),
            json!({ "origin": { "kind": "channel" } }),
        ),
        user_x(5, json!("task finished"), json!({ "origin": { "kind": "task-notification", "producer": "x" } })),
        user_x(6, json!("keep going"), json!({ "origin": { "kind": "auto-continuation" } })),
        asst(7, json!([{ "type": "text", "text": "on it" }])),
    ];
    let f = write(&dir.path().join("s.jsonl"), &recs);
    let main = rt(&f, None, None, None, true);
    let got: Vec<(String, String, String)> = entries(&main)
        .iter()
        .map(|e| {
            let g = |k: &str| e[k].as_str().unwrap_or("-").to_string();
            (g("kind"), g("source"), g("text"))
        })
        .collect();
    let want: Vec<(String, String, String)> =
        [("text", "-", "on it"), ("user", "telegram", "ship it"), ("user", "terminal", "fix the login bug")]
            .iter()
            .map(|(a, b, c)| (a.to_string(), b.to_string(), c.to_string()))
            .collect();
    assert_eq!(got, want);
    let body = stringify(&main);
    assert!(!body.contains("secret context") && !body.contains("only a reminder") && !body.contains("meta stuff"));
    let sub = rt(&f, None, None, None, false);
    assert_eq!(entries(&sub).iter().map(|e| e["kind"].clone()).collect::<Vec<_>>(), [json!("text")]);
}

fn peer_fn(to: &str) -> Option<String> {
    (to == "other-session-id").then(|| "Doodee".to_string())
}

#[test]
fn peer_handbacks_and_cross_session_messages() {
    let r = record_entries(
        &user_x(
            1,
            json!("<agent-message from=\"a1\">report</agent-message>"),
            json!({ "origin": { "kind": "peer", "from": "a1", "name": "researcher", "handback": true, "handbackReportText": "R".repeat(900) } }),
        ),
        &plain(true),
    );
    assert_eq!(r[0]["kind"], "peer");
    assert_eq!(r[0]["from"], "researcher");
    assert_eq!(r[0]["handback"], true);
    assert!(r[0]["text"].as_str().unwrap().chars().count() <= 500);
    let pn: &dyn Fn(&str) -> Option<String> = &peer_fn;
    let o = EntryOpts { main: true, peer_name: Some(pn) };
    let x = record_entries(
        &user(2, json!("<cross-session-message from=\"abc\" session=\"other-session-id\" name=\"gendee-web\">hello secret body</cross-session-message>")),
        &o,
    );
    assert_eq!(stringify(&x), stringify(&json!([{ "at": T0 + 2000, "kind": "xmsg", "dir": "in", "peer": "Doodee" }])));
    let out = record_entries(
        &asst(
            3,
            json!([{ "type": "tool_use", "id": "t", "name": "SendMessage", "input": { "to": "other-session-id", "message": "hi there" } }]),
        ),
        &EntryOpts { main: false, peer_name: Some(pn) },
    );
    assert_eq!(out.iter().map(|e| e["kind"].clone()).collect::<Vec<_>>(), [json!("tool"), json!("xmsg")]);
    assert_eq!(
        stringify(&out[1]),
        stringify(&json!({ "at": T0 + 3000, "kind": "xmsg", "dir": "out", "peer": "Doodee" }))
    );
    assert!(!stringify(&out).contains("hi there"));
    // a peer origin pointing at another live session: an xmsg, handback kept
    let h = record_entries(
        &user_x(
            4,
            json!("body"),
            json!({ "origin": { "kind": "peer", "from": "other-session-id", "handback": true } }),
        ),
        &o,
    );
    assert_eq!(
        stringify(&h),
        stringify(&json!([{ "at": T0 + 4000, "kind": "xmsg", "dir": "in", "peer": "Doodee", "handback": true }]))
    );
}

#[test]
fn a_quoted_cross_session_tag_is_not_a_cross_session_message() {
    let pn: &dyn Fn(&str) -> Option<String> = &peer_fn;
    let main = EntryOpts { main: true, peer_name: Some(pn) };
    let kinds = |v: &[Value]| v.iter().map(|e| e["kind"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let tag = "<cross-session-message from=\"x\" session=\"other-session-id\">";
    // a Telegram prompt quoting the tag: still the prompt
    let p = record_entries(
        &user_x(
            1,
            json!(format!("<channel source=\"telegram\">look at {tag} parsing</channel>")),
            json!({ "origin": { "kind": "channel" } }),
        ),
        &main,
    );
    assert_eq!(kinds(&p), ["user"]);
    assert!(p[0]["text"].as_str().unwrap().contains("look at"));
    // a typed prompt that starts with the tag (human origin) stays a prompt
    let h = record_entries(
        &user_x(2, json!(format!("{tag} what is this?")), json!({ "origin": { "kind": "human" } })),
        &main,
    );
    assert_eq!(kinds(&h), ["user"]);
    // a task notification carrying a report about the detector: filtered, no fake xmsg
    let t = record_entries(
        &user_x(
            3,
            json!(format!("<task-notification>report: {tag}</task-notification>")),
            json!({ "origin": { "kind": "task-notification" } }),
        ),
        &main,
    );
    assert!(t.is_empty());
    // a sub-agent's task prompt quoting the tag mid-text: nothing
    let s = record_entries(
        &user(4, json!(format!("Fix the detector for {tag}"))),
        &EntryOpts { main: false, peer_name: Some(pn) },
    );
    assert!(s.is_empty());
    // the tag at the start but naming no live session: a plain prompt
    let n = record_entries(&user(5, json!("<cross-session-message from=\"nobody\">hi</cross-session-message>")), &main);
    assert_eq!(kinds(&n), ["user"]);
}

#[cfg(unix)]
#[test]
fn agent_transcript_main_plain_workflow_and_nothing_outside_the_root() {
    let tmp = TempDir::new("lab-thoughts-");
    let other = TempDir::new("lab-thoughts-out-");
    let root = tmp.path().to_path_buf();
    let pd = root.join("proj");
    let main = write(&pd.join("sid1.jsonl"), &numbered(1));
    let plain_f = write(&pd.join("sid1/subagents/agent-a1.jsonl"), &numbered(1));
    let wf = write(&pd.join("sid1/subagents/workflows/wf_r1/agent-w1.jsonl"), &numbered(1));
    let outside = write(&other.path().join("x.jsonl"), &numbered(1));
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, pd.join("sid1/subagents/agent-evil.jsonl")).unwrap();
    #[cfg(not(unix))]
    let _ = &outside; // symlinks need Developer Mode on Windows: the escape case is checked on unix
    let o = TranscriptOpts { root: root.clone(), main: None };
    assert_eq!(agent_transcript(&pd, "sid1", "main", &o), Some(main.clone()));
    assert_eq!(
        agent_transcript(&pd, "sid1", "main", &TranscriptOpts { root: root.clone(), main: Some(main.clone()) }),
        Some(main.clone())
    );
    assert_eq!(agent_transcript(&pd, "sid1", "a1", &o), Some(plain_f));
    assert_eq!(agent_transcript(&pd, "sid1", "w1", &o), Some(wf));
    assert_eq!(agent_transcript(&pd, "sid1", "evil", &o), None, "symlink out of the root");
    assert_eq!(agent_transcript(&pd, "sid1", "nope", &o), None);
    assert_eq!(agent_transcript(&pd, "sid1", "../x", &o), None);
    assert_eq!(agent_transcript(&pd, "sid1", &"a".repeat(65), &o), None, "ids are at most 64 chars");
    assert_eq!(
        agent_transcript(&pd, "sid1", "main", &TranscriptOpts { root: root.clone(), main: Some(outside) }),
        None
    );
    assert_eq!(agent_transcript(&pd, "sid1", "a1", &TranscriptOpts::default()), None, "no root, no file");
}

#[test]
fn read_thoughts_of_a_missing_file_is_empty() {
    let dir = TempDir::new("lab-thoughts-");
    let r = rt(&dir.path().join("nope.jsonl"), None, None, None, false);
    assert_eq!(stringify(&r), r#"{"entries":[],"next":null,"end":0,"redactedThinking":0}"#);
}

#[test]
fn clean_masks_env_names_cli_credentials_vendor_keys_and_opaque_values() {
    // fake values built at runtime
    let b64 = "bm90IGEgcmVhbCBzZWNyZXQgMTIzNDU2"; // Buffer.from('not a real secret 123456').toString('base64')
    let mixed = format!("{}{}{}", "abcDEF123", "ghiJKL456", "mnoPQR789");
    let cases: Vec<(String, String)> = vec![
        (format!("DELETE_SIG_KEY={b64} is set"), b64.into()),
        (format!("HKDF_SALT={b64}"), b64.into()),
        (format!("SUPABASE_SERVICE_ROLE_KEY: {mixed}"), mixed.clone()),
        ("TEST_ENC_KEY=\"short1\"".into(), "short1".into()),
        ("LINE_HANDOFF_KEY=abc".into(), "=abc".into()),
        (format!("curl -u admin:Hunter{} https://x", "2pass"), "Hunter2pass".into()),
        (format!("curl --user=admin:Pw{} https://x", "12345"), "Pw12345".into()),
        (format!("sshpass -p S3cret{} ssh pc03", "Pw"), "S3cretPw".into()),
        (format!("mysql -uroot -pS3{} db", "cret"), "S3cret".into()),
        (format!("psql --password=abc{} x", "12"), "abc12".into()),
        (format!("skey_{}", "test_5xab12cd34ef56gh78ij"), "5xab12cd34ef56gh78ij".into()),
        (format!("value={mixed}"), mixed.clone()),
    ];
    for (input, secret) in &cases {
        let out = clean(input, TEXT_MAX);
        assert!(!out.contains(secret.as_str()), "{input} → {out}");
        assert!(out.contains("***"), "{input} → {out}");
        assert!(!agent_lab::redact::redact_text(input).contains(secret.as_str()));
    }
    // ordinary commands and text stay readable
    for s in [
        "mkdir -p src/lib && npm test",
        "git log -p -3",
        "ssh -p 22 pc03",
        "cat .env | grep SIG",
        "the primary key: id column",
        "url=https://example.com/a/b",
        "ts=2026-12-19T10:00:00Z",
        "echo version=v1.2.3-beta",
        "DELETE_SIG_KEY is set",
    ] {
        assert_eq!(clean(s, TEXT_MAX), s);
        assert_eq!(agent_lab::redact::redact_text(s), s);
    }
}

#[test]
fn clean_cuts_long_input_at_a_word_break_and_caps_length() {
    // over RAW_MAX (64 Ki UTF-16 units): the partial last word is dropped before redaction
    let s = format!("{} tail", "ab ".repeat(30_000));
    let c = clean(&s, usize::MAX);
    assert!(c.encode_utf16().count() <= 64 * 1024);
    assert!(c.ends_with("ab"));
    assert_eq!(clean("  hello  ", 3), "he…");
    assert_eq!(clean("abc", 1), "a…");
    assert_eq!(input_preview(&json!({ "command": "  ls \n  -la ", "other": "x" })), "command: ls -la");
    assert_eq!(input_preview(&json!("str")), "");
}
