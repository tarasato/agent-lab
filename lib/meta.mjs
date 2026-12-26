// Sub-agent meta lookup (Node only): used by the hook, the transcript tailer and the server.
// Plain sub-agents:    <project>/<sid>/subagents/agent-<id>.meta.json
// Workflow sub-agents: <project>/<sid>/subagents/workflows/wf_<runId>/agent-<id>.meta.json
// Files are only ever read. Only short, redacted fields leave this module.
import fs from 'node:fs';
import path from 'node:path';
import { short, NAME_MAX } from './redact.mjs';

const WF_DIRS_MAX = 50;
const SAFE_ID = /^[\w-]{1,128}$/;

/** Read one meta file. `batch` = the workflow run folder name (or ''). */
export function readAgentMeta(file, batch = '') {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      description: short(m.description || '', NAME_MAX),
      agentType: short(m.agentType || '', 30),
      toolUseId: typeof m.toolUseId === 'string' ? m.toolUseId : undefined,
      finished: m.finished === true,
      phase: short(typeof m.workflowPhase === 'string' ? m.workflowPhase : '', 24),
      batch: short(batch || '', 24),
    };
  } catch { return null; }
}

function safeReaddir(d) { try { return fs.readdirSync(d); } catch { return []; } }

/** Newest workflow run folders (wf_*) of a session, newest first, at most WF_DIRS_MAX. */
export function workflowDirs(subagentsDir) {
  const root = path.join(subagentsDir, 'workflows');
  const out = [];
  for (const d of safeReaddir(root)) {
    if (!d.startsWith('wf_')) continue;
    const full = path.join(root, d);
    let st; try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) out.push({ name: d, dir: full, m: st.mtimeMs });
  }
  return out.sort((a, b) => b.m - a.m).slice(0, WF_DIRS_MAX);
}

/** Find the meta of agent `aid` in session `sid`: the plain path first, then workflow runs. */
export function findAgentMeta(projectDir, sid, aid) {
  if (!projectDir || !SAFE_ID.test(String(sid || '')) || !SAFE_ID.test(String(aid || ''))) return null;
  const sub = path.join(String(projectDir), String(sid), 'subagents');
  const name = `agent-${aid}.meta.json`;
  const plain = path.join(sub, name);
  if (fs.existsSync(plain)) return readAgentMeta(plain);
  for (const w of workflowDirs(sub)) {
    const f = path.join(w.dir, name);
    if (fs.existsSync(f)) return readAgentMeta(f, w.name);
  }
  return null;
}
