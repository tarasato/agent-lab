// The TypeScript browser sources (web/) and their committed output (public/*.js, lib/*.mjs):
// the type check passes and a fresh emit is byte-for-byte what is committed (run
// `npm run build:web` after editing web/). Skipped when typescript is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tscPath, tscRun, WEB_CONFIGS } from '../scripts/web-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = tscPath(ROOT) ? false : 'typescript is not installed (npm install)';

test('web/: strict type check passes (tsconfig.json)', { skip }, () => {
  assert.equal(tscRun(['-p', 'tsconfig.json'], { root: ROOT, stdio: 'pipe' }), 0, 'run npx tsc --noEmit to see the errors');
});

test('web/: committed public/*.js and lib/*.mjs match a fresh build', { skip }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lab-web-'));
  try {
    for (const c of WEB_CONFIGS) {
      const out = path.join(tmp, path.basename(c, '.json'));
      assert.equal(tscRun(['-p', c, '--outDir', out], { root: ROOT, stdio: 'pipe' }), 0, `emit ${c}`);
      const dest = path.join(ROOT, c.includes('shared') ? 'lib' : 'public');
      const built = fs.readdirSync(out).sort();
      assert.ok(built.length > 0, `${c} emitted nothing`);
      for (const f of built) {
        const want = fs.readFileSync(path.join(out, f), 'utf8');
        let have = null;
        try { have = fs.readFileSync(path.join(dest, f), 'utf8'); } catch { /* missing */ }
        assert.ok(have === want, `${path.relative(ROOT, path.join(dest, f))} is stale — run npm run build:web`);
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('web/: every source has its output and no output lost its source', { skip: false }, () => {
  const src = fs.readdirSync(path.join(ROOT, 'web', 'src')).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
  for (const f of src) assert.ok(fs.existsSync(path.join(ROOT, 'public', f.replace(/\.ts$/, '.js'))), `public/${f.replace(/\.ts$/, '.js')}`);
  const pub = fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.js'));
  for (const f of pub) assert.ok(src.includes(f.replace(/\.js$/, '.ts')), `public/${f} has no web/src source`);
  const shared = fs.readdirSync(path.join(ROOT, 'web', 'shared')).filter((f) => f.endsWith('.mts') && !f.endsWith('.d.mts'));
  for (const f of shared) assert.ok(fs.existsSync(path.join(ROOT, 'lib', f.replace(/\.mts$/, '.mjs'))), `lib/${f.replace(/\.mts$/, '.mjs')}`);
});

test('web/: both servers serve every shared module (SHARED in server.mjs and rust/src/server/mod.rs)', () => {
  const node = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const rust = fs.readFileSync(path.join(ROOT, 'rust', 'src', 'server', 'mod.rs'), 'utf8');
  const shared = fs.readdirSync(path.join(ROOT, 'web', 'shared')).filter((f) => f.endsWith('.mts') && !f.endsWith('.d.mts'));
  for (const f of shared) {
    const url = `/lib/${f.replace(/\.mts$/, '.mjs')}`;
    assert.ok(node.includes(`'${url}'`), `server.mjs SHARED lacks ${url}`);
    assert.ok(rust.includes(`"${url}"`), `rust SHARED lacks ${url}`);
  }
});
