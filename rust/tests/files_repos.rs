//! Port of test/repos.test.mjs, lib-level cases (owner: files): resolver (plain .git dir, submodule,
//! worktree, detached HEAD), caching counts, toolPaths, leadingCd. The server-level repo event cases
//! live with the server wiring.

use agent_lab::clock::{Clock, SharedClock, VirtualClock};
use agent_lab::repos::{
    leading_cd, read_head, tool_paths, RepoInfo, RepoResolver, DIR_CACHE_MAX, HEAD_RESTAT_MS, MISS_TTL_MS, PATHS_MAX,
    REPO_KINDS,
};
use serde_json::json;
use sha1::{Digest, Sha1};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const SHA: &str = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn w(root: &Path, p: &str, txt: &str) {
    let f = root.join(p);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, txt).unwrap();
}

/// tmp tree: main (plain .git dir) with a submodule (gitdir: ../.git/modules/x), a worktree and a detached checkout.
fn fixture() -> Tmp {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir =
        std::env::temp_dir().join(format!("lab-repos-rs-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let root = fs::canonicalize(&dir).unwrap();
    w(&root, "main/.git/HEAD", "ref: refs/heads/feat/world\n");
    w(&root, "main/src/deep/a.js", "x");
    w(&root, "main/.git/modules/x/HEAD", "ref: refs/heads/version-7\n");
    w(&root, "main/x/.git", "gitdir: ../.git/modules/x\n");
    w(&root, "main/x/lib/b.js", "x");
    w(&root, "main/.git/worktrees/wt1/HEAD", "ref: refs/heads/fix/bug\n");
    w(&root, "wt1/.git", &format!("gitdir: {}\n", root.join("main/.git/worktrees/wt1").display()));
    w(&root, "wt1/c.js", "x");
    w(&root, "det/.git/HEAD", &format!("{SHA}\n"));
    w(&root, "plain/file.txt", "x");
    Tmp(root)
}

fn key(p: &Path) -> String {
    let d = Sha1::digest(p.to_str().unwrap().as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect::<String>()[..12].to_string()
}

fn s(p: PathBuf) -> String {
    p.to_str().unwrap().to_string()
}

fn info(key: String, name: &str, branch: &str, kind: &str) -> RepoInfo {
    RepoInfo { key, name: name.into(), branch: branch.into(), kind: kind.into() }
}

#[test]
fn repo_of_plain_submodule_worktree_detached_nothing_absolute_leaves() {
    let t = fixture();
    let root = &t.0;
    let mut r = RepoResolver::new(VirtualClock::at(1_000_000.0));
    let m = r.repo_of(&s(root.join("main/src/deep/a.js"))).unwrap();
    assert_eq!(m, info(key(&root.join("main")), "main", "feat/world", "repo"));
    assert_eq!(r.repo_of(&s(root.join("main"))), Some(m.clone())); // the root dir itself
    assert_eq!(
        r.repo_of(&s(root.join("main/x/lib/b.js"))),
        Some(info(key(&root.join("main/x")), "x", "version-7", "submodule"))
    );
    assert_eq!(r.repo_of(&s(root.join("wt1/c.js"))), Some(info(key(&root.join("wt1")), "wt1", "fix/bug", "worktree")));
    assert_eq!(r.repo_of(&s(root.join("det"))), Some(info(key(&root.join("det")), "det", &SHA[..7], "repo")));
    assert_eq!(read_head(&root.join("det/.git")), "a1b2c3d");
    // a submodule inside a linked worktree, and a worktree of a submodule
    w(root, "main/.git/worktrees/wt1/modules/y/HEAD", "ref: refs/heads/version-9\n");
    w(root, "wt1/y/.git", "gitdir: ../../main/.git/worktrees/wt1/modules/y\n");
    w(root, "wt1/y/z.js", "x");
    w(root, "main/.git/modules/x/worktrees/xw/HEAD", "ref: refs/heads/fix/x\n");
    w(root, "xw/.git", &format!("gitdir: {}\n", root.join("main/.git/modules/x/worktrees/xw").display()));
    let y = r.repo_of(&s(root.join("wt1/y/z.js"))).unwrap();
    assert_eq!((y.kind.as_str(), y.branch.as_str()), ("submodule", "version-9"));
    assert_eq!(r.repo_of(&s(root.join("xw"))).unwrap().kind, "worktree");
    // a file about to be written: its folder counts
    assert_eq!(r.repo_of(&s(root.join("main/src/new-file.js"))).unwrap().name, "main");
    assert_eq!(r.repo_of("relative/path.js"), None);
    assert_eq!(r.repo_of(""), None);
    let rootstr = root.to_str().unwrap();
    for x in [m, r.repo_of(&s(root.join("wt1/c.js"))).unwrap()] {
        let j = serde_json::to_string(&x).unwrap();
        assert!(!j.contains(rootstr), "{j}");
        assert!(j.starts_with(r#"{"key":"#), "field order: {j}");
    }
    assert_eq!(REPO_KINDS, ["repo", "submodule", "worktree"]);
}

#[test]
fn repo_of_caches_lru_head_restat_and_misses() {
    let t = fixture();
    let root = &t.0;
    let vc = VirtualClock::at(1_000_000.0);
    let clock: SharedClock = vc.clone();
    let mut r = RepoResolver::new(clock);
    let f = s(root.join("main/src/deep/a.js"));
    assert_eq!(r.repo_of(&f).unwrap().branch, "feat/world");
    let (walks, reads) = r.stats();
    assert_eq!(r.repo_of(&f).unwrap().branch, "feat/world");
    assert_eq!(r.repo_of(&s(root.join("main/src"))).unwrap().branch, "feat/world"); // walked-through dir: cached
    assert_eq!(r.stats().0, walks, "cache hit: no walk");
    assert_eq!(r.stats().1, reads, "cache hit: no HEAD read");

    // checkout: HEAD changes; within 5 s the cached branch stays, after 5 s it is re-read
    let head = root.join("main/.git/HEAD");
    fs::write(&head, "ref: refs/heads/other\n").unwrap();
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(10);
    fs::File::options().write(true).open(&head).unwrap().set_modified(later).unwrap();
    vc.advance(HEAD_RESTAT_MS - 1.0);
    assert_eq!(r.repo_of(&f).unwrap().branch, "feat/world");
    vc.advance(2.0);
    assert_eq!(r.repo_of(&f).unwrap().branch, "other");
    assert_eq!(r.stats().1, reads + 1);
    vc.advance(HEAD_RESTAT_MS + 1.0); // re-stat, mtime unchanged: no re-read
    r.repo_of(&f);
    assert_eq!(r.stats().1, reads + 1);

    // a missing path → None, cached 30 s (even once it appears)
    let gone = s(root.join("nowhere/deeper/z.js"));
    assert_eq!(r.repo_of(&gone), None);
    fs::create_dir_all(root.join("nowhere/deeper")).unwrap();
    fs::create_dir_all(root.join("nowhere/.git")).unwrap();
    fs::write(root.join("nowhere/.git/HEAD"), "ref: refs/heads/late\n").unwrap();
    vc.advance(MISS_TTL_MS - 1.0);
    assert_eq!(r.repo_of(&gone), None);
    vc.advance(2.0);
    assert_eq!(r.repo_of(&gone).unwrap().branch, "late");

    // outside any repo → None
    assert_eq!(r.repo_of(&s(root.join("plain/file.txt"))), None);
    assert!(r.sizes().0 <= DIR_CACHE_MAX);
    assert!(vc.now_ms() > 1_000_000.0);
}

#[test]
fn repo_of_outside_any_repo_is_cached_for_the_miss_ttl() {
    let t = fixture();
    let root = &t.0;
    let vc = VirtualClock::at(5_000.0);
    let mut r = RepoResolver::new(vc.clone());
    let p = s(root.join("plain/file.txt"));
    // the fixture lives in the temp dir, which may itself be inside a checkout; only check caching
    let first = r.repo_of(&p);
    let walks = r.stats().0;
    assert_eq!(r.repo_of(&p), first);
    assert_eq!(r.stats().0, walks, "a cached miss (or hit) does not walk again");
    if first.is_none() {
        vc.advance(MISS_TTL_MS + 1.0);
        r.repo_of(&p);
        assert_eq!(r.stats().0, walks + 1, "an expired miss walks again");
    }
}

#[test]
fn tool_paths_file_notebook_glob_grep_leading_cd_cwd_last_absolute_only() {
    let tp = |tool: &str, input: serde_json::Value, cwd: &str| tool_paths(tool, &input, cwd);
    assert_eq!(tp("Read", json!({ "file_path": "/r/a.js" }), "/cwd"), ["/r/a.js", "/cwd"]);
    assert_eq!(tp("NotebookEdit", json!({ "notebook_path": "/r/n.ipynb" }), "/cwd"), ["/r/n.ipynb", "/cwd"]);
    assert_eq!(tp("Grep", json!({ "pattern": "x", "path": "/r/src" }), "/cwd"), ["/r/src", "/cwd"]);
    assert_eq!(tp("Glob", json!({ "pattern": "*.js", "path": "rel" }), "/cwd"), ["/cwd"]);
    assert_eq!(tp("Bash", json!({ "command": "cd /r/sub && npm test" }), "/cwd"), ["/r/sub", "/cwd"]);
    assert_eq!(tp("Bash", json!({ "command": "npm test && cd /r/sub" }), "/cwd"), ["/cwd"]);
    assert_eq!(tp("Write", json!({ "file_path": "/cwd" }), "/cwd"), ["/cwd"]);
    assert!(tp("Agent", json!({ "prompt": "/etc/passwd" }), "").is_empty());
    assert_eq!(leading_cd(r#"cd "/a b/c"; ls"#), "/a b/c");
    assert_eq!(leading_cd("  cd '/x'"), "/x");
    assert_eq!(leading_cd("cd rel && ls"), "");
    assert!(tp("Edit", json!({ "file_path": "/a" }), "/b").len() <= PATHS_MAX);
    // extras: non-string / over-long / non-object inputs, String(command) coercion
    assert_eq!(tp("Read", json!({ "file_path": 5 }), "/cwd"), ["/cwd"]);
    assert_eq!(tp("Read", json!({ "file_path": format!("/{}", "a".repeat(4096)) }), "rel"), Vec::<String>::new());
    assert_eq!(tp("Read", json!(["/x"]), "/cwd"), ["/cwd"]);
    assert_eq!(tp("Bash", json!({ "command": ["cd /arr"] }), "/cwd"), ["/arr", "/cwd"]);
    assert_eq!(leading_cd("cd /x || exit"), "/x");
    assert_eq!(leading_cd("cd /x"), "/x");
    assert_eq!(leading_cd("cd /x | y"), "");
}

/// Node parity: leadingCd / toolPaths over a batch of inputs, and repoOf over the fixture.
/// Skips when `node` is missing.
#[test]
fn matches_node_lib_repos() {
    let t = fixture();
    let root = &t.0;
    let cases = json!([
        ["Read", { "file_path": "/r/a.js" }, "/cwd"],
        ["Edit", { "file_path": "/cwd/x" }, "/cwd"],
        ["MultiEdit", { "file_path": "rel" }, "/cwd"],
        ["Bash", { "command": "  cd \"/a b\" ; ls" }, "/cwd"],
        ["Bash", { "command": "cd '/q' && cd /z" }, "/cwd"],
        ["Bash", { "command": "cd\t/tab||x" }, "/c"],
        ["Bash", { "command": "cd /x\ny" }, "/c"],
        ["Bash", { "command": 0 }, "/c"],
        ["Bash", { "command": ["cd /arr"] }, "/c"],
        ["Glob", { "path": "/g" }, "rel"],
        ["Grep", null, "/c"],
        ["NotebookEdit", { "notebook_path": "/n" }, "/n"],
        ["Other", { "file_path": "/o" }, "/c"]
    ]);
    let paths: Vec<String> = [
        "main/src/deep/a.js",
        "main",
        "main/x/lib/b.js",
        "wt1/c.js",
        "det",
        "main/src/new-file.js",
        "main/./src/../x//lib/",
        "nowhere/z.js",
    ]
    .iter()
    .map(|p| format!("{}/{p}", root.display()))
    .collect();
    let script = r#"
import { pathToFileURL } from 'node:url';
const { toolPaths, leadingCd, createRepoResolver } = await import(pathToFileURL(process.env.ROOT + '/lib/repos.mjs'));
const cases = JSON.parse(process.env.CASES), paths = JSON.parse(process.env.PATHS);
const R = createRepoResolver({ now: () => 1000 });
process.stdout.write(JSON.stringify({
  tp: cases.map(([t, i, c]) => toolPaths(t, i, c)),
  cd: cases.map(([, i]) => leadingCd(i && i.command)),
  repo: paths.map((p) => R.repoOf(p)),
}));
"#;
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let Ok(out) = std::process::Command::new("node")
        .args(["--input-type=module", "-e", script])
        .env("ROOT", repo_root)
        .env("CASES", cases.to_string())
        .env("PATHS", serde_json::to_string(&paths).unwrap())
        .output()
    else {
        eprintln!("node not found, skipping");
        return;
    };
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let node: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let mut r = RepoResolver::new(VirtualClock::at(1000.0));
    let mut tp = Vec::new();
    let mut cd = Vec::new();
    for c in cases.as_array().unwrap() {
        tp.push(tool_paths(c[0].as_str().unwrap(), &c[1], c[2].as_str().unwrap()));
        let cmd = match c[1].get("command") {
            Some(v) if agent_lab::js::truthy(Some(v)) => agent_lab::js::js_string(v),
            _ => String::new(),
        };
        cd.push(leading_cd(&cmd));
    }
    let repo: Vec<Option<RepoInfo>> = paths.iter().map(|p| r.repo_of(p)).collect();
    assert_eq!(json!({ "tp": tp, "cd": cd, "repo": repo }), node);
}
