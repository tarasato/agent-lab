//! Port of test/meta.test.mjs.

#[path = "fixtures/files/common.rs"]
mod common;

use agent_lab::meta::find_agent_meta;
use common::*;
use serde_json::json;

#[test]
fn find_agent_meta_workflow_then_plain_preferred() {
    let tmp = TempDir::new("agentlab-meta-");
    let dir = tmp.path();
    let wf = dir.join("sess1/subagents/workflows/wf_x");
    write(
        &wf.join("agent-a1.meta.json"),
        &l(
            json!({ "agentType": "workflow-subagent", "description": "impl:A2", "workflowPhase": "Implement", "inWorkflowRun": true }),
        ),
    );
    let m = find_agent_meta(dir, "sess1", "a1").unwrap();
    assert_eq!(
        (m.description.as_str(), m.agent_type.as_str(), m.phase.as_str(), m.batch.as_str(), m.finished),
        ("impl:A2", "workflow-subagent", "Implement", "wf_x", false)
    );
    // the plain sub-agent path wins when both exist
    write(
        &dir.join("sess1/subagents/agent-a1.meta.json"),
        &l(json!({ "description": "plain one", "agentType": "Explore", "finished": true })),
    );
    let p = find_agent_meta(dir, "sess1", "a1").unwrap();
    assert_eq!((p.description.as_str(), p.phase.as_str(), p.batch.as_str(), p.finished), ("plain one", "", "", true));
    assert_eq!(find_agent_meta(dir, "sess1", "nope"), None);
    assert_eq!(find_agent_meta(dir, "sess1", "../../etc"), None, "ids are not paths");
    // long / secret-looking phase names are shortened and redacted
    write(
        &wf.join("agent-a2.meta.json"),
        &l(json!({ "description": "x", "workflowPhase": "token=abcdefghijklmnop very long phase name here" })),
    );
    let q = find_agent_meta(dir, "sess1", "a2").unwrap();
    assert!(agent_lab::js::utf16_len(&q.phase) <= 24 && !q.phase.contains("abcdefghijklmnop"), "{}", q.phase);
}

#[test]
fn read_agent_meta_shapes() {
    use agent_lab::meta::read_agent_meta;
    let tmp = TempDir::new("agentlab-meta2-");
    let f = tmp.path().join("m.json");
    write(&f, "null");
    assert_eq!(read_agent_meta(&f, ""), None, "null meta throws in JS");
    write(&f, "5");
    let m = read_agent_meta(&f, "wf_a").unwrap();
    assert_eq!((m.description.as_str(), m.batch.as_str(), m.finished), ("", "wf_a", false));
    write(&f, &l(json!({ "description": 7, "toolUseId": 3, "finished": "yes" })));
    let m = read_agent_meta(&f, "").unwrap();
    assert_eq!((m.description.as_str(), m.tool_use_id, m.finished), ("7", None, false));
    write(&f, "{bad");
    assert_eq!(read_agent_meta(&f, ""), None);
    assert_eq!(read_agent_meta(&tmp.path().join("missing"), ""), None);
}
