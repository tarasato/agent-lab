#!/usr/bin/env node
// Optional: let Agent Lab's wall monitor show the exact Claude Code status line data.
//
// Wrap your existing statusLine command with this script, for example:
//   "statusLine": { "type": "command",
//     "command": "node /path/to/agent-lab/scripts/statusline-tee.mjs -- python3 ~/.claude/statusline.py" }
//
// It reads the status line JSON from stdin, runs your original command with the same input
// and prints its output unchanged, and in parallel posts the JSON to Agent Lab on this machine
// (127.0.0.1:6767/statusline, 300 ms timeout, errors ignored). The server keeps only the
// fields the wall monitor shows (paths reduced to the last folder name).
// Without "-- <command>" it prints nothing (Agent Lab only).
import http from 'node:http';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
const port = Number(process.env.AGENT_LAB_PORT) || 6767;

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const input = Buffer.concat(chunks);
  let posted = false;
  let childDone = cmd.length === 0;
  let code = 0;
  const finish = () => { if (posted && childDone) process.exit(code); };

  const req = http.request({ host: '127.0.0.1', port, path: '/statusline', method: 'POST', timeout: 300, headers: { 'Content-Type': 'application/json', 'Content-Length': input.length } }, (res) => { res.resume(); res.on('end', () => { posted = true; finish(); }); });
  req.on('timeout', () => req.destroy());
  req.on('error', () => { posted = true; finish(); });
  req.end(input);
  setTimeout(() => { posted = true; finish(); }, 350);

  if (cmd.length) {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'inherit', 'inherit'], shell: false });
    child.on('error', () => { childDone = true; code = 0; finish(); });
    child.on('exit', (c) => { childDone = true; code = c ?? 0; finish(); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  } else finish();
});
