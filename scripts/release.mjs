#!/usr/bin/env node
// Builds the Rust server for every system on one Linux machine: node scripts/release.mjs
// Needs Rust (rustup), zig and cargo-zigbuild (`pip install ziglang cargo-zigbuild` brings both).
//   dist/agent-lab-<hash of the sources>-<platform>-<arch>.gz   what goes to the GitHub release v<version>
//   rust/prebuilt.json                                          their checksums; it is committed, so that
//                                                               `lab.mjs build` trusts the repository and not the download
// Paths of this machine are taken out of the files. Nothing is published: it prints the command for that.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { ROOT, PREBUILT, sha256, sourcesHash } from './lab.mjs';

// Linux: glibc 2.17 or newer, which is every distribution but Alpine. Not musl: there Rust cannot read when a file was
// created, and the start times of workflow agents come from that.
const TARGETS = {
  'linux-x64': 'x86_64-unknown-linux-gnu.2.17', 'linux-arm64': 'aarch64-unknown-linux-gnu.2.17', 'win32-x64': 'x86_64-pc-windows-gnu',
  'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin',
};
const plain = (triple) => triple.replace(/\.[\d.]+$/, '');
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts });
  if (r.error || r.status !== 0) { console.error(`${cmd} ${args.join(' ')} failed${r.error ? ': ' + r.error.message : ''}`); process.exit(1); }
  return r.stdout.trim();
};

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const hash = sourcesHash(), dist = path.join(ROOT, 'dist'), target = path.join(ROOT, 'rust', 'target', 'release-builds');
const remap = [[process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), '/cargo'], [run('rustc', ['--print', 'sysroot']), '/rust'], [ROOT, '/agent-lab']];
const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: '11.0', RUSTFLAGS: [...remap.map(([a, b]) => `--remap-path-prefix=${a}=${b}`), '-C strip=symbols'].join(' ') };
run('rustup', ['target', 'add', ...Object.values(TARGETS).map(plain)]);
fs.rmSync(dist, { recursive: true, force: true }); fs.mkdirSync(dist);
const files = {};
for (const [platform, triple] of Object.entries(TARGETS)) {
  run('cargo', ['zigbuild', '--release', '--locked', '--bin', 'agent-lab', '--manifest-path', path.join(ROOT, 'rust', 'Cargo.toml'), '--target-dir', target, '--target', triple], { env });
  const bin = fs.readFileSync(path.join(target, plain(triple), 'release', platform.startsWith('win32') ? 'agent-lab.exe' : 'agent-lab'));
  for (const secret of [os.homedir(), ROOT, os.hostname()]) if (bin.includes(secret)) { console.error(`${platform}: the file names this machine (${secret})`); process.exit(1); }
  files[platform] = sha256(bin);
  fs.writeFileSync(path.join(dist, `agent-lab-${hash}-${platform}.gz`), zlib.gzipSync(bin, { level: 9 }));
  console.log(`${platform}  ${(bin.length / 1e6).toFixed(1)} MB`);
}
fs.writeFileSync(PREBUILT, JSON.stringify({ tag: `v${version}`, sources: hash, sha256: files }, null, 2) + '\n');
console.log(`\nCommit rust/prebuilt.json, push, then:\n  gh release create v${version} dist/*.gz --target main --title "Agent Lab ${version}" --notes "…"`);
