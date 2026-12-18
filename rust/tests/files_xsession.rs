//! Port of test/xsession.test.mjs (lib-level cases: names, country, session index, markers,
//! resolveMarker, seenSet, scanner). The server-level cases (publish / sync / reducer) belong to
//! the server wiring and model tests.

#[path = "fixtures/files/common.rs"]
mod common;

use agent_lab::mapping::sanitize;
use agent_lab::state::{apply, State};
use agent_lab::xsession::*;
use common::*;
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

const T0: f64 = 1_700_000_000_000.0;
const SA: &str = "aaaaaaaa-1111-4111-8111-000000000001";
const SB: &str = "bbbbbbbb-2222-4222-8222-000000000002";
const SB2: &str = "bbbbbbbb-3333-4333-8333-000000000003"; // shares an 8-char prefix with SB
const SUB: &str = "a1b2c3d4e5f6a7b8c"; // a sub-agent of SA (17 chars, like real ids)

fn ev(st: &mut State, v: Value) {
    let e = sanitize(&v, T0).expect("event");
    apply(st, &e, T0);
}

fn names(a: &str, t: &str) -> Names {
    Names { agent_name: a.into(), custom_title: t.into() }
}

fn world_names() -> IndexMap<String, Names> {
    let mut m = IndexMap::new();
    m.insert(SA.to_string(), names("Aurora", ""));
    m.insert(SB.to_string(), names("Brimstone", "api work"));
    m.insert(SB2.to_string(), Names::default());
    m
}

fn world() -> (State, SessionIndex) {
    let mut st = State::new();
    for sid in [SA, SB, SB2] {
        ev(&mut st, json!({ "ts": T0, "sid": sid, "aid": "main", "type": "session" }));
    }
    ev(&mut st, json!({ "ts": T0, "sid": SA, "aid": SUB, "type": "agent_start", "label": "Helper" }));
    let idx = session_index(&st, &world_names());
    (st, idx)
}

fn out_m(to: &str, sid: &str, aid: &str) -> Value {
    json!({ "ts": T0, "sid": sid, "aid": aid, "type": "xmsg", "_xto": to, "k": "toolu_1" })
}
fn out(to: &str) -> Value {
    out_m(to, SA, "main")
}
fn inb_m(refs: &[&str], handback: bool, sid: &str, aid: &str) -> Value {
    json!({ "ts": T0, "sid": sid, "aid": aid, "type": "xmsg", "_xin": { "refs": refs, "handback": handback }, "k": "in:u1" })
}
fn inb(refs: &[&str], handback: bool) -> Value {
    inb_m(refs, handback, SA, "main")
}

/// resolveMarker with an already-built index (as the JS tests pass `idx` directly).
fn rm(st: &State, m: &Value) -> Option<Value> {
    let mut idx = None;
    let mut build = || session_index(st, &world_names());
    resolve_marker(st, &mut idx, &mut build, m)
}

fn r(sid: &str, aid: &str) -> Option<(String, String)> {
    Some((sid.to_string(), aid.to_string()))
}

#[test]
fn session_index_sid_prefix_names_sub_agent() {
    let (_, idx) = world();
    assert_eq!(idx.resolve(SB), r(SB, "main"));
    assert_eq!(idx.resolve(&SB[..13]), r(SB, "main"));
    assert_eq!(idx.resolve("bbbbbbbb"), None, "ambiguous prefix");
    assert_eq!(idx.resolve("bbbbbbb"), None, "prefix shorter than 8");
    assert_eq!(idx.resolve("brimstone"), r(SB, "main"));
    assert_eq!(idx.resolve("API work"), r(SB, "main"));
    assert_eq!(idx.resolve(SUB), r(SA, SUB));
    assert_eq!(idx.resolve("main"), None);
    assert_eq!(idx.resolve("nobody"), None);
    assert_eq!(idx.size(), 3);
}

#[test]
fn session_index_most_recent_name_wins() {
    let mut st = State::new();
    ev(&mut st, json!({ "ts": T0, "sid": SA, "aid": "main", "type": "session" }));
    let e = sanitize(&json!({ "ts": T0 + 5000.0, "sid": SB, "aid": "main", "type": "session" }), T0 + 5000.0).unwrap();
    apply(&mut st, &e, T0 + 5000.0);
    let mut nm = IndexMap::new();
    nm.insert(SA.to_string(), names("Twin", ""));
    nm.insert(SB.to_string(), names("twin", ""));
    assert_eq!(session_index(&st, &nm).resolve("TWIN"), r(SB, "main"));
}

#[test]
fn resolver_outbound() {
    let (st, _) = world();
    assert_eq!(rm(&st, &out(SUB)), None, "own sub-agent: the talk animation covers it");
    assert_eq!(rm(&st, &out("Helper")), None, "own agent by label");
    assert_eq!(rm(&st, &out("main")), None);
    assert_eq!(rm(&st, &out("Aurora")), None, "own session name");
    assert_eq!(rm(&st, &out("nobody")), None);
    for to in [SB, &SB[..12], "Brimstone"] {
        let x = rm(&st, &out(to)).unwrap();
        assert_eq!(
            x,
            json!({ "ts": T0 as i64, "sid": SA, "aid": "main", "type": "xmsg", "k": "toolu_1", "toSid": SB, "toAid": "main", "kind": "xsession" }),
            "{to}"
        );
        assert_eq!(agent_lab::js::stringify(&x).find("\"ts\":1700000000000,"), Some(1));
        assert!(sanitize(&x, T0).is_some());
    }
    // a sub-agent of another session writes to our head
    let y = rm(&st, &out_m("Aurora", SB, "zzzzzzzzzzzzzzzzz")).unwrap();
    let f = |k: &str| s(&y, k);
    assert_eq!([f("sid"), f("aid"), f("toSid"), f("toAid")], [SB, "zzzzzzzzzzzzzzzzz", SA, "main"]);
}

#[test]
fn resolver_inbound() {
    let (st, _) = world();
    let cross = rm(&st, &inb(&[SB], true)).unwrap();
    assert_eq!(
        cross,
        json!({ "ts": T0 as i64, "sid": SB, "aid": "main", "type": "xmsg", "k": "in:u1", "toSid": SA, "toAid": "main", "kind": "handback" })
    );
    assert_eq!(s(&rm(&st, &inb(&["Brimstone"], false)).unwrap(), "kind"), "xsession");
    let same = rm(&st, &inb(&[SUB], true)).unwrap();
    assert_eq!(
        same,
        json!({ "ts": T0 as i64, "sid": SA, "aid": SUB, "type": "xmsg", "k": "in:u1", "toSid": SA, "toAid": "main", "kind": "handback" })
    );
    assert_eq!(rm(&st, &inb(&["nobody"], false)), None);
    assert_eq!(rm(&st, &inb_m(&[SUB], true, SA, SUB)), None, "from itself");
    // not a marker
    assert_eq!(rm(&st, &json!({ "type": "xmsg", "sid": SA, "_xto": SB })), None, "no k");
    assert_eq!(rm(&st, &json!({ "type": "tool_start", "sid": SA, "k": "x", "_xto": SB })), None);
}

#[test]
fn resolve_marker_lazy_index() {
    let (st, _) = world();
    let mut built = 0;
    let mut idx = None;
    let mut build = || {
        built += 1;
        session_index(&st, &world_names())
    };
    assert_eq!(resolve_marker(&st, &mut idx, &mut build, &out(SUB)), None);
    assert_eq!(resolve_marker(&st, &mut idx, &mut build, &out("main")), None);
    let same = resolve_marker(&st, &mut idx, &mut build, &inb(&[SUB], false)).unwrap();
    assert_eq!(s(&same, "kind"), "send");
    assert!(idx.is_none(), "own-session targets: no index");
    assert_eq!(s(&resolve_marker(&st, &mut idx, &mut build, &out(SB)).unwrap(), "toSid"), SB);
    assert_eq!(s(&resolve_marker(&st, &mut idx, &mut build, &out("Brimstone")).unwrap(), "toSid"), SB);
    drop(build);
    assert_eq!(built, 1, "built once, then cached");
    assert!(idx.is_some());
}

#[test]
fn markers_send_message_peer_origin_tags() {
    let asst = json!({ "type": "assistant", "timestamp": NOW_ISO, "message": { "content": [
        { "type": "tool_use", "id": "toolu_9", "name": "SendMessage", "input": { "to": "Brimstone", "message": "SECRET BODY" } },
        { "type": "tool_use", "id": "toolu_8", "name": "SendMessage", "input": { "recipient": SB, "content": "SECRET BODY" } },
        { "type": "tool_use", "id": "toolu_7", "name": "SendMessage", "input": { "to": "main", "message": "x" } },
        { "type": "tool_use", "id": "toolu_6", "name": "Read", "input": { "file_path": "/x" } },
    ] } });
    let m = markers_from_record(&asst, SA, "main", None, 1.0);
    let pairs: Vec<(String, String)> = m.iter().map(|x| (s(x, "_xto"), s(x, "k"))).collect();
    assert_eq!(pairs, vec![("Brimstone".into(), "toolu_9".into()), (SB.to_string(), "toolu_8".into())]);
    assert_eq!(
        m[0],
        json!({ "ts": T0 as i64, "sid": SA, "aid": "main", "type": "xmsg", "_xto": "Brimstone", "k": "toolu_9" })
    );
    assert!(!l(json!(m)).contains("SECRET"));
    // no timestamp → now
    let mut no_ts = asst.clone();
    no_ts.as_object_mut().unwrap().remove("timestamp");
    assert_eq!(markers_from_record(&no_ts, SA, "main", None, 42.0)[0]["ts"], json!(42));

    let peer = json!({ "type": "user", "uuid": "u-1", "origin": { "kind": "peer", "from": SB, "name": "x", "senderTaskId": "t", "body": "SECRET BODY", "handback": true, "handbackReportText": "SECRET" }, "message": { "role": "user", "content": "<agent-message from=\"zzz\">SECRET BODY</agent-message>" } });
    let p = markers_from_record(&peer, SA, "main", Some(T0), 0.0);
    assert_eq!(
        p,
        vec![
            json!({ "ts": T0 as i64, "sid": SA, "aid": "main", "type": "xmsg", "_xin": { "refs": [SB], "handback": true }, "k": "in:u-1" })
        ]
    );
    let with_origin = |o: Value| {
        let mut v = peer.clone();
        v["origin"] = o;
        markers_from_record(&v, SA, "main", Some(T0), 0.0)
    };
    assert_eq!(
        with_origin(json!({ "kind": "channel", "from": "telegram" }))[0]["_xin"]["refs"],
        json!(["zzz"]),
        "known non-peer origins fall back to the tag"
    );
    assert_eq!(
        with_origin(json!({ "kind": "relay", "from": SB }))[0]["_xin"]["refs"],
        json!([SB]),
        "unknown origin kind with a from"
    );
    assert_eq!(with_origin(json!({ "from": SB }))[0]["_xin"]["refs"], json!([SB]), "no kind");
    // no uuid: senderTaskId + ts
    let mut nouuid = peer.clone();
    nouuid.as_object_mut().unwrap().remove("uuid");
    assert_eq!(s(&markers_from_record(&nouuid, SA, "main", Some(T0), 0.0)[0], "k"), "in:t1700000000000");

    let tagged = json!({ "type": "user", "uuid": "u-2", "message": { "role": "user", "content": [{ "type": "text", "text": format!("<cross-session-message from=\"Brimstone\" session=\"{SB}\" name=\"bob\">SECRET BODY</cross-session-message>") }] } });
    let t = markers_from_record(&tagged, SA, "main", Some(T0), 0.0);
    assert_eq!(t[0]["_xin"]["refs"], json!([SB, "Brimstone", "bob"]));
    assert_eq!(t[0]["_xin"]["handback"], json!(false));
    assert!(!l(json!(t)).contains("SECRET"));
    assert_eq!(
        markers_from_record(
            &json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "content": "<agent-message from=\"x\">" }] } }),
            SA,
            "main",
            None,
            0.0
        ),
        Vec::<Value>::new()
    );
    assert!(markers_from_record(&json!({ "type": "user" }), SA, "main", None, 0.0).is_empty());
    assert!(markers_from_record(&json!("x"), SA, "main", None, 0.0).is_empty());
}

#[test]
fn tag_attrs_opening_tag_only() {
    let (tag, attrs) =
        tag_attrs("hi <agent-message from=\"abc\" summary=\"s\">body from=\"evil\"</agent-message>").unwrap();
    assert_eq!(tag, "agent-message");
    assert_eq!(
        attrs.into_iter().collect::<Vec<_>>(),
        vec![("from".into(), "abc".into()), ("summary".into(), "s".into())]
    );
    let (tag, attrs) = tag_attrs("<cross-session-message session='x'>").unwrap();
    assert_eq!(tag, "cross-session-message");
    assert!(attrs.is_empty(), "double quotes only");
    assert_eq!(tag_attrs("no tags here"), None);
    assert_eq!(tag_attrs(&("x".repeat(5000) + "<agent-message from=\"late\">")), None, "only the head of the text");
    let (_, attrs) = tag_attrs("<agent-message FROM=\"a\">").unwrap();
    assert_eq!(attrs.get("from").map(String::as_str), Some("a"), "names lower-cased");
    assert_eq!(tag_attrs("<agent-messages from=\"a\">"), None, "word boundary");
}

fn send(id: &str) -> String {
    l(
        json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": id, "name": "SendMessage", "input": { "to": SB, "message": "m" } }] } }),
    ) + "\n"
}

#[test]
fn scanner_appended_bytes_prefilter_dedupe() {
    let tmp = TempDir::new("agentlab-xs-");
    let f = tmp.path().join(format!("{SA}.jsonl"));
    let filler =
        l(json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": "x".repeat(2000) }] } }))
            + "\n";
    write(&f, &(send("old1") + &filler.repeat(50)));
    let (_c, clock) = clock();
    let list: Vec<(String, PathBuf)> = vec![(SA.to_string(), f.clone())];
    let mut sc = Scanner::new(SCAN_BUDGET, SEEN_MAX, clock.clone());
    assert!(sc.scan(&list).is_empty(), "a new transcript starts at its end");
    assert_eq!(sc.stats().bytes_read, 0);
    let size = || fs::metadata(&f).unwrap().len();
    let before = size();
    assert_eq!(sc.offsets().get(&f).map(|o| o.pos), Some(before));
    append(&f, &(filler.clone() + &send("new1")));
    let m = sc.scan(&list);
    assert_eq!(m.iter().map(|x| s(x, "k")).collect::<Vec<_>>(), ["new1"]);
    assert_eq!(m[0]["ts"], json!(NOW as i64), "no timestamp → the clock");
    assert_eq!(s(&m[0], "sid"), SA);
    assert_eq!(sc.stats().bytes_read, size() - before, "only the appended bytes");
    assert_eq!(sc.stats().parsed, 1, "the filler line never reaches the JSON parser");
    assert!(sc.scan(&list).is_empty(), "nothing new");
    // a half-written line waits for its newline
    let line = send("new2");
    append(&f, &line[..30]);
    assert!(sc.scan(&list).is_empty());
    append(&f, &(line[30..].to_string() + &send("new1")));
    assert_eq!(sc.scan(&list).iter().map(|x| s(x, "k")).collect::<Vec<_>>(), ["new2"], "new1 again is deduped");
    // budget: at most `budget` bytes per call
    let mut small = Scanner::new(4096, SEEN_MAX, clock.clone());
    small.scan(&list);
    append(&f, &(filler.repeat(10) + &send("late")));
    let (mut got, mut calls) = (Vec::new(), 0);
    while got.is_empty() && calls < 20 {
        got = small.scan(&list);
        calls += 1;
    }
    assert_eq!(got.iter().map(|x| s(x, "k")).collect::<Vec<_>>(), ["late"]);
    assert!(calls > 3, "spread over several ticks");
    // a file no longer listed is forgotten; truncation restarts at the end
    assert!(sc.scan(&[]).is_empty());
    assert!(sc.offsets().is_empty());
    sc.scan(&list);
    fs::write(&f, send("trunc")).unwrap();
    assert!(sc.scan(&list).is_empty(), "truncated: carry on from its end");
    assert_eq!(sc.offsets().get(&f).map(|o| o.pos), Some(size()));
}

#[test]
fn scanner_skips_a_line_bigger_than_the_budget() {
    let tmp = TempDir::new("agentlab-xs-");
    let f = tmp.path().join(format!("{SA}.jsonl"));
    write(&f, "");
    let (_c, clock) = clock();
    let list = vec![(SA.to_string(), f.clone())];
    let mut sc = Scanner::new(1024, SEEN_MAX, clock);
    sc.scan(&list);
    // a huge SendMessage line (no newline within one budget), then a normal one
    let huge = l(
        json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": "huge", "name": "SendMessage", "input": { "to": SB, "message": "y".repeat(3000) } }] } }),
    ) + "\n";
    append(&f, &(huge + &send("after")));
    let mut got = Vec::new();
    for _ in 0..10 {
        got.extend(sc.scan(&list));
    }
    assert_eq!(got.iter().map(|x| s(x, "k")).collect::<Vec<_>>(), ["after"]);
}

#[test]
fn seen_set_keeps_last_max() {
    let mut s = SeenSet::new(3);
    for k in ["a", "b", "c", "d"] {
        assert!(s.add(k));
    }
    assert!(!s.add("d"));
    assert!(s.add("a"), "forgotten after max keys");
    assert_eq!(s.len(), 3);
}

#[test]
fn names_and_country() {
    let tmp = TempDir::new("agentlab-xs-");
    let dir = tmp.path().join("-home-me-works-my-app");
    let f = dir.join(format!("{SA}.jsonl"));
    write(&f, &(l(json!({ "type": "custom-title", "customTitle": "Fix login", "sessionId": SA })) + "\n"));
    let mut nc = NameCache::new(64);
    assert_eq!(nc.get(&f), Some(names("", "Fix login")));
    append(&f, &(l(json!({ "type": "agent-name", "agentName": "Aurora", "sessionId": SA })) + "\n"));
    set_mtime(&f, NOW + 5000.0);
    assert_eq!(nc.get(&f), Some(names("Aurora", "Fix login")));
    assert_eq!(nc.get(&dir.join("missing.jsonl")), None);
    assert_eq!(nc.len(), 1);
    assert_eq!(names_from_text("{\"type\":\"agent-name\",\"agentName\":\"  \"}", &Names::default()), Names::default());
    assert_eq!(
        names_from_text("{\"type\":\"agent-name\",\"agentName\":\"B\"}\nnot json \"agent-name\"", &names("A", "T")),
        names("B", "T")
    );

    assert_eq!(project_segment("-home-me-works-my-app", "my-app"), "my-app");
    assert_eq!(project_segment("-home-me-works-my-app", ""), "app");
    assert_eq!(project_segment("-home-me-works-my.app", "my.app"), "my.app");
    assert_eq!(project_segment("-home-me-works-my-app--", ""), "app");
    assert_eq!(project_segment("", ""), "");
    let k = country_key("-home-me-works-my-app");
    assert!(
        k.len() == 13 && k.starts_with('p') && k[1..].bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );
    assert_eq!(country_key("abc"), "pa9993e364706");
    assert_eq!(
        country_of("-home-me-works-my-app", Some(&names("Aurora", "")), "my-app"),
        Country { name: "Aurora".into(), key: k.clone() }
    );
    assert_eq!(country_of("-home-me-works-my-app", Some(&names("", "Fix login")), "").name, "Fix login");
    assert_eq!(country_of("-home-me-works-my-app", Some(&Names::default()), "my-app").name, "my-app");
    assert_eq!(country_of("-x", Some(&names(&"Long name ".repeat(8), "")), "").name.chars().count(), 32);
    assert_eq!(country_of("---", None, "cwd").name, "cwd");
    let c = country_of("-home-me-works-my-app", None, "my-app");
    assert_eq!(l(json!({ "country": c })), format!("{{\"country\":{{\"name\":\"my-app\",\"key\":\"{k}\"}}}}"));
}

#[test]
fn name_cache_evicts_oldest() {
    let tmp = TempDir::new("agentlab-xs-");
    let mut nc = NameCache::new(2);
    for i in 0..3 {
        let f = tmp.path().join(format!("{i}.jsonl"));
        write(&f, &(l(json!({ "type": "agent-name", "agentName": format!("n{i}") })) + "\n"));
        assert_eq!(nc.get(&f).unwrap().agent_name, format!("n{i}"));
    }
    assert_eq!(nc.len(), 2);
}
