#!/usr/bin/env node
// L2 parity (owner: core): the Node reference server with test options, for scripts/parity.mjs.
//   node --import ./parity/fake-clock.mjs parity/node-server.mjs --port 6871 --projects-root DIR \
//        [--proc-root DIR] [--sys-root DIR] [--sync-ms N] [--agent-idle-ms N] [--no-sysmon] [server.mjs flags]
// Takes server.mjs's own flags (parseArgs) plus the test-only ones above, which go into
// createLabServer(opts) (procRoot / sysRoot reach the sampler). Prints `port <n>` once listening
// (port 0 = any free port), then the usual banner. SIGTERM / SIGINT / stdin EOF close it (exit 0).
import { createLabServer, parseArgs } from '../server.mjs';

const argv = process.argv.slice(2);
const extra = {};
const rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--proc-root') extra.procRoot = argv[++i];
  else if (a === '--sys-root') extra.sysRoot = argv[++i];
  else if (a === '--sync-ms') extra.syncMs = Number(argv[++i]);
  else if (a === '--agent-idle-ms') extra.agentIdleMs = Number(argv[++i]);
  else if (a === '--no-sysmon') extra.sysmon = false;
  else if (a === '--test-clock') { /* the fake clock is preloaded with --import */ }
  else rest.push(a);
}
const opts = { ...parseArgs(rest), ...extra };
const lab = createLabServer(opts);
const addr = await lab.listen();
let project = null;
try {
  project = lab.startSources();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
process.stdout.write(`port ${addr.port}\n`);
console.log(`Agent Lab running: http://localhost:${opts.port}  (mode: ${lab.modes.join(' + ')}${project ? ', project ' + project : ''})`);
const bye = async () => { await lab.close(); process.exit(0); };
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
process.stdin.on('end', bye); // the harness went away
