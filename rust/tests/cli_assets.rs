//! dev::asset_versions must equal assetVersions() in server.mjs (ported from test/live.test.mjs
//! "server dev mode: asset versions in the snapshot"), checked against node when it is installed.

use agent_lab::dev::asset_versions;
use std::path::{Path, PathBuf};
use std::process::Command;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

/// Node's `assetVersions(root)` as (css, js); None when node is missing.
fn node_versions(root: &Path) -> Option<(String, String)> {
    let code = format!(
        "const {{assetVersions}}=await import('./server.mjs');const v=assetVersions({});console.log(v.css+' '+v.js);",
        serde_json::to_string(&root.to_string_lossy()).unwrap()
    );
    let out = Command::new("node").args(["--input-type=module", "-e", &code]).current_dir(repo_root()).output().ok()?;
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let s = String::from_utf8(out.stdout).unwrap();
    let (c, j) = s.trim().split_once(' ').unwrap();
    Some((c.to_string(), j.to_string()))
}

fn is_hex12(s: &str) -> bool {
    s.len() == 12 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[test]
fn shape_and_stable() {
    let v = asset_versions(&repo_root());
    assert!(is_hex12(&v.css) && is_hex12(&v.js), "{v:?}");
    assert_eq!(asset_versions(&repo_root()), v, "stable while nothing changes");
}

#[test]
fn equals_node_on_the_repo() {
    let root = repo_root();
    let Some((css, js)) = node_versions(&root) else {
        eprintln!("node not found: skipped");
        return;
    };
    let v = asset_versions(&root);
    assert_eq!((v.css, v.js), (css, js));
}

#[test]
fn equals_node_on_a_fixture() {
    let root = std::env::temp_dir().join(format!("agentlab-assets-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let w = |rel: &str, body: &str| {
        let f = root.join(rel);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, body).unwrap();
    };
    w("public/index.html", "<!doctype html>");
    w("public/style.css", "a{}");
    w("public/Z.CSS", "b{}");
    w("public/sub/deep/app.js", "x()");
    w("public/sub/b.png", "\u{0}\u{1}png");
    w("public/.hidden.js", "skip");
    w("public/.dir/x.js", "skip");
    w("public/a-b.js", "dash sorts before slash");
    w("public/a/b.js", "nested");
    w("lib/state.mjs", "export {}");
    w("lib/live.mjs", "export const x = 1");
    w("lib/transcript.mjs", "not shared, not hashed");
    std::fs::create_dir_all(root.join("public/empty")).unwrap();
    let theirs = node_versions(&root);
    let v = asset_versions(&root);
    let before = v.clone();
    w("lib/transcript.mjs", "changed, still not hashed");
    assert_eq!(asset_versions(&root), before);
    w("public/style.css", "a{color:red}");
    let after = asset_versions(&root);
    assert_ne!(after.css, before.css);
    assert_eq!(after.js, before.js, "a css change leaves js alone");
    let _ = std::fs::remove_dir_all(&root);
    if let Some((css, js)) = theirs {
        assert_eq!((v.css, v.js), (css, js));
    } else {
        eprintln!("node not found: skipped the node comparison");
    }
}
