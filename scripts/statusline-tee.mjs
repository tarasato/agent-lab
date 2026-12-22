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
// Before posting it adds `agent_lab` (lib/sessmode.mjs): ultracode on / off, the permission mode,
// the workflow size and the token rate, read from the session's own files — Claude Code's JSON has
// none of them. (Windows: the first call of a session also asks PowerShell once for the claude
// process it runs under, lib/startmode.mjs.)
// Your command still gets the original input unchanged.
// Without "-- <command>" it prints nothing (Agent Lab only).
import http from 'node:http';
import { spawn } from 'node:child_process';
import { sessionModes } from '../lib/sessmode.mjs';
import { claudeProc } from '../lib/startmode.mjs';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
const port = Number(process.env.AGENT_LAB_PORT) || 6767;

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const input = Buffer.concat(chunks);
  let posted = false;
  let childDone = cmd.length === 0;
  let code = 0;
  const finish = () => { if (posted && childDone) process.exit(code); };

  setTimeout(() => process.exit(code), 8000).unref(); // whatever hangs (the command, the process query): never pile up

  if (cmd.length) {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'inherit', 'inherit'], shell: false });
    child.on('error', () => { childDone = true; code = 0; finish(); });
    child.on('exit', (c) => { childDone = true; code = c ?? 0; finish(); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  }

  let body = input;
  try {
    const j = JSON.parse(input.toString('utf8').replace(/^\uFEFF/, ''));
    const modes = sessionModes(j, { proc: await claudeProc(j.session_id) });
    if (modes) body = Buffer.from(JSON.stringify({ ...j, agent_lab: modes }));
  } catch { /* post the input as it is */ }
  const req = http.request({ host: '127.0.0.1', port, path: '/statusline', method: 'POST', timeout: 300, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => { res.resume(); res.on('end', () => { posted = true; finish(); }); });
  req.on('timeout', () => req.destroy());
  req.on('error', () => { posted = true; finish(); });
  req.end(body);
  setTimeout(() => { posted = true; finish(); }, 350);
});
