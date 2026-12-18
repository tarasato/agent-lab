# Agent Lab

A real-time pixel-art laboratory that shows what **Claude Code** and its **sub-agents** are doing right now.

![Agent Lab demo](docs/screens/agent-lab-demo.gif)

| | |
|---|---|
| ![message arrives](docs/screens/desktop-mail-drop.png) | ![reading the message](docs/screens/desktop-mail-read.png) |
| ![team at work](docs/screens/desktop-team-working.png) | ![talking](docs/screens/desktop-talking.png) |
| ![tube send](docs/screens/desktop-tube-send.png) | ![tube stuck](docs/screens/desktop-tube-stuck.png) |
| ![coffee corner](docs/screens/desktop-coffee-sofa.png) | ![guide](docs/screens/desktop-guide.png) |
| ![waiting for approval](docs/screens/desktop-waiting-approval.png) | ![phone](docs/screens/phone.png) |

All screenshots in `docs/screens/` come from demo mode (synthetic data).

## What you see

- **Lab Head** = the main agent: a young scientist with thick silver hair, chemical safety goggles (pushed up on the head during coffee breaks and while reading), white coat and clipboard. Works at the chemistry bench in the middle of the room and walks to the station that matches the current activity.
- **Researchers** = sub-agents. Each walks in through the door, picks up the task (clipboard) from the Lab Head, works at a free bench under a name tag (the task description, type underneath), reports back and walks out when done.

| Claude Code activity | In the lab |
|---|---|
| New user message (UserPromptSubmit, Telegram channel message) | A capsule drops down the pneumatic tube with a "Ding!" and a source icon (paper plane = Telegram, `>` = terminal); the Lab Head walks over and reads it. The text is never shown. |
| Thinking / planning / other tools | Chemistry bench: mixing reagents, Bunsen burner on |
| Read / Grep / Glob | Microscope |
| Edit / Write | Computer |
| Bash | Bubbling flask |
| Tests / builds (`npm test`, `pytest`, `cargo test`, …) | Centrifuge: green light = pass, black smoke = fail |
| Push / deploy / publish (`git push`, `gh pr merge`, `npm publish`, `firebase deploy`, `supabase functions deploy`, `docker push`, … full list in the Guide or `ROCKET_TRIGGERS` in `lib/mapping.mjs`) | Mini rocket: lift-off = success, tilt + smoke = fail |
| WebSearch / WebFetch | Satellite dish |
| MCP tools / external services | Pneumatic tube: capsule whooshes up = call, drops back + green light = reply, stuck + red light = failed |
| Agent / Task (launch a sub-agent) | Glowing door, hand-over of the clipboard |
| SendMessage / a sub-agent reporting back | The two walk to each other and talk ("New task" / "Report" — never the content) |
| Waiting for approval (permission) | Raised hand + yellow "!" |
| Idle / turn done | Sits on the sofa in the coffee corner |
| Context compaction | Sweeping into the recycling bin |

The **Guide** button (top right) explains every symbol with a mini pixel icon. It is generated from the same tables the renderer uses, so it never drifts.

The side panel shows the crew, elapsed time per agent, tool counts, tokens (when available from transcripts), a live event log and a session picker. The whole app fits the browser window; only the side panel scrolls. Hide / show the panel with its **Hide ▶** button or the **L** key (remembered); the lab then takes the full width. Long event-log entries are cut to one line — click one to expand it (click again or ▲ to collapse), or use **Expand all / Collapse all**.

### The big wall monitor = your status line

The wall monitor shows the same fields, in the same order, as a Claude Code status line:
`folder · branch` / `model (effort)` / `ctx ▓▓░░ % (used/size)` / `5h % ↻ time · 7d % ↻ day` / `$cost · duration · +added/-removed`, plus a bottom row `Agents: 2 working · 1 idle · 3 total` (Lab Head + unfinished sub-agents).

- By default Agent Lab derives what it can: folder, branch and model (from the transcript), context use (≈ estimate), duration (≈) and lines changed (counted from Edit / Write). Values only Claude Code knows (effort, 5h / 7d limits, cost) show as `—`.
- For exact values, wrap your existing statusLine command with `scripts/statusline-tee.mjs`. Your terminal status line stays exactly the same; the same JSON is also posted to Agent Lab on this machine:
  ```json
  "statusLine": { "type": "command", "command": "node /path/to/agent-lab/scripts/statusline-tee.mjs -- <your existing statusLine command>" }
  ```
  The server keeps only the fields it shows and reduces paths to the last folder name.

### The room mirrors the status line

The status corner under the AGENT LAB sign and the room itself follow the same values (`lib/ambience.mjs`, all explained in the **Guide**):

| Status line | In the room |
|---|---|
| context % | coolant tank level (green / amber ≥ 50 % / red ≥ 80 %); from 60 % a haze rises over the floor and the lamps dim |
| 5h / 7d limits | two power gauges (left 5h, right 7d); the beacon glows amber ≥ 50 %, spins red ≥ 80 % |
| cost | coins in the jar, two per doubling ($1 → 2 … $63 → full) |
| effort (+ fast) | reactor core: dim at low, white-hot at max; fast mode spins the rings faster |
| duration | sky in the windows: day < 1 h, dusk 1–3 h, night ≥ 3 h |
| compaction | cleaning robots sweep the floor (one per compacting agent, head or sub-agent, at most 3) |
| busy crew | light pulses along the wall pipe, more and faster with 1–8 working agents, in the colours of the active workflow phases (Build / Review / Fix …) |

Without status line data, the gauges, jar and reactor stay dark (standby); context and duration fall back to the lab's estimates.

### Btop: this machine, and what the crew runs on it

A **server rack** stands against the west wall. Its little screen shows this machine's CPU history; each process the crew started (a Bash tool run such as `npm test`, `flutter test`, a dev server) lights one rack unit in the agent's colour, or in its workflow phase colour, blinking faster the more CPU it uses. The agent gets a chip such as `⚗ node 98%` under it (`⚗` = a test run).

Press **B** (or the **Btop** button, remembered) for a btop-style monitor on the big screen:

- **cpu**: total meter + history graph, every core, load average, uptime
- **mem**: used / available, swap, GPU busy % and VRAM (AMD `gpu_busy_percent`, `mem_info_vram_used/total`; no GPU row when the files are missing)
- **net** (up / down) and **disk** (read / write) per second with graphs
- **agents**: the processes the crew started, grouped by workflow phase (e.g. `Build · impl:A2  ⚗ node +3  180%`)
- **proc**: top processes by CPU with **name and CPU% only**. Claude Code itself (cyan), its tool runs (magenta), dev tools / test runners outside it (`node`, `flutter`, `dart`, `chromium`, … amber) are highlighted and tagged with the agent and phase that started them.

How it works: the server reads `/proc` and `/sys` (read-only, no dependencies) about once a second, **only while a browser is connected**, and streams `sys` events over the same SSE connection. Process command lines never leave the server: only the first word of the kernel process name (`node-MainThread` → `node`, `npm test` → `npm`) and numbers are sent. A Bash tool run is a direct child of the Claude Code process; it is tied to the agent whose Bash call started at that moment (the hook fires just before the shell starts), and parallel agents that start commands together are told apart by the command head the lab already shows (`npm test`, `flutter analyze`). The hook posts its parent pid so each session is matched to its own Claude Code process. On macOS / Windows only CPU and memory are shown.

## Run

Node.js 18+, no dependencies to install.

```bash
npm start          # receive hook events → http://localhost:6767
npm run demo       # demo: replays a synthetic session in a loop, no hooks needed
npm run demo:swarm # demo of a big workflow: ~30 researchers in phases, the lab grows and shrinks back
npm run tail       # read the latest project's transcripts (read-only), no hooks needed
node server.mjs --tail <folder under ~/.claude/projects>   # pick the project
node server.mjs --lan  # also viewable from a phone on the LAN (default: 127.0.0.1 only)
npm test           # unit tests (node:test)
npm run dev        # for working on Agent Lab: auto restart + live reload (see Dev mode below)
```

Default port **6767**. Options: `--port <n>` (or `AGENT_LAB_PORT`), `--projects-root <dir>`; `--tail` can be combined with hooks.

### Tail mode (no hooks)

Reads `~/.claude/projects/<project>/<session>.jsonl`, `<session>/subagents/agent-*.jsonl` and workflow sub-agents in `<session>/subagents/workflows/wf_*/agent-*.jsonl` (+ `.meta.json`) **read-only**, for sessions active in the last 30 minutes. Limitation: transcripts have no "waiting for approval" event, so the raised hand needs hooks.

### When does a researcher leave? (workflow runs, restarts)

Sub-agent status is also read from the files Claude Code keeps (read-only), in every mode:

- **Workflow journal** `<session>/subagents/workflows/wf_<run>/journal.jsonl`: an agent with a `result` line is done; one with only `started` is still working.
- **Whole run ended**: `<session>/workflows/wf_<run>.json` exists with a final `status` (e.g. `completed`) → every agent of that run is done. Only the `status` field is used.
- **Transcript end**: the last record of a finished sub-agent is a tool result with `toolEndsTurn: true` (StructuredOutput / SubagentHandback); plain sub-agents may also end with an `end_turn` reply.
- Still: a sub-agent whose transcript has not grown for 15–20 minutes is closed.

Agents that are already finished when the lab first sees them never walk in. **After a server restart** (hooks only, or hooks + tail) the lab rebuilds the sessions whose main transcript changed in the last 30 minutes (up to 12): the Lab Head plus every sub-agent that is still running, so it no longer shows just an idle head until the next hook. **In hook mode** the server checks the journals of the sessions it knows every 5 s (incremental reads, a few small files), so workflow sub-agents appear and leave even if `SubagentStart` / `SubagentStop` hooks never come for them.

`npm start` stays hooks-only on purpose: adding tail to it would count every tool call twice (once from the hook, once from the transcript). Use `--tail` when hooks are not installed.

### Big teams

The lab grows with the crew. Up to 8 researchers it is the classic room; with more it grows to 18, 40 and 60 benches (new bays to the east, new rows and sofas to the south, always 16:9). Growing happens at once: the camera zooms out, the new wing fades in, its lamps flicker on and the benches drop into place. When the crew has fit a smaller room for 30 s (and nobody sits in the far wing) the camera zooms back in; nobody is moved to another bench.

- **Door queue:** arrivals come through the door one at a time (350 ms apart). Agents still waiting outside, or more than the 60 benches, show as `+N queued` at the door and on the wall monitor.
- **Hand-over:** at most 3 newcomers meet the Lab Head at once; the rest walk straight to their bench with the clipboard while the head gives a "New task" batch briefing. The same cap applies to reports on the way out.
- **Phases:** workflow sub-agents carry their phase name (e.g. Implement / Review / Fix / Verify). Each phase works in its own bay with a coloured stripe on the benches and a plaque such as `IMPLEMENT · 6/12`; a phase board on the east wall lists the phases with done / total, and the side panel groups the crew by phase (collapsible, compact rows above 12 agents). Bursts of 3+ ordinary sub-agents of one type launched within 3 s share a bay the same way.
- **Labels:** in a crowded or zoomed-out lab, name tags get shorter (or disappear, except for agents that wait for approval or just failed) and only important speech bubbles stay.
- Workflow meta is read from `~/.claude/projects/<project>/<session>/subagents/workflows/wf_<run>/agent-<id>.meta.json` (`description`, `agentType`, `workflowPhase`), next to the plain `<session>/subagents/agent-<id>.meta.json`. Only the short task description, agent type and phase name are shown, through the same redaction as everything else.

![swarm: phases](docs/screens/desktop-swarm-phases.png)

| | |
|---|---|
| ![wing reveal](docs/screens/desktop-wing-reveal.png) | ![door queue](docs/screens/desktop-door-queue.png) |
| ![coffee on several sofas](docs/screens/desktop-coffee-big.png) | ![panel groups](docs/screens/desktop-panel-groups.png) |
| ![back to the classic room](docs/screens/desktop-shrink.png) | ![phone](docs/screens/phone-swarm.png) |

### Dev mode: auto restart + live reload

For working on Agent Lab itself (e.g. an AI editing the lab while you watch):

```bash
npm run dev            # like npm start, plus auto restart + live reload
npm run dev:demo       # the same with the demo (dev:swarm for the big workflow demo)
npm run dev -- --port 6831 --tail   # any server option passes through
```

`scripts/dev.mjs` is a small supervisor (no dependencies, `fs.watch` + `child_process.fork`) that runs `server.mjs --dev` and watches the repo:

| You save | What happens |
|---|---|
| `server.mjs`, `lib/**`, `hooks/**` | the server restarts; the lab state (sessions, agents, workflow phases / groups, the event log) is handed to the new server **in memory over IPC** — never written to disk — so open pages carry on where they were |
| `public/*.css` | open pages swap the stylesheet in place (no reload) |
| `public/**` (other), shared `lib/*.mjs` | open pages reload and keep the UI state: focused session, panel hidden / shown, guide open, collapsed phase groups, expanded rows, panel scroll |
| tests, docs, `*.md`, editor temp / swap files | nothing |

With `--tail` the transcript read positions go along with the state, so the new server carries on from where the old one stopped (no backlog replayed on top, nothing counted twice). The demo (`dev:demo`, `dev:swarm`) is not handed over: it simply starts its scenario again.

- Saves are debounced (150 ms quiet, at most 1 s) into one batch → one restart and/or one reload; pages also reload at most once per 2 s. A formatter or `git checkout` touching many files gives one reload, not a storm.
- If the new server crashes (syntax error, port in use) the supervisor prints the error and waits for the next save — no restart loop. The last handed-over state is kept, so fixing the error brings the lab back as it was.
- Ctrl+C stops both. If the supervisor dies, the server exits too (it does not hold the port).
- Pure logic (change classification, debounce, crash policy, reload gating, UI-state encoding) lives in `lib/live.mjs` with tests in `test/live.test.mjs`.

**Server restarts in every mode.** Each server process sends a `boot` id with its snapshot. When the page reconnects to a *restarted* server that came back empty (nothing to backfill from recent transcripts yet, or a dev crash), it does not blank the lab: it keeps the last known lab on screen, dimmed, with a *Rebuilding* pill and banner, until the new server has seen a session again (or 60 s pass). While the connection is down the lab shows *Reconnecting to the lab server…*. `npm start` itself is unchanged (no watching, no restarts); its snapshot only gains the `boot` field.

## City theme

A second look for the same data: a floating sci-fi / magic **city** where the head (the *Archmage*) and its sub-agents live and work. Switch with the **Theme** button in the header, the Lab / City switch in the Guide, or the **T** key (remembered; `?theme=city` / `?theme=lab` in the URL also works). The Lab stays the default.

![city: small team](docs/screens/city-small-team.png)

| Activity | District |
|---|---|
| Read / Grep / Glob | Arcane library (books circle the spire) |
| Edit / Write | Forge workshop (sparks, holo screen) |
| Bash | Alchemy tower (the giant flask bubbles) |
| Tests / builds | Proving grounds: green beam = pass, black smoke = fail |
| Push / deploy / publish | Skyport: the airship lifts off = success, tilts and smokes = fail |
| WebSearch / WebFetch | Observatory (the dome opens, the telescope beams at the sky) |
| MCP tools | Teleport hub: capsules zip up the tubes, green / red light = reply / failed |
| Agent / Task, sub-agent reports | Guild hall: sub-agents are summoned through its portal (with their scroll = task) and report back there before they vanish |
| New owner message | City gate + herald post: a capsule drops with a "Ding!"; the Archmage walks over and reads it (content never shown) |
| Thinking / other tools, compaction | Citadel (crystal tower) + recycling well |
| Idle / turn done | Tavern terrace |
| Waiting for approval | Raised hand + yellow beacon, wherever the agent stands |

- **Workflow-aware:** every workflow run gets its own **quarter** east of the core; its phases (Build / Review / Fix / Verify …) are the **streets**, each with a `PHASE · done/total` plaque and the phase colour on the banner, the roofs and a ring under each resident's feet. Every sub-agent has a house (lit = working, dark with a green check = done) and thinks at home at a small holo-desk; labels such as `impl:A2` are the name tags. Bursts of same-type sub-agents form a *squad* quarter; everyone else lives in the *Commons*.
- **Interaction:** drag to pan, mouse wheel / pinch / `+` `−` to zoom, **0** (or *Overview*) for the whole city, click or tap an agent, house or building for an info card (only what the side panel already shows), **F** (or *Follow*) to follow an agent, or click an agent in the side panel to fly there. Hovering highlights; the minimap (bottom right) jumps on click. The herald board (top left) is the status line + agent count + phases; click it to fold it to one line.
- **Touch / phone:** nothing needs a keyboard or hover. Every key has a button (**T** → *Theme* in the header or the Lab / City switch in the Guide; `+` `−` *Overview* in the toolbar; **F** / Escape → *Follow* / *Close* on the info card). One finger pans, two fingers pinch-zoom, a tap opens the info card, and a **long-press** on an agent, house or building shows its tooltip (name, status, activity — what a mouse sees on hover) without selecting it. On a phone the city takes every pixel above the bottom sheet (it follows `--stage-h`; opening / closing the sheet resizes it). Unlike the lab it is not held to 16:9: in portrait the auto camera comes closer to the crowd and *Overview* shows the whole width. The info card shrinks to a slim strip.
- **Btop:** **B** (or *Btop*) covers either theme with the system monitor; the city keeps walking underneath and its toolbar / card / gestures step aside until btop is closed.
- **Ambience is Lab-only.** The status-line ambience (coolant tank, gauges, coin jar, reactor, sky, cleaning robots, pipe pulses) belongs to the lab room and is not drawn in the city: the city has no room for those props, and the same numbers are already on its herald board (context, limits, cost, effort, duration, agents, phases). The City guide therefore lists no environment section.
- **Dev mode:** `public/city.js`, `public/city-art.js` and `lib/city.mjs` are watched like the rest (`lib/city.mjs` is served to the browser, so a save restarts the server *and* reloads open pages); a reload keeps the city camera (position, zoom, manual / auto) along with the other UI state.
- **Scale:** the camera frames the action for a small team and the whole city for a crowd (tested with 60 sub-agents at 60 fps). The static city is drawn once and cached; each frame only the visible part is drawn at 1 world pixel per buffer pixel, off-screen agents and buildings are skipped.
- Everything is drawn in code like the lab (no image assets). Logic that needs no browser (districts, quarters, the A* walk grid, the camera, hit-testing) lives in `lib/city.mjs` with unit tests; the Guide is generated from the same tables (`buildCityLegend`).

| | |
|---|---|
| ![city: workflow swarm](docs/screens/city-swarm.png) | ![city: info card](docs/screens/city-info-card.png) |
| ![city: 60 sub-agents](docs/screens/city-swarm-60.png) | ![city: phone](docs/screens/city-phone.png) |

## Install the hooks (live view of every event)

```bash
node scripts/install-hooks.mjs --dry-run   # show what would be added (changes nothing)
node scripts/install-hooks.mjs --apply     # back up settings.json (settings.json.bak-agent-lab-<time>), then merge
node scripts/install-hooks.mjs uninstall   # back up, then remove only the Agent Lab hooks
```

- Writes to `~/.claude/settings.json` (user scope) by **merging**: existing hooks, permissions and other keys are kept. An invalid JSON file is never touched.
- Hooks added: `PreToolUse` `PostToolUse` `PostToolUseFailure` `PermissionRequest` `Notification` `UserPromptSubmit` `Stop` `SubagentStart` `SubagentStop` `PreCompact` `SessionStart` `SessionEnd`.
- The hook (`hooks/agent-lab-hook.mjs`) is fire-and-forget: short timeout (0.6 s per try, hard cap 1.5 s), prints nothing, always exits 0 — if the server is not running, Claude Code carries on as usual.
- It posts to `127.0.0.1:6767` and falls back to the old default 4777. Override with `AGENT_LAB_PORT` or `AGENT_LAB_URL` (localhost only).
- Cost: one short node process per event (about 50–100 ms).

### Start the server at Windows logon (optional)

Create a shortcut in the Startup folder (PowerShell; adjust the path):

```powershell
$dir = "C:\path\to\agent-lab"
$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Agent Lab.lnk")
$s.TargetPath = (Get-Command node).Source
$s.Arguments = "`"$dir\server.mjs`""
$s.WorkingDirectory = $dir
$s.WindowStyle = 7   # minimized
$s.Save()
```

## Privacy

- Nothing leaves the machine: the server listens on `127.0.0.1` only (unless `--lan`) and makes no outbound calls.
- `POST /hook` and `POST /statusline` are accepted only from this machine and refused for browser requests (an `Origin` header or a non-JSON content type), so other web pages cannot inject events.
- Tool inputs are reduced to short summaries: file name (no path), the first word(s) of a command (e.g. `git push`), the host of a URL, the MCP tool name. Prompts and messages are never shown — only where they came from (Telegram / terminal).
- Everything passes through the redaction filter (`lib/redact.mjs`): `sk-…` `eyJ…` (JWT) `sb_…` `sbp_…` `ghp_…` `github_pat_…` `xox…` `AKIA…` `AIza…` `password=` `token=` `api_key=` `Authorization: Bearer …`, credentials in URLs, private keys and long key-like strings. Redaction runs inside the hook (raw input never leaves the hook process) and again in the server.
- Tail mode opens transcripts read-only and never writes under `~/.claude`.
- Mind screenshots you share: sub-agent task names and file names can reveal what you are working on.

## Layout

```
server.mjs                  HTTP + SSE (no dependencies): hook / tail / demo modes
hooks/agent-lab-hook.mjs    Claude Code hook → posts event summaries to the server
lib/mapping.mjs             events → stations / animations, tool-input summaries, trigger tables
lib/redact.mjs              secret redaction
lib/state.mjs               reducer shared by the server and the browser
lib/transcript.mjs          transcript JSONL reader (tail mode)
lib/statusline.mjs          wall monitor content (status line + agent count) and the phase board rows
lib/layout.mjs              world tiers, benches, sofas, walking lanes / routes, door queue, camera, label detail
lib/groups.mjs              groups of researchers (workflow phase / burst of parallel spawns)
lib/city.mjs                city theme: districts, workflow quarters, A* walk grid, camera, hit-testing
lib/meta.mjs                sub-agent meta lookup (plain and workflow sub-agents)
lib/workflow.mjs            sub-agent liveness from files: workflow journal / run status / transcript end, restart backfill
lib/ambience.mjs            status line → room ambience (tank, gauges, coin jar, reactor, sky, robots, pipe pulses)
lib/legend.mjs              Guide data (built from the mapping tables)
lib/demo.mjs                synthetic demo sessions (classic and swarm)
public/                     web page: pixel art drawn in code (no image assets); city.js + city-art.js = the City theme
scripts/install-hooks.mjs   install / remove the hooks
scripts/statusline-tee.mjs  (optional) forward the status line JSON to the wall monitor
test/                       unit tests
```

---

## ภาษาไทย (สรุป)

Agent Lab แสดงการทำงานของ Claude Code เป็นห้องแล็บพิกเซลอาร์ตแบบสด: หัวหน้าแล็บ = เอเจนต์หลัก, นักวิจัย = sub-agent · รัน `npm start` (hook) / `npm run demo` (เดโม) / `npm run tail` (อ่าน transcript แบบอ่านอย่างเดียว) แล้วเปิด http://localhost:6767 · แก้โค้ดแล็บเอง: `npm run dev` (เซิร์ฟเวอร์รีสตาร์ตเอง + หน้าเว็บรีโหลดเอง โดยสถานะแล็บและ UI ไม่หาย) · นักวิจัยของ workflow ที่จบแล้ว (มี `result` ใน journal / run จบ / transcript จบ) เดินออกเอง · restart server แล้วสร้าง sub-agent ที่ยังทำงานอยู่กลับมาจากไฟล์ · ติดตั้ง hook ด้วย `node scripts/install-hooks.mjs --dry-run` แล้ว `--apply` · ข้อมูลไม่ออกนอกเครื่อง ไม่แสดงเนื้อหาข้อความหรือความลับ

License: MIT
