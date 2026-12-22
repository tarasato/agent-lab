#!/usr/bin/env node
// Install / uninstall the Agent Lab hooks in Claude Code user settings (~/.claude/settings.json).
//   node scripts/install-hooks.mjs --dry-run     print what would be added (default, changes nothing)
//   node scripts/install-hooks.mjs --apply       back up settings.json, then merge the hooks in
//   node scripts/install-hooks.mjs uninstall     back up, then remove only Agent Lab hooks
// Options: --settings <file>  use another settings file (for testing)
// Existing hooks, permissions and other keys are never overwritten.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const MARKER = 'agent-lab-hook.mjs';
export const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'];
export const OTHER_EVENTS = ['Notification', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd'];

export function hookCommand(hookPath) {
  return `node "${hookPath.replace(/\\/g, '/')}"`;
}

/** The hooks block Agent Lab adds. */
export function buildHooks(hookPath) {
  const h = { type: 'command', command: hookCommand(hookPath), timeout: 2 };
  const out = {};
  for (const e of TOOL_EVENTS) out[e] = [{ matcher: '*', hooks: [{ ...h }] }];
  for (const e of OTHER_EVENTS) out[e] = [{ hooks: [{ ...h }] }];
  return out;
}

const isOurs = (hk) => hk && typeof hk.command === 'string' && hk.command.includes(MARKER);

/** Merge our hooks into a settings object (returns a new object, input untouched). */
export function mergeHooks(settings, ours) {
  const s = JSON.parse(JSON.stringify(settings || {}));
  if (!s.hooks || typeof s.hooks !== 'object') s.hooks = {};
  for (const [ev, groups] of Object.entries(ours)) {
    const list = Array.isArray(s.hooks[ev]) ? s.hooks[ev] : [];
    const already = list.some((g) => Array.isArray(g.hooks) && g.hooks.some(isOurs));
    if (!already) list.push(...JSON.parse(JSON.stringify(groups)));
    s.hooks[ev] = list;
  }
  return s;
}

/** Remove only Agent Lab hooks (returns a new object). */
export function removeHooks(settings) {
  const s = JSON.parse(JSON.stringify(settings || {}));
  if (!s.hooks || typeof s.hooks !== 'object') return s;
  for (const ev of Object.keys(s.hooks)) {
    if (!Array.isArray(s.hooks[ev])) continue;
    const kept = [];
    for (const g of s.hooks[ev]) {
      if (!g || !Array.isArray(g.hooks)) { kept.push(g); continue; }
      const hooks = g.hooks.filter((h) => !isOurs(h));
      if (hooks.length) kept.push({ ...g, hooks });
    }
    if (kept.length) s.hooks[ev] = kept; else delete s.hooks[ev];
  }
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function readSettings(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  return JSON.parse(text); // throws on invalid JSON -> we refuse to touch it
}

function backup(file) {
  if (!fs.existsSync(file)) return null;
  const b = `${file}.bak-agent-lab-${stamp()}`;
  fs.copyFileSync(file, b);
  return b;
}

export function run(argv, log = console.log) {
  const args = argv.slice();
  let settingsFile = path.join(os.homedir(), '.claude', 'settings.json');
  const si = args.indexOf('--settings');
  if (si >= 0) { settingsFile = path.resolve(args[si + 1]); args.splice(si, 2); }
  const hookPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', MARKER);
  const ours = buildHooks(hookPath);
  const mode = args.includes('--apply') ? 'apply' : (args.includes('uninstall') || args.includes('--uninstall')) ? 'uninstall' : 'dry-run';

  if (mode === 'dry-run') {
    log(`# Dry run — nothing is changed.\n# Target: ${settingsFile}\n# These entries would be merged into "hooks" (existing hooks are kept):`);
    log(JSON.stringify({ hooks: ours }, null, 2));
    if (fs.existsSync(settingsFile)) {
      try {
        const cur = readSettings(settingsFile);
        const evs = cur.hooks ? Object.keys(cur.hooks) : [];
        const installed = evs.some((e) => Array.isArray(cur.hooks[e]) && cur.hooks[e].some((g) => g && Array.isArray(g.hooks) && g.hooks.some(isOurs)));
        log(`# Current file: valid JSON, ${evs.length} hook event(s) configured${installed ? ', Agent Lab hooks already present' : ''}.`);
      } catch { log('# Current file is not valid JSON — --apply would refuse to change it.'); }
    } else log('# Current file does not exist — --apply would create it.');
    log('# Apply with:  node scripts/install-hooks.mjs --apply');
    return { mode, ours };
  }

  const cur = readSettings(settingsFile);
  const next = mode === 'apply' ? mergeHooks(cur, ours) : removeHooks(cur);
  if (JSON.stringify(next) === JSON.stringify(cur)) { log(mode === 'apply' ? 'Agent Lab hooks are already installed. Nothing changed.' : 'No Agent Lab hooks found. Nothing changed.'); return { mode, changed: false }; }
  const b = backup(settingsFile);
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const tmp = settingsFile + '.agent-lab-tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  JSON.parse(fs.readFileSync(tmp, 'utf8'));
  fs.renameSync(tmp, settingsFile);
  log(`${mode === 'apply' ? 'Installed' : 'Removed'} Agent Lab hooks in ${settingsFile}`);
  if (b) log(`Backup: ${b}`);
  return { mode, changed: true, backup: b };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(process.argv.slice(2)); } catch (e) { console.error('Error: ' + e.message); process.exit(1); }
}
