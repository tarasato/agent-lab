//! server::SHARED must equal SHARED_LIB in lib/live.mjs (the dev watcher's list).

use std::path::Path;

#[test]
fn shared_matches_live_mjs() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let src = std::fs::read_to_string(root.join("lib/live.mjs")).expect("lib/live.mjs");
    let line = src.lines().find(|l| l.contains("export const SHARED_LIB")).expect("SHARED_LIB line");
    let re = regex::Regex::new(r"'(lib/[^']+)'").unwrap();
    let mut js: Vec<String> = re.captures_iter(line).map(|c| format!("/{}", &c[1])).collect();
    let mut rs: Vec<String> = agent_lab::server::SHARED.iter().map(|s| s.to_string()).collect();
    js.sort();
    rs.sort();
    assert!(!js.is_empty());
    assert_eq!(rs, js);
}

#[test]
fn asset_versions_shape() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let a = agent_lab::dev::asset_versions(root);
    assert_eq!(a.css.len(), 12);
    assert_eq!(a.js.len(), 12);
}
