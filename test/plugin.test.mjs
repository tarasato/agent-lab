// The plugin: its manifests say the same, its hooks are those of install-hooks.mjs, and scripts/lab.mjs starts and stops a server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OTHER_EVENTS, TOOL_EVENTS } from '../scripts/install-hooks.mjs';
import zlib from 'node:zlib';
import { builtServer, dataDir, download, installer, memo, newer, newestCopy, plan, portOf, sha256, sourcesHash } from '../scripts/lab.mjs';
import { news, newer as newerOnThePage } from '../public/news.js';
import { twice } from '../hooks/agent-lab-hook.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), json = (f) => JSON.parse(read(f));
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'alab-plugin-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('one name and one version in every manifest; the hooks are those of install-hooks.mjs', () => {
  const claude = json('.claude-plugin/plugin.json'), codex = json('plugin.json'), hermes = read('plugin.yaml');
  for (const k of ['name', 'version', 'description', 'license', 'repository']) assert.equal(codex[k], claude[k], k);
  for (const k of ['name', 'version', 'description']) assert.match(hermes, new RegExp(`^${k}: "?${claude[k].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?$`, 'm'));
  assert.equal(json('package.json').version, claude.version);
  assert.match(read('web/src/version.ts'), new RegExp(`'${claude.version}'`));
  assert.match(read('rust/Cargo.toml'), new RegExp(`^version = "${claude.version}"$`, 'm'));
  for (const f of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json']) assert.equal(json(f).plugins[0].name, claude.name);
  assert.deepEqual(Object.keys(claude.hooks), [...TOOL_EVENTS, ...OTHER_EVENTS]);
  for (const [ev, [group]] of Object.entries(claude.hooks)) {
    assert.equal(group.matcher, TOOL_EVENTS.includes(ev) ? '*' : undefined);
    assert.deepEqual(group.hooks, [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/agent-lab-hook.mjs"', timeout: 2 }]);
  }
});

test('the hook of the plugin is silent when the settings have the hook as well', (t) => {
  const home = tmp(t), env = { CLAUDE_PLUGIN_ROOT: '/p', CLAUDE_CONFIG_DIR: home }, write = (o) => fs.writeFileSync(path.join(home, 'settings.json'), o);
  assert.equal(twice(env), false, 'no settings');
  write('{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node \\"/x/hooks/agent-lab-hook.mjs\\""}]}]}}');
  assert.deepEqual([twice(env), twice({ CLAUDE_CONFIG_DIR: home })], [true, false], 'the one in the settings always posts');
  write('{"hooks":{},"note":"agent-lab-hook.mjs"}'); assert.equal(twice(env), false);
  write('{'); assert.equal(twice(env), false);
});

test('what start runs: the built server of these sources, else Node; the password only in the environment', (t) => {
  const data = tmp(t), root = tmp(t);
  for (const d of ['rust/src', 'lib']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib/winsys.ps1'), '');
  for (const f of ['Cargo.toml', 'Cargo.lock', 'src/main.rs']) fs.writeFileSync(path.join(root, 'rust', f), f);
  const opts = { root, data, env: { A: '1' }, state: () => 'missing' }, sounds = ['--sounds', path.join(data, 'sounds')];
  const p = plan(['--lan', '--pwd', 'a b'], opts);
  assert.deepEqual([p.rust, p.cmd, p.args], [false, process.execPath, [path.join(root, 'server.mjs'), '--lan', ...sounds]]);
  assert.deepEqual(p.env, { A: '1', AGENT_LAB_ROOT: root, AGENT_LAB_PWD: 'a b' });
  for (const a of [['--pwd'], ['--pwd', '--lan']]) assert.throws(() => plan(a, opts), /needs a password/);
  const built = builtServer(root, data);
  fs.mkdirSync(path.dirname(built)); fs.writeFileSync(built, '');
  assert.deepEqual([plan([], opts).cmd, plan([], opts).args], [built, sounds]);
  fs.writeFileSync(path.join(root, 'rust/src/main.rs'), 'new');
  assert.equal(plan([], opts).rust, false, 'an update asks for a new build');
  assert.deepEqual([portOf([], {}), portOf([], { AGENT_LAB_PORT: '6800' }), portOf(['--port', '6801'], {})], [6767, 6800, 6801]);
  if (process.platform !== 'win32') assert.deepEqual([dataDir({}, '/h'), dataDir({ XDG_DATA_HOME: '/d' }, '/h')], ['/h/.local/share/agent-lab', '/d/agent-lab']);
});

test('the ready-made server: only for these sources and this system, and only with the checksum of the repository', async () => {
  const bin = Buffer.from('a server'), asked = [], body = (b) => ({ ok: true, status: 200, arrayBuffer: async () => zlib.gzipSync(b) });
  const list = { tag: 'v9.9.9', sources: 'abc', sha256: { 'linux-x64': sha256(bin) } }, one = (o) => download({ list, sources: 'abc', platform: 'linux-x64', get: async (u) => { asked.push(u); return body(bin); }, ...o });
  assert.deepEqual(await one({}), bin);
  assert.deepEqual(asked, ['https://github.com/tarasato/agent-lab/releases/download/v9.9.9/agent-lab-abc-linux-x64.gz']);
  assert.deepEqual([await one({ sources: 'new' }), await one({ platform: 'sunos-x64' }), asked.length], [null, null, 1], 'not even asked for');
  await assert.rejects(one({ get: async () => body(Buffer.from('another')) }), /checksum/);
  await assert.rejects(one({ get: async () => ({ ok: false, status: 404 }) }), /404/);
  const real = json('rust/prebuilt.json');
  assert.match(real.tag, /^v\d+\.\d+\.\d+$/);
  for (const [k, v] of Object.entries(real.sha256)) assert.match(`${k} ${v}`, /^(linux|darwin|win32)-(x64|arm64) [0-9a-f]{64}$/);
});

test('line ends do not change the hash of the sources', (t) => {
  const [a, b] = [tmp(t), tmp(t)];
  for (const [root, end] of [[a, '\n'], [b, '\r\n']]) { for (const d of ['rust/src', 'lib']) fs.mkdirSync(path.join(root, d), { recursive: true }); for (const f of ['rust/Cargo.toml', 'rust/Cargo.lock', 'rust/src/main.rs', 'lib/winsys.ps1']) fs.writeFileSync(path.join(root, f), f + end); }
  assert.equal(sourcesHash(a), sourcesHash(b));
});

test('start, status, stop', async (t) => {
  const home = tmp(t);
  const probe = net.createServer().listen(0, '127.0.0.1'); await new Promise((r) => probe.once('listening', r));
  const port = String(probe.address().port); await new Promise((r) => probe.close(r));
  const lab = (...a) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/lab.mjs'), ...a], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, HOME: home, LOCALAPPDATA: home, XDG_DATA_HOME: home, AGENT_LAB_PORT: port, AGENT_LAB_PWD: '' } }); return [r.status, r.stdout + r.stderr]; };
  t.after(() => lab('stop'));
  assert.match(lab('status')[1], /does not run/);
  const [code, said] = lab('start', '--projects-root', home, '--pwd', 'x');
  assert.equal(code, 0, said); assert.match(said, new RegExp(`http://localhost:${port}`));
  assert.match(lab('status')[1], new RegExp(`runs: http://localhost:${port}`), 'behind a password too');
  assert.match(lab('start')[1], /already runs/);
  assert.match(lab('stop')[1], /is stopped/);
  assert.match(lab('stop')[1], /does not run/);
  assert.equal(lab('nonsense')[0], 1);
});

test('update: which version is newer, who installed this copy, the newest copy, and how the page was started', (t) => {
  for (const [a, b, is] of [['1.10.0', '1.9.9', true], ['1.2', '1.2.0', false], ['2', '1.9', true], ['0.9', '1.0', false], ['9 && x', '1.0', false], ['undefined', '1.0', false]]) {
    assert.equal(newer(a, b), is, `${a} ${b}`); assert.equal(newerOnThePage(a, b), is, `${a} ${b}`);
  }
  const by = (root) => { const i = installer(root, {}, '/h'); return [i.who, i.commands.map((c) => c.join(' ')), i.env]; };
  const claude = ['claude plugin marketplace update agent-lab', 'claude plugin update agent-lab@agent-lab'];
  assert.deepEqual(by('/h/.claude/plugins/cache/agent-lab/agent-lab/0.4.0'), ['claude', claude, {}]);
  assert.deepEqual(by('/h/.claude-work/plugins/cache/agent-lab/agent-lab/0.4.0/'), ['claude', claude, { CLAUDE_CONFIG_DIR: '/h/.claude-work' }]);
  assert.deepEqual(by('/h/.codex/plugins/cache/agent-lab/agent-lab/0.4.0'), ['codex', ['codex plugin marketplace upgrade agent-lab'], {}]);
  assert.equal(by('/h/.hermes/plugins/agent-lab')[0], 'hermes'); assert.equal(by('/h/code/agent-lab')[0], 'git');
  const cache = path.join(tmp(t), 'plugins', 'cache', 'agent-lab', 'agent-lab');
  for (const v of ['0.4.0', '0.10.0', '0.9.0']) { fs.mkdirSync(path.join(cache, v, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(cache, v, 'scripts', 'lab.mjs'), ''); fs.writeFileSync(path.join(cache, v, 'package.json'), JSON.stringify({ version: v })); }
  assert.equal(newestCopy(path.join(cache, '0.4.0')), path.join(cache, '0.10.0'));
  assert.deepEqual(memo(['--lan', '--pwd', 'secret', '--port', '1'], {}), { args: ['--lan', '--port', '1'], pwd: true });
  assert.deepEqual([memo(['--lan'], {}), memo([], { AGENT_LAB_PWD: 'x' })], [{ args: ['--lan'], pwd: false }, { args: [], pwd: true }]);
});

test('the page looks for a newer version once a day, and never again when told so', async () => {
  const kept = new Map(), store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, DAY = 86_400_000;
  let asked = 0, answer = async () => ({ ok: true, json: async () => ({ version: '9.0.0' }) });
  const look = (now) => news(now, store, (...a) => { asked++; return answer(...a); }, '1.0.0'), put = (more) => store.setItem('agentlab.update', JSON.stringify({ ...JSON.parse(store.getItem('agentlab.update')), ...more }));
  assert.deepEqual([await look(1000), await look(2000), asked], ['9.0.0', '9.0.0', 1]);
  put({ seen: '9.0.0' }); assert.equal(await look(3000), null);
  answer = async () => { throw Error('no network'); };
  assert.deepEqual([await look(DAY + 1000), await look(DAY + 2000), asked], [null, null, 2]);
  answer = async () => ({ ok: true, json: async () => ({ version: '9.0.1' }) });
  assert.deepEqual([await look(3 * DAY), asked], ['9.0.1', 3]);
  put({ off: true }); assert.deepEqual([await look(9 * DAY), asked], [null, 3]);
});
