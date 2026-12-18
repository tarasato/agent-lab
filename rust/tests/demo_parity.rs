//! L1 parity for demo (owner: demo): runs lib/demo.mjs `startDemo` under fake timers in Node
//! (setTimeout ordered by (deadline, creation), a delay below 1 ms waits 1 ms as in Node, Date.now() = virtual time) for two rounds and
//! compares every emitted batch with `schedule()` byte for byte. Skips when `node` is missing.
#![cfg(feature = "parity")]

use agent_lab::demo::{round_ms, schedule};
use agent_lab::js::stringify;
use serde_json::Value;
use std::path::Path;
use std::process::Command;

const T0: f64 = 1_700_000_000_123.0;

const DRIVER: &str = r#"
import { pathToFileURL } from 'node:url';
const T0 = Number(process.env.DEMO_T0), limit = Number(process.env.DEMO_LIMIT);
let now = T0, seq = 0; const timers = [];
globalThis.setTimeout = (fn, d) => { if (!(d >= 1)) d = 1; const t = { at: now + d, seq: seq++, fn }; timers.push(t); return t; };
globalThis.clearTimeout = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
Date.now = () => now;
const { startDemo } = await import(pathToFileURL(process.env.DEMO_ROOT + '/lib/demo.mjs'));
const out = [];
const stop = startDemo((evs) => out.push(evs), { scenario: process.env.DEMO_SCENARIO });
for (;;) {
  timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
  const t = timers[0];
  if (!t || t.at - T0 >= limit) break;
  timers.shift(); now = t.at; t.fn();
}
stop();
process.stdout.write(JSON.stringify(out));
"#;

/// Node's `JSON.stringify(batches)`, kept as text: serde_json (without `float_roundtrip`) may parse
/// a float like 0.46399999999999997 one ulp off, so the comparison is on the raw text.
fn node_batches(root: &Path, scenario: &str, limit: f64) -> Option<String> {
    let out = Command::new("node")
        .args(["--input-type=module", "-e", DRIVER])
        .env("DEMO_ROOT", root)
        .env("DEMO_T0", T0.to_string())
        .env("DEMO_LIMIT", limit.to_string())
        .env("DEMO_SCENARIO", scenario)
        .output()
        .ok()?;
    assert!(out.status.success(), "node failed: {}", String::from_utf8_lossy(&out.stderr));
    Some(String::from_utf8(out.stdout).expect("utf-8"))
}

#[test]
fn schedule_matches_node_two_rounds() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    for sc in ["default", "swarm", "world", "unknown"] {
        let len = round_ms(sc);
        let Some(node) = node_batches(root, sc, 2.0 * len) else {
            eprintln!("node not found, skipping demo parity");
            return;
        };
        // offsets are implied by each event's ts (= t0 + offset), so only the batches are compared
        let mut rust: Vec<Vec<Value>> = schedule(sc, 1, T0).into_iter().map(|(_, e)| e).collect();
        rust.extend(schedule(sc, 2, T0 + len).into_iter().map(|(_, e)| e));
        let mut rust_rounds = rust;
        let rust = stringify(&rust_rounds);
        if node != rust {
            let at = node.bytes().zip(rust.bytes()).position(|(a, b)| a != b).unwrap_or(node.len().min(rust.len()));
            let from = at.saturating_sub(200);
            panic!(
                "{sc}: differs at byte {at}\n node: {}\n rust: {}",
                &node[from..(at + 200).min(node.len())],
                &rust[from..(at + 200).min(rust.len())]
            );
        }
        let n: Vec<Value> = serde_json::from_str(&node).unwrap();
        assert!(n.len() > 60, "{sc}: {} batches", n.len());
        if sc == "world" {
            // three rounds: the sleeper only plays in the first, xmsg keys move on
            let Some(node3) = node_batches(root, sc, 3.0 * len) else { return };
            rust_rounds.extend(schedule(sc, 3, T0 + 2.0 * len).into_iter().map(|(_, e)| e));
            assert_eq!(node3, stringify(&rust_rounds), "world: three rounds");
        }
    }
}
