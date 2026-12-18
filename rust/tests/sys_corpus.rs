//! L1 parity for the sysparse port (owner: sys): rust/tests/fixtures/sys/sysparse.json is written
//! by gen-corpus.mjs from the real lib/sysparse.mjs; every case must match byte for byte.
#![cfg(feature = "parity")]

use agent_lab::js::stringify;
use agent_lab::sysparse::parity_call;
use serde_json::Value;

#[test]
fn sysparse_corpus() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/sys/sysparse.json");
    let cases: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut failed = Vec::new();
    for c in &cases {
        let f = c["fn"].as_str().unwrap();
        let out = parity_call(f, &c["input"]).unwrap_or_else(|| panic!("not a sysparse fn: {f}"));
        let (got, want) = (stringify(&out), stringify(&c["output"]));
        if got != want {
            failed.push(format!("{f}({})\n  got  {got}\n  want {want}", stringify(&c["input"])));
        }
    }
    assert!(cases.len() > 500);
    assert!(
        failed.is_empty(),
        "{} of {} mismatches:\n{}",
        failed.len(),
        cases.len(),
        failed[..failed.len().min(8)].join("\n")
    );
}
