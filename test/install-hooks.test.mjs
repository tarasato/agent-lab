import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHooks, mergeHooks, removeHooks, run, MARKER } from '../scripts/install-hooks.mjs';

const ours = buildHooks('/opt/agent-lab/hooks/agent-lab-hook.mjs');
const existing = {
  permissions: { allow: ['Bash(ls:*)'] },
  hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-guard.sh' }] }], Stop: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }] },
  model: 'x',
};

test('hook block covers every event and is fast', () => {
  for (const ev of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd']) {
    assert.ok(ours[ev], ev);
    const h = ours[ev][0].hooks[0];
    assert.equal(h.type, 'command');
    assert.ok(h.command.includes(MARKER));
    assert.ok(h.timeout <= 3);
  }
});

test('merge keeps existing hooks / permissions and is idempotent', () => {
  const m = mergeHooks(existing, ours);
  assert.deepEqual(m.permissions, existing.permissions);
  assert.equal(m.model, 'x');
  assert.equal(m.hooks.PreToolUse.length, 2);
  assert.equal(m.hooks.PreToolUse[0].hooks[0].command, 'my-guard.sh');
  assert.deepEqual(mergeHooks(m, ours), m);
  assert.equal(existing.hooks.PreToolUse.length, 1, 'input not mutated');
});

test('remove deletes only Agent Lab hooks', () => {
  assert.deepEqual(removeHooks(mergeHooks(existing, ours)), existing);
  assert.deepEqual(removeHooks(mergeHooks({}, ours)), {});
});

test('apply / uninstall on a temp settings file with backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-set-'));
  const f = path.join(dir, 'settings.json');
  fs.writeFileSync(f, JSON.stringify(existing));
  const quiet = () => {};
  assert.equal(run(['--dry-run', '--settings', f], quiet).mode, 'dry-run');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), existing, 'dry run changes nothing');
  const a = run(['--apply', '--settings', f], quiet);
  assert.ok(a.changed && fs.existsSync(a.backup));
  assert.deepEqual(JSON.parse(fs.readFileSync(a.backup, 'utf8')), existing);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).hooks.SubagentStart.length, 1);
  assert.equal(run(['--apply', '--settings', f], quiet).changed, false);
  run(['uninstall', '--settings', f], quiet);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), existing);
  fs.writeFileSync(f, '{ broken');
  assert.throws(() => run(['--apply', '--settings', f], quiet));
  assert.equal(fs.readFileSync(f, 'utf8'), '{ broken');
  fs.rmSync(dir, { recursive: true, force: true });
});
