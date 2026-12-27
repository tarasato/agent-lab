import test from 'node:test';
import assert from 'node:assert/strict';
import { stationFor, bashStation, summarize, commandHead, normalizeHook, pushRefused, sanitizeEvent } from '../lib/mapping.mjs';

test('tools map to lab stations', () => {
  const cases = {
    Read: 'microscope', Grep: 'microscope', Glob: 'microscope',
    Edit: 'computer', Write: 'computer', MultiEdit: 'computer', NotebookEdit: 'computer',
    WebSearch: 'antenna', WebFetch: 'antenna',
    Agent: 'summon', Task: 'summon',
    mcp__github__search_code: 'tube', mcp__figma__get_screenshot: 'tube',
    TodoWrite: 'console', SomethingNew: 'console',
  };
  for (const [tool, st] of Object.entries(cases)) assert.equal(stationFor(tool, {}), st, tool);
});

test('Bash commands: flask / centrifuge / rocket', () => {
  const cases = [
    ['ls -la', 'flask'], ['cat DEPLOY-NOTES.md', 'flask'], ['echo deploy notes', 'flask'],
    ['npm test', 'centrifuge'], ['npm run build', 'centrifuge'], ['node --test test/', 'centrifuge'],
    ['npx vitest run', 'centrifuge'], ['pytest -q', 'centrifuge'], ['cargo test', 'centrifuge'], ['cd app && ./gradlew assembleRelease', 'centrifuge'],
    ['git push origin main', 'rocket'], ['cd repo && git push', 'rocket'], ['git -C repo push', 'rocket'],
    ['npx supabase functions deploy fn --use-docker', 'rocket'], ['firebase deploy', 'rocket'], ['npm publish', 'rocket'], ['bash scripts/deploy.sh', 'rocket'],
  ];
  for (const [cmd, st] of cases) assert.equal(bashStation(cmd), st, cmd);
  assert.equal(stationFor('Bash', { command: 'npm test' }), 'centrifuge');
  assert.equal(stationFor('PowerShell', { command: 'git push' }), 'rocket');
});

test('summaries never contain arguments that could hold data', () => {
  assert.equal(summarize('Read', { file_path: 'C:\\work\\proj\\src\\index.ts' }), 'index.ts');
  assert.equal(summarize('Write', { file_path: '/home/u/app/.env', content: 'API_KEY=zzz' }), '.env');
  assert.equal(summarize('Bash', { command: 'curl -H "Authorization: Bearer abc" https://x' }), 'curl');
  assert.equal(summarize('Bash', { command: 'cd /x && git push origin main' }), 'git push');
  assert.equal(summarize('Bash', { command: 'TOKEN=abc npm run build' }), 'npm run build');
  assert.equal(summarize('Bash', { command: 'npx supabase functions deploy x' }), 'supabase functions deploy');
  assert.equal(summarize('WebFetch', { url: 'https://user:pw@docs.example.com/path?q=1' }), 'docs.example.com');
  assert.equal(summarize('mcp__github__search_code', { q: 'x' }), 'github:search_code');
  assert.equal(summarize('Agent', { description: 'Write unit tests', prompt: 'long prompt ...' }), 'Write unit tests');
  assert.ok(!summarize('WebSearch', { query: 'what is ' + 'ghp_' + 'A'.repeat(36) }).includes('ghp_'));
  assert.equal(commandHead('"C:/Program Files/nodejs/node.exe" secret-script.js --key=1'), 'node');
  assert.equal(commandHead('$(evil) x'), 'shell');
  assert.equal(commandHead(''), 'shell');
});

test('normalizeHook: every hook event becomes the right lab event', () => {
  const base = { session_id: 's1', cwd: '/home/u/my-app', transcript_path: '/t.jsonl' };
  const one = (p) => normalizeHook({ ...base, ...p }, { now: 1 });
  assert.equal(one({ hook_event_name: 'SessionStart', source: 'startup' })[0].type, 'session');
  assert.equal(one({ hook_event_name: 'UserPromptSubmit', prompt: 'my private prompt' })[0].summary, '');
  const pre = one({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } })[0];
  assert.deepEqual([pre.type, pre.station, pre.summary, pre.aid, pre.cwd], ['tool_start', 'centrifuge', 'npm test', 'main', 'my-app']);
  const post = one({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/a/b.md' }, tool_response: {} })[0];
  assert.deepEqual([post.type, post.ok, post.summary], ['tool_end', true, 'b.md']);
  assert.equal(one({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' } })[0].ok, false);
  assert.equal(one({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: { interrupted: true } })[0].ok, false);
  const launch = { hook_event_name: 'PostToolUse', tool_name: 'Workflow', tool_input: { script: 'x' }, tool_response: { status: 'async_launched', runId: 'wf_1', workflowName: 'release-notes' } };
  assert.deepEqual(one(launch).map((e) => [e.type, e.aid, e.batch, e.label]), [['tool_end', 'main', undefined, undefined], ['workflow', 'main', 'wf_1', 'release-notes']]);
  assert.equal(one({ ...launch, tool_response: 'text' }).length, 1);
  assert.equal(one({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf x' } })[0].type, 'wait');
  assert.equal(one({ hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' })[0].type, 'wait');
  assert.equal(one({ hook_event_name: 'Notification', message: 'Claude is waiting for your input', notification_type: 'idle_prompt' })[0].type, 'stop');
  const spawn = one({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'Map routes', prompt: 'p' } })[0];
  assert.equal(spawn.spawnLabel, 'Map routes');
  const sa = normalizeHook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'a9', agent_type: 'Explore' }, { readMeta: () => ({ description: 'Map routes' }) })[0];
  assert.deepEqual([sa.type, sa.aid, sa.label, sa.agentType], ['agent_start', 'a9', 'Map routes', 'Explore']);
  assert.equal(one({ hook_event_name: 'SubagentStop', agent_id: 'a9' })[0].type, 'agent_stop');
  assert.equal(one({ hook_event_name: 'PreToolUse', agent_id: 'a9', tool_name: 'Grep', tool_input: { pattern: 'x' } })[0].aid, 'a9');
  assert.equal(one({ hook_event_name: 'Stop' })[0].type, 'stop');
  assert.equal(one({ hook_event_name: 'PreCompact', trigger: 'auto' })[0].type, 'compact');
  assert.equal(one({ hook_event_name: 'SessionEnd', reason: 'exit' })[0].type, 'session_end');
  assert.deepEqual(one({ hook_event_name: 'Unknown' }), []);
  assert.deepEqual(normalizeHook(null), []);
});

const TO = 'To git.example:anna/harbour.git', WENT = '   1a2b3c4..5d6e7f8  main -> main', REFUSED = [
  ' ! [rejected]        main -> main (fetch first)', "error: failed to push some refs to 'git.example:anna/harbour.git'",
  'hint: Updates were rejected because the remote contains work that you do not', "hint: See the 'Note about fast-forwards' in 'git push --help' for details."];

test('a push that git refused, whatever a pipe left of its words', () => {
  const says = (...lines) => pushRefused(lines.join('\n'));
  assert.ok(says(TO, ...REFUSED));
  for (const line of REFUSED) assert.ok(says(line), line); // | head -2, | tail -1, | grep rejected
  assert.ok(says(' ! [remote rejected] main -> main (protected branch hook declined)'));
  assert.ok(says('ssh: connect to host git.example port 22: Connection timed out', 'fatal: Could not read from remote repository.', '', 'Please make sure you have the correct access rights'));
  assert.ok(says("fatal: unable to access 'https://git.example/anna/harbour.git/': Could not resolve host: git.example"));
  assert.ok(says('fatal: The current branch feat/tides has no upstream branch.'));
  for (const fine of [WENT, ' * [new branch]      feat/tides -> feat/tides', ' + 1a2b3c4...5d6e7f8 main -> main (forced update)', 'Everything up-to-date']) {
    assert.ok(!says(TO, fine), fine);
    assert.ok(!says(TO, ...REFUSED, 'Successfully rebased and updated refs/heads/main.', TO, fine), 'the second try got through: ' + fine);
    assert.ok(says(TO, fine, TO, ...REFUSED), 'one of two did not: ' + fine);
  }
  assert.ok(says(...REFUSED, 'From git.example:anna/harbour', '   1a2b3c4..9f8e7d6  main       -> origin/main', ' * [new branch]      feat/tides -> origin/feat/tides'), 'what a fetch brings is no push');
  assert.ok(!says('fatal: no rebase in progress', '3 tests failed to push the cart', 'main -> main'));
  for (const nothing of ['', undefined, null, 0]) assert.equal(pushRefused(nothing), false);
});

test('the end of a call: refused behind a pipe is failed, and one that goes on in the background has no result yet', () => {
  const end = (command, tool_response) => normalizeHook({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command }, tool_response }).map(({ station, ok }) => [station, ok])[0];
  const push = 'git push 2>&1 | tail -2';
  assert.deepEqual(end(push, { stdout: WENT, stderr: '' }), ['rocket', true]);
  assert.deepEqual(end(push, { stdout: REFUSED.slice(-2).join('\n'), stderr: '' }), ['rocket', false]);
  assert.deepEqual(end('git push; true', { stdout: '', stderr: REFUSED[1] }), ['rocket', false]);
  assert.deepEqual(end('tail -2 push.log', { stdout: REFUSED[1], stderr: '' }), ['flask', true], 'only a push is asked');
  assert.deepEqual(end('git push', { stdout: '', stderr: '', backgroundTaskId: 'b1' }), ['rocket', undefined]);
  assert.deepEqual(end('npm test', { stdout: '', stderr: '', backgroundTaskId: 'b2' }), ['centrifuge', undefined]);
  assert.ok(!JSON.stringify(normalizeHook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: push }, tool_response: { stdout: REFUSED.join('\n') } })).includes('harbour'), 'what it printed goes nowhere');
});

test('sanitizeEvent drops unknown types and re-redacts strings', () => {
  assert.equal(sanitizeEvent({ type: 'evil' }), null);
  const ev = sanitizeEvent({ type: 'tool_start', sid: 's', aid: 'main', tool: 'Bash', station: 'nope', summary: 'password=abc', ts: 5 });
  assert.equal(ev.summary, 'password=***');
  assert.equal(ev.station, undefined);
  assert.equal(ev.ts, 5);
});

test('workflow phase / batch: sanitizeEvent keeps them short + redacted; normalizeHook copies readMeta().phase', () => {
  const ev = sanitizeEvent({ type: 'agent_start', sid: 's', aid: 'a1', phase: 'Implement', batch: 'wf_abc' });
  assert.deepEqual([ev.phase, ev.batch], ['Implement', 'wf_abc']);
  const long = sanitizeEvent({ type: 'agent_start', sid: 's', aid: 'a1', phase: 'password=hunter2hunter2 and a lot more words', batch: 'x'.repeat(80) });
  assert.ok(long.phase.length <= 24 && !long.phase.includes('hunter2'), long.phase);
  assert.ok(long.batch.length <= 24);
  const readMeta = () => ({ description: 'impl:A2', agentType: 'workflow-subagent', phase: 'Implement', batch: 'wf_1' });
  const evs = normalizeHook({ hook_event_name: 'PreToolUse', session_id: 's', agent_id: 'a1', tool_name: 'Read', tool_input: { file_path: '/x/y.ts' } }, { readMeta });
  assert.deepEqual([evs[0].label, evs[0].phase, evs[0].batch], ['impl:A2', 'Implement', 'wf_1']);
  const st = normalizeHook({ hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a1' }, { readMeta });
  assert.deepEqual([st[0].type, st[0].phase, st[0].batch], ['agent_start', 'Implement', 'wf_1']);
  const plain = normalizeHook({ hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a2' }, { readMeta: () => ({ description: 'x', phase: '' }) });
  assert.equal(plain[0].phase, undefined);
});
