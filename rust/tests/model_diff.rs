//! Differential check of the model port against Node (owner: model). Opt-in: set
//! MODEL_DIFF_CASES to a JSON file of `{fn, input: [args], output}` cases written from lib/*.mjs
//! (`"__undefined__"` = JS undefined). Without the variable the test does nothing.

use agent_lab::js::stringify;
use agent_lab::mapping as m;
use agent_lab::meta::AgentMeta;
use agent_lab::redact as r;
use agent_lab::state as st;
use serde_json::{json, Value};

fn s(v: &Value) -> String {
    // the JS callers coerce with String(x || '') / String(x ?? '')
    if agent_lab::js::truthy(Some(v)) {
        agent_lab::js::js_string(v)
    } else {
        String::new()
    }
}

fn metas(i: i64) -> Option<AgentMeta> {
    match i {
        1 => Some(AgentMeta { description: "Desc".into(), ..Default::default() }),
        2 => Some(AgentMeta {
            agent_type: "T".into(),
            tool_use_id: Some("tu9".into()),
            phase: "P".into(),
            batch: "B".into(),
            ..Default::default()
        }),
        3 => Some(AgentMeta { agent_type: "Z".into(), batch: "B".into(), ..Default::default() }),
        _ => None,
    }
}

fn opt(v: Option<Value>) -> Value {
    v.unwrap_or_else(|| json!("__undefined__"))
}

fn dispatch(f: &str, a: &[Value]) -> Option<Value> {
    Some(match f {
        "redact" => json!(r::redact_value(Some(&a[0]))),
        "short" => json!(r::short_value(Some(&a[0]), a[1].as_u64()? as usize)),
        "looksSecret" => json!(r::looks_secret(&match &a[0] {
            Value::Null => String::new(),
            v => agent_lab::js::js_string(v),
        })),
        "segments" => json!(m::segments(&s(&a[0]))),
        "bashStation" => json!(m::bash_station(&s(&a[0]))),
        "commandHead" => json!(m::command_head(&s(&a[0]))),
        "promptSource" => json!(m::prompt_source(&s(&a[0]))),
        "summarize" => json!(m::summarize(&s(&a[0]), &a[1])),
        "stationFor" => json!(m::station_for(&s(&a[0]), &a[1])),
        "talkInfo" => m::talk_info(&s(&a[0]), &a[1], a[2].as_str()?).unwrap_or(Value::Null),
        "lineDelta" => m::line_delta(&s(&a[0]), &a[1]).unwrap_or(Value::Null),
        "statuslineFields" => m::statusline_fields(&a[0]),
        "sanitizeEvent" => serde_json::to_value(m::sanitize(&a[0], 42.0)).ok()?,
        "normalizeHook" => {
            let mi = a[1].as_i64()?;
            let rm = move |_: &str, _: &Value| metas(mi);
            let evs = if mi < 0 {
                m::normalize_hook_at(&a[0], None, 5.0)
            } else {
                m::normalize_hook_at(&a[0], Some(&rm), 5.0)
            };
            json!(evs)
        }
        "applyEvent" => {
            let mut state = st::State::new();
            for e in a[0].as_array()? {
                let ev = serde_json::from_value(e.clone()).ok()?;
                st::apply(&mut state, &ev, 0.0);
            }
            json!({
                "snap": st::snapshot(&state),
                "last": serde_json::to_value(&state.last_feed).ok()?,
                "latest": st::latest_session(&state),
            })
        }
        _ => return None,
    })
}

#[test]
fn model_matches_node() {
    let Ok(path) = std::env::var("MODEL_DIFF_CASES") else { return };
    let cases: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut bad = Vec::new();
    for c in &cases {
        let f = c["fn"].as_str().unwrap();
        let got = dispatch(f, c["input"].as_array().unwrap());
        let got = opt(got);
        let want = &c["output"];
        if stringify(&got) != stringify(want) {
            bad.push(format!("{f} {}\n  want {}\n  got  {}", stringify(&c["input"]), stringify(want), stringify(&got)));
        }
    }
    eprintln!("model diff: {} cases", cases.len());
    for b in bad.iter().take(15) {
        eprintln!("{b}");
    }
    assert!(bad.is_empty(), "{} / {} mismatches", bad.len(), cases.len());
}
