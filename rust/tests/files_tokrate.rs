//! Token rate from transcript files (twin of test/tokrate.test.mjs; the record logic itself is
//! covered by the tokenRate parity corpus).
use agent_lab::clock::{SharedClock, VirtualClock};
use agent_lab::tokrate::{latest_rate, rate_of, RateCache, RATE_TAILS};
use agent_lab::transcript::{parse_jsonl, read_latest_usage};
use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;

fn at(s: u32) -> String {
    format!("2026-12-19T10:00:{s:02}Z")
}
fn user(s: u32) -> Value {
    json!({ "type": "user", "timestamp": at(s), "message": { "content": "x" } })
}
fn req(s: u32) -> Value {
    json!({ "type": "api-request", "timestamp": at(s) })
}
fn reply(id: &str, s: u32, out: u32) -> Value {
    json!({ "parentUuid": null, "type": "assistant", "timestamp": at(s), "message": { "id": id, "stop_reason": "end_turn", "usage": { "output_tokens": out } } })
}
fn jsonl(rs: &[Value]) -> String {
    rs.iter().map(|r| r.to_string() + "\n").collect()
}
fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("alab-tokrate-{}-{name}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d.join("t.jsonl")
}

#[test]
fn one_reply_counts_once_and_waits_do_not_count() {
    let tps = |rs: &[Value]| rate_of(rs, true, false).map(|r| r.tps);
    assert_eq!(tps(&[user(0), reply("a", 4, 500), user(6), reply("a", 10, 500)]), Some(50.0));
    assert_eq!(tps(&[user(0), req(30), reply("a", 35, 500)]), Some(100.0));
    assert_eq!(tps(&[user(0), reply("a", 5, 49)]), None);
    assert_eq!(tps(&[user(0), reply("a", 0, 500)]), None, "never infinite");
}

#[test]
fn latest_rate_reads_the_tail_and_the_cache_reports_new_replies_only() {
    let f = tmp("tail");
    let pad = json!({ "type": "attachment", "x": "y".repeat(4000) });
    let recs =
        [user(0), req(1), reply("a", 5, 400), user(6), req(6), reply("b", 7, 900), pad, user(14), reply("b", 15, 900)];
    std::fs::write(&f, jsonl(&recs)).unwrap();
    assert_eq!(latest_rate(&f, true, &[1000]), None, "a reply cut by the tail is not timed");
    assert_eq!(latest_rate(&f, true, &[1000, 100_000]).unwrap().tps, 100.0);
    assert_eq!(latest_rate(&f.with_extension("nope"), true, &RATE_TAILS), None);
    let mut c = RateCache::default();
    assert!(c.fresh(&f, true).is_some());
    assert_eq!(c.fresh(&f, true), None);
    let mut h = std::fs::OpenOptions::new().append(true).open(&f).unwrap();
    write!(h, "{}", jsonl(&[user(20)])).unwrap();
    assert_eq!(c.fresh(&f, true), None, "same reply");
    write!(h, "{}{{\"type\":\"assist", jsonl(&[req(20), reply("c", 24, 400)])).unwrap();
    assert_eq!(c.fresh(&f, true).unwrap().tps, 100.0);
}

#[test]
fn permission_mode_is_known_before_the_first_reply() {
    let f = tmp("perm");
    let pm = json!({ "type": "permission-mode", "permissionMode": "bypassPermissions" });
    std::fs::write(&f, jsonl(&[pm.clone(), user(0)])).unwrap();
    let u = read_latest_usage(&f).unwrap();
    assert_eq!(u.perm.as_deref(), Some("bypassPermissions"));
    assert!(u.ctx.is_nan());
    let clock: SharedClock = VirtualClock::at(5.0);
    let evs = parse_jsonl(&jsonl(&[pm.clone(), pm]), "S", "main", clock);
    assert_eq!(
        evs,
        vec![json!({ "ts": 5.0, "sid": "S", "aid": "main", "type": "usage", "perm": "bypassPermissions" })]
    );
}
