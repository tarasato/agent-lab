//! L1 parity corpus (owner: core). `cargo test --features parity` loads parity/corpus/*.json
//! (written by `node parity/gen-corpus.mjs` from the real lib/*.mjs) and replays every case
//! against the Rust port, comparing `js::stringify(output)` with the JSON text Node produced.
//! Each file is a list of `{fn, input, output}`; [`dispatch`] has an arm for every fn name.
//!
//! Report: one line per fn (pass / fail / skip). A stub that panics or returns a default is a
//! failure, listed with its fn name. Unknown fn names are "skip" (the corpus is newer than this
//! file). Env: `PARITY_FN=a,b` runs only those fns; `PARITY_REPORT_ONLY=1` prints the report
//! without failing the test; `PARITY_SHOW=n` prints up to n mismatches per fn (default 2).
#![cfg(feature = "parity")]

use agent_lab::clock::{SharedClock, VirtualClock};
use agent_lab::event::LabEvent;
use agent_lab::js::{self, stringify, truthy};
use agent_lab::meta::AgentMeta;
use agent_lab::sources::LabAgent;
use agent_lab::sysparse::{self as sp, CpuTimes, ProcInfo, ProcRow, Shell, StickyLink};
use agent_lab::{bgtasks, demo, dev, mapping, redact, state, tokrate, transcript};
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

fn repo_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
}

// ---------------------------------------------------------------------------------------------
// JS argument coercions used by the lib functions

/// `String(v || '')` (falsy → empty).
fn str_or_empty(v: &Value) -> String {
    if truthy(Some(v)) {
        js::js_string(v)
    } else {
        String::new()
    }
}

/// `String(v ?? '')` (null / undefined → empty, other falsy values kept).
fn str_nullish(v: &Value) -> String {
    if v.is_null() {
        String::new()
    } else {
        js::js_string(v)
    }
}

fn arg(input: &Value, i: usize) -> &Value {
    input.get(i).unwrap_or(&Value::Null)
}

fn f64_of(v: &Value) -> f64 {
    v.as_f64().unwrap_or(f64::NAN)
}

fn s_of(v: &Value) -> String {
    v.as_str().map(str::to_string).unwrap_or_default()
}

fn to_value<T: serde::Serialize>(t: &T) -> Value {
    serde_json::to_value(t).expect("serialisable")
}

fn clock_at(now: f64) -> SharedClock {
    VirtualClock::at(now)
}

fn agent_meta(v: &Value) -> Option<AgentMeta> {
    if !v.is_object() {
        return None;
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    Some(AgentMeta {
        description: s("description"),
        agent_type: s("agentType"),
        tool_use_id: v.get("toolUseId").and_then(Value::as_str).map(str::to_string),
        finished: v.get("finished").and_then(Value::as_bool).unwrap_or(false),
        phase: s("phase"),
        batch: s("batch"),
    })
}

fn cpu_list(v: &Value) -> Vec<CpuTimes> {
    v.as_array()
        .map(|a| {
            a.iter()
                .map(|c| CpuTimes { id: s_of(&c["id"]), total: f64_of(&c["total"]), idle: f64_of(&c["idle"]) })
                .collect()
        })
        .unwrap_or_default()
}

fn lab_agent(a: &Value) -> LabAgent {
    LabAgent {
        sid: s_of(&a["sid"]),
        aid: s_of(&a["aid"]),
        tool: s_of(&a["tool"]),
        station: s_of(&a["station"]),
        status: s_of(&a["status"]),
        since: f64_of(&a["since"]),
        summary: s_of(&a["summary"]),
    }
}

fn link_entries(m: &IndexMap<i64, sp::Link>) -> Value {
    Value::Array(m.iter().map(|(k, l)| json!([k, {"sid": l.sid, "aid": l.aid}])).collect())
}

fn sticky_entries(m: &IndexMap<i64, StickyLink>) -> Value {
    Value::Array(m.iter().map(|(k, l)| json!([k, {"sid": l.sid, "aid": l.aid, "at": l.at}])).collect())
}

/// A corpus event as the reducer gets it (sanitized events always carry sid / aid / ts).
fn lab_event(e: &Value, now: f64) -> Result<LabEvent, String> {
    let mut e = e.clone();
    if let Some(o) = e.as_object_mut() {
        if !o.get("sid").is_some_and(|v| truthy(Some(v))) {
            o.insert("sid".into(), json!("session"));
        }
        if !o.get("aid").is_some_and(|v| truthy(Some(v))) {
            o.insert("aid".into(), json!("main"));
        }
        if !o.contains_key("ts") {
            o.insert("ts".into(), json!(now));
        }
        if !o.contains_key("type") {
            o.insert("type".into(), json!(""));
        }
    }
    serde_json::from_value(e.clone()).map_err(|err| format!("event does not fit LabEvent ({err}): {e}"))
}

/// TZ the corpus was generated in (CORPUS_TZ in parity/gen-corpus.mjs): local-time cases need it.
const CORPUS_TZ: &str = "America/New_York";

// ---------------------------------------------------------------------------------------------

/// Run one corpus case. `None` = fn name unknown here (skip); `Some(Err)` = the case could not
/// even be set up (counted as a failure).
fn dispatch(f: &str, input: &Value) -> Option<Result<Value, String>> {
    let a0 = arg(input, 0);
    let a1 = arg(input, 1);
    let out = match f {
        // redact.mjs
        "redact" => json!(redact::redact_value(Some(a0))),
        "short" => json!(redact::short_value(Some(a0), a1.as_f64().unwrap_or(40.0) as usize)),
        "looksSecret" => json!(redact::looks_secret(&str_nullish(a0))),
        // mapping.mjs
        "segments" => json!(mapping::segments(&str_or_empty(a0))),
        "bashStation" => json!(mapping::bash_station(&str_or_empty(a0))),
        "commandHead" => json!(mapping::command_head(&str_or_empty(a0))),
        "pushRefused" => json!(mapping::push_refused(&s_of(a0))),
        "stationFor" => json!(mapping::station_for(&str_or_empty(a0), a1)),
        "summarize" => json!(mapping::summarize(&str_or_empty(a0), a1)),
        "lineDelta" => mapping::line_delta(&str_or_empty(a0), a1).unwrap_or(Value::Null),
        "talkInfo" => mapping::talk_info(&str_or_empty(a0), a1, arg(input, 2).as_str().unwrap_or("main")).unwrap_or(Value::Null),
        "promptSource" => json!(mapping::prompt_source(&str_or_empty(a0))),
        "statuslineFields" => mapping::statusline_fields(a0),
        "sanitizeEvent" => {
            let now = f64_of(&input["now"]);
            mapping::sanitize(&input["ev"], now).map(|e| to_value(&e)).unwrap_or(Value::Null)
        }
        "normalizeHook" => {
            let now = f64_of(&input["now"]);
            let metas = input["meta"].clone();
            let reader = move |id: &str, _p: &Value| metas.get(id).and_then(agent_meta);
            let rm: Option<mapping::ReadMeta<'_>> = if input["meta"].is_null() { None } else { Some(&reader) };
            json!(mapping::normalize_hook_at(&input["p"], rm, now))
        }
        // state.mjs
        "applyEvent" => {
            let now = f64_of(&input["now"]);
            let every = input["every"].as_u64().unwrap_or(1).max(1) as usize;
            let events = input["events"].as_array().cloned().unwrap_or_default();
            let mut st = state::State::new();
            let mut snaps = Vec::new();
            for (i, e) in events.iter().enumerate() {
                let ev = match lab_event(e, now) {
                    Ok(ev) => ev,
                    Err(m) => return Some(Err(m)),
                };
                state::apply(&mut st, &ev, now);
                if (i + 1) % every == 0 || i + 1 == events.len() {
                    snaps.push(state::snapshot(&st));
                }
            }
            Value::Array(snaps)
        }
        // sysparse.mjs
        "parseProcStat" => {
            let p = sp::parse_proc_stat(&str_nullish(a0));
            let cpus: Vec<Value> = p.cpus.iter().map(|c| json!({"id": c.id, "total": c.total, "idle": c.idle})).collect();
            json!({"cpus": cpus, "btime": p.btime})
        }
        "cpuPercents" => to_value(&sp::cpu_percents(&cpu_list(a0), &cpu_list(a1))),
        "parseMeminfo" => to_value(&sp::parse_meminfo(&str_nullish(a0))),
        "parseLoadavg" => sp::parse_loadavg(&str_nullish(a0)).map(|l| json!(l)).unwrap_or(Value::Null),
        "parseNetDev" => {
            let (rx, tx) = sp::parse_net_dev(&str_nullish(a0));
            json!({"rx": rx, "tx": tx})
        }
        "parseDiskstats" => {
            let (read, write) = sp::parse_diskstats(&str_nullish(a0));
            json!({"read": read, "write": write})
        }
        "rate" => json!(sp::rate(f64_of(a0), f64_of(a1), f64_of(arg(input, 2)))),
        "parsePidStat" => sp::parse_pid_stat(&str_nullish(a0))
            .map(|p| json!({"pid": p.pid, "comm": p.comm, "state": p.state, "ppid": p.ppid, "ticks": p.ticks, "start": p.start, "rss": p.rss}))
            .unwrap_or(Value::Null),
        "procName" => json!(sp::proc_name(&str_or_empty(a0))),
        "looksLikeTest" => json!(sp::looks_like_test(&str_or_empty(a0))),
        "isClaudeProc" => json!(sp::is_claude_proc(&str_or_empty(a0), &str_or_empty(a1))),
        "classifyProcs" => {
            let procs: Vec<ProcInfo> = a0
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|p| ProcInfo {
                            pid: p["pid"].as_i64().unwrap_or(0),
                            ppid: p["ppid"].as_i64().unwrap_or(0),
                            comm: s_of(&p["comm"]),
                            claude: p["claude"].as_bool().unwrap_or(false),
                            ticks: p["ticks"].as_f64().unwrap_or(0.0),
                            start: p["start"].as_f64().unwrap_or(0.0),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let tags = sp::classify_procs(&procs);
            Value::Array(
                tags.iter()
                    .map(|(pid, t)| json!([pid, {"role": t.role, "root": t.root, "shell": t.shell, "test": t.test}]))
                    .collect(),
            )
        }
        "cmdMatches" => json!(sp::cmd_matches(&str_or_empty(a0), &str_or_empty(a1))),
        "linkShells" => {
            let shells: Vec<Shell> = input["shells"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|s| Shell {
                            shell: s["shell"].as_i64().unwrap_or(0),
                            root: s["root"].as_i64().unwrap_or(0),
                            start_ms: f64_of(&s["startMs"]),
                            cmd: s_of(&s["cmd"]),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let agents: Vec<LabAgent> = input["agents"].as_array().map(|a| a.iter().map(lab_agent).collect()).unwrap_or_default();
            let mut sid_root: IndexMap<String, i64> = IndexMap::new();
            for e in input["sidRoot"].as_array().into_iter().flatten() {
                sid_root.insert(s_of(&e[0]), e[1].as_i64().unwrap_or(0));
            }
            let mut sticky: IndexMap<i64, StickyLink> = IndexMap::new();
            for e in input["sticky"].as_array().into_iter().flatten() {
                let l = &e[1];
                sticky.insert(
                    e[0].as_i64().unwrap_or(0),
                    StickyLink { sid: s_of(&l["sid"]), aid: s_of(&l["aid"]), at: f64_of(&l["at"]) },
                );
            }
            let links = sp::link_shells(
                &shells,
                &agents,
                &sid_root,
                &mut sticky,
                input["before"].as_f64().unwrap_or(2000.0),
                input["after"].as_f64().unwrap_or(5000.0),
            );
            json!({"links": link_entries(&links), "sticky": sticky_entries(&sticky)})
        }
        "pickProcs" => {
            let rows: Vec<ProcRow> = a0
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|r| ProcRow {
                            pid: r["pid"].as_i64().unwrap_or(0),
                            name: s_of(&r["name"]),
                            cpu: f64_of(&r["cpu"]),
                            role: s_of(&r["role"]),
                            test: r["test"].as_bool().unwrap_or(false),
                            link: r["link"]
                                .as_object()
                                .map(|l| sp::Link { sid: s_of(&l["sid"]), aid: s_of(&l["aid"]) }),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let top = a1["top"].as_u64().unwrap_or(14) as usize;
            let max = a1["max"].as_u64().unwrap_or(24) as usize;
            let min = a1["minAgentCpu"].as_f64().unwrap_or(0.5);
            to_value(&sp::pick_procs(&rows, top, max, min))
        }
        "parseGpu" | "parseUevent" | "parseDpm" | "pciName" | "parseFdinfo" | "gpuProcRows" | "nvidiaGpus" | "parseDiskList"
        | "diskKind" | "diskOfDev" | "diskMount" | "diskRates" | "parseMemParts" | "parseSwaps" | "parseMmStat"
        | "parseCompAlgo" | "parseCpuModel" | "milliC" | "cpuMhz" | "parseNetList" | "netRates" | "parseWireless"
        | "memTopRows" | "parseDimms" => {
            sp::parity_call(f, input).unwrap_or(Value::Null)
        }
        // transcript.mjs
        "parseJsonl" => {
            let now = f64_of(&input["now"]);
            json!(transcript::parse_jsonl(
                &s_of(&input["text"]),
                &s_of(&input["sid"]),
                &s_of(&input["aid"]),
                clock_at(now)
            ))
        }
        "tokenRate" => {
            let recs = a0.as_array().map(Vec::as_slice).unwrap_or_default();
            tokrate::rate_of(recs, a1["main"] == true, a1["cut"] == true).map_or(Value::Null, |r| r.value())
        }
        "progressOf" => bgtasks::progress_of(&s_of(a0)).map_or(Value::Null, |p| to_value(&p)),
        "lastLine" => Value::from(bgtasks::last_line(&s_of(a0))),
        "outputEnd" => Value::from(bgtasks::output_end(&s_of(a0))),
        "scriptsIn" => Value::from(bgtasks::scripts_in(&s_of(a0), &s_of(a1), &s_of(&input[2]))),
        "jobEvents" => {
            let ses: state::Session = serde_json::from_value(input["ses"].clone()).expect("session");
            let jobs: Vec<bgtasks::Found> = serde_json::from_value(input["jobs"].clone()).expect("jobs");
            Value::Array(bgtasks::job_events(&ses, &jobs, f64_of(&input["now"])))
        }
        // server.mjs / demo.mjs
        "assetVersions" => {
            let rel = s_of(&input["root"]);
            let root = if rel.is_empty() { repo_root().to_path_buf() } else { repo_root().join(rel) };
            to_value(&dev::asset_versions(&root))
        }
        "demoSchedule" => {
            let sc = s_of(&input["scenario"]);
            let round = input["round"].as_u64().unwrap_or(1) as u32;
            let rows = demo::schedule(&sc, round, f64_of(&input["t0"]));
            Value::Array(rows.into_iter().map(|(off, evs)| json!([off, evs])).collect())
        }
        "demoRoundMs" => json!(demo::round_ms(&s_of(a0))),
        // js.rs
        "dateParse" => {
            if input["tz"].as_str().is_some_and(|tz| tz != CORPUS_TZ) {
                return Some(Err(format!("corpus generated in TZ {} (expected {CORPUS_TZ})", input["tz"])));
            }
            let t = js::date_parse(&s_of(&input["s"]));
            if t.is_finite() {
                json!(t)
            } else {
                Value::Null
            }
        }
        "jsNumber" => {
            let t = s_of(a0);
            let x: f64 = t.parse().unwrap_or(f64::NAN);
            json!(js::js_number(x))
        }
        _ => return None,
    };
    Some(Ok(out))
}

#[derive(Default)]
struct Tally {
    pass: usize,
    fail: usize,
    shown: Vec<String>,
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

/// First differing char offset of two strings (for the report).
fn diff_at(a: &str, b: &str) -> usize {
    a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count()
}

#[test]
fn corpus() {
    let dir = repo_root().join("parity/corpus");
    let Ok(rd) = std::fs::read_dir(&dir) else {
        eprintln!("no corpus at {} (run `node parity/gen-corpus.mjs`)", dir.display());
        return;
    };
    // single test in this binary: nothing else reads the environment concurrently
    std::env::set_var("TZ", CORPUS_TZ);
    let only: Option<Vec<String>> =
        std::env::var("PARITY_FN").ok().map(|s| s.split(',').map(|x| x.trim().to_string()).collect());
    let show: usize = std::env::var("PARITY_SHOW").ok().and_then(|s| s.parse().ok()).unwrap_or(2);
    let mut files: Vec<_> =
        rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    files.sort();

    let mut tally: BTreeMap<String, Tally> = BTreeMap::new();
    let mut skipped: BTreeMap<String, usize> = BTreeMap::new();
    let mut all: Vec<Value> = Vec::new();
    for path in files {
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        let cases: Vec<Value> = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        all.extend(cases);
    }
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {})); // stubs panic a lot: keep the report readable
    {
        for c in all {
            let f = c["fn"].as_str().unwrap_or("").to_string();
            if only.as_ref().is_some_and(|o| !o.contains(&f)) {
                continue;
            }
            let res = catch_unwind(AssertUnwindSafe(|| dispatch(&f, &c["input"])));
            let got = match res {
                Ok(None) => {
                    *skipped.entry(f).or_default() += 1;
                    continue;
                }
                Ok(Some(Ok(v))) => Ok(stringify(&v)),
                Ok(Some(Err(m))) => Err(format!("setup: {m}")),
                Err(p) => {
                    let msg = p
                        .downcast_ref::<String>()
                        .cloned()
                        .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                        .unwrap_or_else(|| "panic".into());
                    Err(format!("panic: {msg}"))
                }
            };
            let want = stringify(&c["output"]);
            let t = tally.entry(f.clone()).or_default();
            match got {
                Ok(g) if g == want => t.pass += 1,
                other => {
                    t.fail += 1;
                    if t.shown.len() < show {
                        let input = clip(&stringify(&c["input"]), 300);
                        let detail = match other {
                            Ok(g) => {
                                let at = diff_at(&g, &want);
                                let from = at.saturating_sub(40);
                                let piece = |s: &str| clip(&s.chars().skip(from).collect::<String>(), 160);
                                format!("differs at char {at}\n      want …{}\n      got  …{}", piece(&want), piece(&g))
                            }
                            Err(e) => clip(&e, 300),
                        };
                        t.shown.push(format!("    input {input}\n      {detail}"));
                    }
                }
            }
        }
    }
    std::panic::set_hook(prev_hook);

    let mut report = String::from("\nL1 parity corpus (fn: pass / fail)\n");
    let (mut tp, mut tf) = (0, 0);
    let mut failing = Vec::new();
    for (f, t) in &tally {
        tp += t.pass;
        tf += t.fail;
        let mark = if t.fail == 0 { "ok  " } else { "FAIL" };
        report.push_str(&format!("  {mark} {f:<18} {:>6} pass {:>6} fail\n", t.pass, t.fail));
        if t.fail > 0 {
            failing.push(f.clone());
            for s in &t.shown {
                report.push_str(s);
                report.push('\n');
            }
        }
    }
    for (f, n) in &skipped {
        report.push_str(&format!("  skip {f:<18} {n:>6} cases (no dispatch arm)\n"));
    }
    report.push_str(&format!("total: {tp} pass, {tf} fail, {} skipped\n", skipped.values().sum::<usize>()));
    if !failing.is_empty() {
        report.push_str(&format!("failing fns: {}\n", failing.join(", ")));
    }
    eprintln!("{report}");
    if std::env::var("PARITY_REPORT_ONLY").is_ok_and(|v| v == "1") {
        return;
    }
    assert!(
        failing.is_empty() && skipped.is_empty(),
        "parity corpus: {tf} mismatches in {} fn(s): {}",
        failing.len(),
        failing.join(", ")
    );
}
