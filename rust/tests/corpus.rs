//! L1 parity corpus (owner: core). `cargo test --features parity` loads parity/corpus/*.json
//! (written by parity/gen-corpus.mjs from the real lib/*.mjs) and compares every case exactly.
//! Each file is a list of `{fn, input, output}`; `dispatch` maps `fn` to the Rust port.
#![cfg(feature = "parity")]

use serde_json::Value;
use std::path::Path;

/// Run one corpus case. None = function not ported yet (counted, not failed).
fn dispatch(f: &str, input: &Value) -> Option<Value> {
    let _ = (f, input);
    None
}

#[test]
fn corpus() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("parity/corpus");
    let Ok(rd) = std::fs::read_dir(&dir) else {
        eprintln!("no corpus at {} (run `node parity/gen-corpus.mjs`)", dir.display());
        return;
    };
    let (mut ran, mut skipped, mut failed) = (0, 0, Vec::new());
    for e in rd.flatten() {
        let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
        let cases: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
        for c in cases {
            let f = c["fn"].as_str().unwrap_or("");
            match dispatch(f, &c["input"]) {
                None => skipped += 1,
                Some(out) => {
                    ran += 1;
                    if agent_lab::js::stringify(&out) != agent_lab::js::stringify(&c["output"]) {
                        failed.push(format!("{f}: {}", agent_lab::js::stringify(&c["input"])));
                    }
                }
            }
        }
    }
    eprintln!("corpus: {ran} ran, {skipped} not ported yet");
    assert!(failed.is_empty(), "{} mismatches, first: {}", failed.len(), failed[0]);
}
