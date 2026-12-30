# Agent Lab

A real-time pixel-art **world** for Claude Code and its sub-agents. The Rust server also discovers Codex, Copilot, Hermes and agents in Herdr. Each session that has done work gets a country on the map, with its own landmass in an animated sea, with a seeded city or computer node on it. One shared **Datacenter** (this machine) sits on its own island at the centre of the world, the countries around it, linked to cities by ley-lines and to computer nodes by fibre.

![The whole world: on the left a computer node whose workflow runs 49 agents, a sleeping village, the Datacenter in the middle and a village at work on the right; the node is plugged in with a fibre, a ley-line of light runs from each village](docs/world.png)

![The village at work: the main agent reads a new message at the Inbox, a magic circle glows in front of the house of Spawn, the three agents it called are on their way, a dev server, a build and the tests run in the background, and a ley-line links the mast of the village to its crystal at the Datacenter](docs/village.png)

Both pictures come from the demo (invented sessions). Run `npm run demo:world` to see it live.

It is also a plugin for Claude Code, Codex and Hermes: see [Install as a plugin](#install-as-a-plugin).

## Computer nodes

**Mixed** assigns a stable style by session ID. Tap a country's banner to choose **City**, **Computer node** or **Random**. The top-right selector can force all islands to either style. Returning to Mixed restores individual choices. Every device sees the same styles.

The main chip and up to 64 sub-agent chips have their own sockets. The trace from a chip to the station its agent works at stays lit while it works. The whole trace blinks on and off for a second with every tool call, also when it is the same command again (the card of the island and the crew list say who called last, and how often) or when the agent changes state (not with reduced motion). Each chip carries the whole name of its agent; tap it for the card and thoughts. The picture of a tool moves while it is used. When it fails, a cross flashes in its place. When somebody talks, a line runs from them over **Chat** to the other side: a sub-agent, another session, or you in the Terminal or on Telegram. When the 5-hour limit is used up, a yellow and black tape runs around the board, with warning lights and the time to the reset; for the weekly limit it is red and black. It goes away by itself at the reset. The face on the main chip has the colour of the tool that the main agent uses, and of its board when there is none. It looks at the block where the main agent works, moves its mouth when it talks, looks up when it waits for you and sleeps with the node (it keeps still with reduced motion). Amber means waiting for approval, red means a recent failure. Tap **+N** for the remaining crew. The herald board lists repos and workflow progress. Fibre carries activity toward the Datacenter and messages in the direction sent. Both world and swarm demos include teams of 3 and 50.

Each block stands for a kind of work. Point at it (on a touch screen: hold it) to read what it means. A click or a tap opens a card with the agents that are there and the tools that count:

| Block | What an agent does there | Counted from |
|---|---|---|
| **Read** | Look through files and search in them | `Read`, `Grep`, `Glob`, `LS`, `LSP` |
| **Edit** | Write new files and change old ones | `Edit`, `Write`, `NotebookEdit` |
| **Run** | Start a command in the shell | `Bash`, `PowerShell`, `Monitor` |
| **Test** | Run the tests or a build | `npm test`, `pytest`, `cargo test`, … |
| **Web** | Search the web or open a page | `WebSearch`, `WebFetch` |
| **MCP** | Use a tool of another program or service | `mcp__*` |
| **Ship** | Send the work out: push, deploy, publish | `git push`, `gh pr merge`, `npm publish`, … |
| **Think** | Think, plan, or use a tool that has no block of its own | everything else |
| **Compact** | Shorten the context to make room for more (shown in place of Think) | `PreCompact` |
| **Spawn** | Call a sub-agent and give it a task | `Agent`, `Task` |
| **Chat** | Talk to another agent: a message, a task or a report | `SendMessage`, a hand-back, the report at the end |

The signs of a village use the same words, plus *Inbox* (a message from you) and *Rest* (the turn is over).

## Workflow runs

Open **Runs** with Tab and Enter, or tap a run or phase on the map. Each computer node plugs in a board per run: a line comes down from the middle of its name plate and branches to one card per phase, with the agents of the phase below it. The whole line from the main chip to an agent blinks when that agent calls a tool. A phase or a run that changes state blinks its line too. Cities keep a quarter per run and a street per phase. The timeline uses one time scale across all phases. Select a row to open the agent card. Escape closes the panel.

A run carries the name of its workflow script (`meta.name`). The answer to the launch gives it; for a run that was already going, the Lab reads it from `<session>/workflows/scripts/<name>-wf_<run>.js`, or from the run file once the run has ended. Until a name is known the map shows a number and the lists show the run id. The phases still to come are read from `meta.phases` at the top of the same script, which is never run.

The strip on top of a card names the state of its phase: ✓ done is green, running is cyan with a matrix of lights that blink in random colours and a light that passes over it, ! waiting for approval is amber, a red × marks failure and a dashed grey card is queued. Live counts cover observed agents, with retries counted once by agent ID. Without a final run status, the Lab infers the result from the agents it has seen, and a run whose agents have all been silent for 20 minutes counts as stopped. Finished runs dim for ten minutes, then move to **Recent runs** (last ten per session). Reload restores the server's in-memory history.

Try `npm run demo:swarm` and choose **All computer nodes**. About a minute in, **Release** has four phases, 50 agents and one failure, alongside a completed warm-up and an active audit.

## Background work

Claude Code can leave a command running beside the conversation: a Bash call with `run_in_background`, one that it moved there, or a watch (`Monitor`). The Lab shows what it is, who started it, for how long it runs and how far it is:

- **Side panel:** the group *Background* below the main agent. Click a row to go to its place on the map.
- **Computer node:** a board below the main chip and the runs, with a card per job. A node keeps this board once it has had a job, so the islands do not move for every command.
- **City:** a yard above the plaza with a stone golem per job. It rises out of a rune plate, hammers at a pillar that grows with the numbers of the program, and a wooden board below it tells the name, the time and the progress. A watch stands guard with a lantern. A job that is done sits down next to a green flag; one that failed falls apart in red smoke. The golems also work while the country sleeps. A town gets its yard with its first job. The sign of the house for that kind of work (*Run*, *Test* or *Ship*) is lit too.
- **Herald board:** `⚙2` in the banner and a row per job on the open board.

Open a job to see what it is: click its box in the side panel, its card on a node, its board in the yard or its row on a herald board; the same again closes it. It shows how the job was called (the command and its folder), the script file that the command names (`cd` and variables of the command itself are followed) and the last 60 lines of its output, which go on while it runs. See *Privacy* for who can.

A bar that fills shows numbers that the program printed itself, such as `6/12` or `45%` near the end of its output. Most programs print none. Then a small terminal shows the last line of the output and how long ago it came. A row of blinking lights means that there is no line to show: the program is silent, or the page is open on another device (see *Privacy*). The Lab estimates nothing. A job that runs has a matrix of lights in random colours, some of them dark. What is over stays for a while: ten minutes in the side panel, on a node and in the yard, one minute on the herald board.

No hook reports the end of such a command, so the server follows the transcripts (`lib/bgtasks.mjs`): the launch, the notice at the end, and the last 4 KB of the output file for the numbers or the last line. A job ends with its session and with the sub-agent that started it. Try `npm run demo:world`.

## What you see

- **Countries.** Up to 12 sessions with activity, packed around the Datacenter into one world map (aiming at 16:9): each city stands on its own landmass with an irregular coastline (value noise seeded by the country key, so a session keeps its coast), beaches and shallow water; neighbours whose land meets share a dashed border, the rest is an animated sea with a few wild islets. **The Datacenter** is one island for the whole world, always at the exact centre of the map: the countries are packed around it in rings (each takes the free spot beside an island already placed that keeps the map smallest and closest to 16:9; the map is symmetric about the Datacenter; deterministic, 1..12 countries, never overlapping, sea between every coast, also on the minimap). **The island is this machine's motherboard**, live and right on the map (see *The Datacenter* below): one port per country in its colour. The **uplink mast** on the plaza of a city sends a ley-line across the sky to its own crystal in the rim of the board: a comet of light runs along it for every agent working there, faster with this machine's CPU; a pale one comes back while the network receives; the line dims while the country sleeps. A computer node has a fibre with a plug instead. Only real numbers move anything. A country is named after its session (agent name, custom title, project folder or working folder) and gets a stable colour and a 3-band flag with a rune; neighbours never share a colour. Tap a flag, or the name banner over a country, to fly there.
- **A city plan per country.** Every city is laid out from its own seed (the country key: same session = same city). A small planning heuristic places the districts (the citadel at the heart between the gate and the guild hall, skyport and observatory on the open north edge, the tavern by the market near the harbour plaza, the library by the observatory, forge and alchemy side by side, the proving grounds at an edge), the lots sit in uneven rows and each has its own outline (chamfered, rounded, trapezoid, notched; the citadel stands on an oval). Roads grow like a real town: a loose ring road around the town, then avenues from the citadel to every door, each found by A* over a noisy cost field that prefers roads already built, so they curve and merge into trunks, with roundabouts (crystal fountains) where they branch. A river comes in from the west, winds between the middle and the south districts, turns south along the east edge and runs under the plaza to the sea; roads cross it on bridges. **No rectangle around a city:** there is no city wall; lawns grow only around the lots, houses, the plaza and along the roads, each by a seeded noisy margin (`cityFootprint`, cells of 4 px) with a ragged edge, and the country's own meadow, forests and groves show in between; quarter lanes end with their last house, the plaza is a rounded square with wandering edges, parks are groves on the meadow, farms are scattered, and evening, night and fog are baked or soft-edged so no rectangle shows at night either. Agents walk on the roads: the walk grid makes roads cheap and open ground dear (A* is weighted, and the path smoothing never leaves the road to cut a corner).
- **Signs.** Every house says what is done there, in the same words, pictures and colours as a computer node (the table above): *Read*, *Edit*, *Run*, *Test*, *Web*, *MCP*, *Ship*, *Think*, *Spawn*, *Rest* and *Inbox*. While someone works there, the sign and the edge of the lot light up in the colour of the work (`×3` = three agents), and the sign blinks with every tool call. Up close, or with the mouse over it, a sign tells the full name of the house, and a tooltip what happens there. An empty house keeps a plain sign, so a look at the village tells what is going on.
- **Daylight, sunset, night.** A village starts in daylight; the sun sets around the second hour of its session, and from the third it is night: windows and the lamps along the roads light up. A sleeping country is dark but for a few windows.
- **What a country has.** Besides the districts: a market (its lanterns = agents working), a mage temple (a candle per idle agent), a walled garden, an uplink mast (its ley-line to the Datacenter board; tap it to fly there; its beacon = the live connection), a power plant on the plaza (its reactor glows with this machine's CPU), the harbour pier from the south gate to the coast with moored boats and a lighthouse (its beam sweeps while a courier flies to or from the country), a landing pad north of the town (its lights chase while something is pushed or deployed), farms scattered on the meadow (scenery, no data). Only real data lights anything up.
- **The main agent** of a session: lab coat in the phase colour and a pointed hat. Thinks at the citadel in the middle of the city and walks to the district that matches the current activity.
- **Sub-agents** rise out of a magic circle in front of the guild hall, one after another, with their scroll (task). They work in the district for what they are doing (or at a holo-desk in their house) and report back before they vanish. Visors / goggles, coat = phase colour.
- **Repo districts.** The home repo (the head's working folder) is the city core. Every other repo the crew touches (Read / Edit / Write / Glob / Grep paths, `cd` in Bash, the hook `cwd`) gets a district south of the core, signed `folder · branch` (max 6 per country, 8 remembered). An agent working in one walks there with its station icon over its head. Plain repos, submodules and worktrees are recognised; a detached HEAD shows its short sha.
- **Messengers.** A message between agents flies as an airship courier with a glowing scroll: from the sender to its harbour, over the sea, to the other country's harbour and its main agent (a cross-session message or a hand-back from another session). Inside one country it is a runner. At most 12 fly at once; message bodies are never shown.
- **Sleeping countries.** Opening a session or reporting its folder and settings alone leaves the map unchanged. An empty session disappears on exit. A session that did work and ended, or has been quiet for 10 minutes with nobody working, goes to sleep: the city dims, a few windows twinkle, everyone rests at home, "Zzz" over the citadel. A closed session leaves the map 10 minutes after its last activity, or as soon as another one works in the same folder. A favourite stays (see *Map menu*).
- **Map menu** (the island at the top right) and the card of a country (tap its banner). **Every device sees the same map**: what is chosen on one shows on the others at once, and so do the places and sizes of the herald boards and the wild islanders, whom you can disturb from any of them. It is kept in `sounds/map.json` and `sounds/world.json`. Only where the camera looks and which boards are folded belongs to each device. With `--lan` alone other devices follow the computer that runs Agent Lab; with `--lan-all` they can change the map too.
  - *Hide* takes an island off the map; its session goes on. The menu lists hidden islands and brings them back.
  - *Test island* puts an island on the map that only this page knows, with buttons for what a session can do: work, a call that fails, sub-agents, a background job, a workflow, a question for you, and a used up 5-hour or weekly limit with its tape, lights and alarm.
  - *Favourite* (★) keeps the island of a folder when its session is closed, also after a restart of the server.
  - *Move islands*: drag an island to another place; the green frame shows where there is room. *Arrange again* packs them around the Datacenter as before.
  - *Board colour*: ten skins for computer nodes. The menu has a row for every island, and one for all that have no colour of their own; the card of an island shows them as swatches. *Shader* (off at first, needs WebGL): cloud shadows, shafts of light, a glow and the colours of the hour; houses, trees and boards throw shadows away from the sun, and after dark street lamps, windows, fires and the parts of a board that work light the ground around them, by day, at sunset, by moonlight, or through a whole day in 12 minutes. *Wild islanders* (the button with the two little people turns them on and off): small tribes in the open sea that have nothing to do with your sessions. They farm, cut wood, build, have children, pile up new land for hours and sail off to found more villages; the browser keeps them, and they catch up on up to ten minutes when you come back. Villages with a harbour trade food and wood for gold, and trade makes friends and teaches: from rafts to sailing ships, steamships and, after the better part of an hour, aeroplanes with an airfield. Villages that dislike each other go to war: ships fire their cannons, aeroplanes drop bombs, houses burn. After some minutes there is peace again; the loser pays, and a village that is nearly gone joins the winner. Crossed swords stand before the name of a village at war; point at a village, a boat or an aeroplane to read what it is doing. *Disturb them* gives you rain, food, settlers, land, lightning, meteors, war, peace and a hand that picks people up. Your own islands always come first: where one comes to lie over theirs, they row away.
  - *Weather*: clear, clouds, rain, thunderstorm, snow or fog. Pick one, let them come one after another (3 minutes each) or by chance (6 minutes each, the default). Words stay on top of it. Close to an island the clouds are out of the way and only their shadows pass over it. With reduced motion nothing moves and there is no lightning.
- **Who opened a session.** An agent can open more sessions in other panes of the terminal (`herdr agent start`). Such an island has the name that the agent gave it with a `↳` before it, its head has that name instead of *Main agent*, and its card says which session started it. A beaded line in the colour of the island that opened it leads to it. Between two computer nodes it is a cable from the top of one chip to the top of the other. Its ends blink for three seconds when an order goes in (a prompt of the opened session, also one that you type there) and when the answer is ready. So the islands without a mark are the ones that you opened. It is read from the answer of that command in the transcript, and stays after a `/clear` there; a session that was opened in another way (a command typed into a pane, `tmux`) has no mark.
- **Thought log.** Tap an agent: its card has a *Thoughts* button and the side panel (a third tab on a phone) shows what it thought, said and did, newest first. *Commands*, on the card and at the top of the panel, leaves only what it called: each tool with its command, file or pattern, and the calls that failed. Tap a call and it opens: the whole command with its line breaks, every value that the tool was given (what an edit removed and added), its answer and how long it took. More loads as you scroll; new entries glow at the top. Encrypted thinking shows as "(thinking encrypted)". It is **local-only** — see Privacy.

| Claude Code activity | House in a village, with the word on its sign |
|---|---|
| New owner message (UserPromptSubmit, Telegram channel message; not the notices about background work, which nobody wrote) | *Inbox*: city gate + herald post: a capsule drops with a "Ding!" and a source icon (paper plane = Telegram, `>` = terminal); the main agent walks over and reads it. The text is never shown. |
| Thinking / planning / other tools, compaction | *Think*, *Compact*: citadel (the main agent's crystal tower) + recycling well |
| Read / Grep / Glob | *Read*: arcane archive |
| Edit / Write | *Edit*: forge workshop |
| Bash | *Run*: alchemy lab |
| Tests / builds (`npm test`, `pytest`, `cargo test`, …) | *Test*: arena: green beam = pass, black smoke = fail |
| Push / deploy / publish (`git push`, `gh pr merge`, `npm publish`, `supabase functions deploy`, … full list in the Guide or `ROCKET_TRIGGERS` in `lib/mapping.mjs`) | *Ship*: skyport. Its pad gathers light while the command runs, in the foreground or in the background. Only once it has worked does a beam shoot into the sky, with the airship riding up in it; failure = red lamps and smoke. A push that git refused has failed, also when a pipe hides its exit code (`git push 2>&1 \| tail -1`) |
| WebSearch / WebFetch | *Web*: observatory (the dome opens, the telescope beams at the sky) |
| MCP tools / external services | *MCP*: teleport hub. Capsules zip up the tube, green / red light = reply / failed |
| Agent / Task, sub-agent reports | *Spawn*: guild hall. A magic circle opens in front of it and the sub-agent rises out of it. It reports back there before it vanishes |
| SendMessage / hand-back | Messenger (runner or airship courier) — "New task" / "Report", never the content |
| Waiting for approval (permission) | Raised hand + yellow beacon, wherever the agent stands |
| Idle / turn done | *Rest*: potion café terrace |

- **Workflow quarters** east of the core show phase status, counts, failures and elapsed time. Every sub-agent has a house (lit = working, green check = done, red × = failed). Bursts of same-type sub-agents form a *squad* quarter. Everyone else lives in the *Commons*.
- **A herald board per country.** Every country has its own herald board, a plain box at the top left of its island, edged in its colour: the same fields as that session's Claude Code status line (`folder · branch` / model (effort) · fast · ⚡ULTRACODE · permission mode / ctx bar / 5h · 7d limits / cost · time · lines, plus a row per repo: `folder · branch`, home first), its main agent (working, idle or waiting) and on a row of their own its sub-agents working / idle / total, and its workflow phases. The chevron at its top right folds it to the compact banner (flag, name and one status row: the main agent and its sub-agents apart, `Main ⚒ · Sub ⚒2 ☕1`, working ⚒ / idle ☕ / waiting ✋, then context, cost, branch) and back, remembered per country; on a phone the boards start folded. Zoomed far out, or where it would cover another board, an island or a fibre, a board shows as its banner. It stands on the map: it leaves the view with its island and never slides after the camera (`pinBoards` finds its place on the north coast, clear of the fibres, once per world and window size). Tap a board to fly to its country. Drag a board, folded or not (mouse or finger; a few px of slop keep a tap a tap, and the drag never pans the map) to any other place on the map: it stays there, remembered per country like the fold; drag its lower right corner to make it bigger or smaller (0.7 to 3 times, also remembered); double-click / double-tap its title to put it back in its own size. There is no global board any more.
- **The city mirrors the status line** (`lib/ambience.mjs`, per country): context use → fog and dim lanterns, usage limits → obelisk runes amber / red, cost → coins in the treasury vault, effort → holo rings around the tower, ultracode → an arcane beacon over the citadel, session length → daylight, sunset and night, compaction → cleaning golems, a busy crew → more and faster carts on the roads.
- The **Guide** (the notice board on every plaza) explains every district, landmark, amenity and ambience sign with a mini pixel icon, plus what the page can and cannot show (Privacy). It is generated from the same tables the renderer uses, so it never drifts. It can be read in English or Thai (the language button in its header; remembered).
- **Every popup closes from itself:** the Datacenter full view, the process panel, the Guide, every info card and the thought log have a round ✕ (32 px with a mouse, 44 px on touch); Escape still works.

### Controls (no header)

The page has no header bar: the world takes the whole window. The controls live in the scene:

- **Landmarks on every plaza:** the uplink mast (like the Datacenter island itself) flies to the **Datacenter board** (B; again = its full view), the notice board opens the **Guide**, the control obelisk shows / hides the side panel (**L**), the flag pole flies to the country and lists its repos. The uplink's beacon is the connection (slow cyan = connected, amber = server restarted and rebuilding, fast red = lost); the notice board shows the mode (live hooks / transcript tail / demo).
- **Holo-compass** (top left, 44 px targets): the same three controls from any camera position.
- **Sounds** (speaker beside Overview, top right) lets you mute all alerts, switch main completions, sub-agent completions, new sub-agents, usage limits, new sessions and failures on or off independently, and set the volume of all and of each one. An alert is silent until you [add a sound](#your-own-sounds) to it. **Play** previews each sound at the selected volume even when alerts are muted. Escape closes the menu. Settings are saved in this browser when local storage is available.
- **Ambient sound** (in the same menu, off at first) sounds like the place the camera looks at: waves on the open sea (with more wind from high up), a brook and birds in a town, crickets when it is night there or its session sleeps, and fans in the Datacenter that spin up with the CPU. A computer node has none.
- **A sound for every tool call** (a switch of its own, off at first) comes from the side of the session. A town rings a bell, each kind of work at its own pitch. A computer node has a PC speaker, one beep for every flash of a line, an octave lower if the call failed; and for as long as the call runs it sounds like an old machine for that kind of work: a hard disk for *Read*, a keyboard for *Edit*, relays for *Run*, a dot-matrix printer for *Test*, a modem for *Web*, a floppy disk drive for *MCP*, a reel of tape for *Ship*.
- **Morse code** belongs to the same switch: when somebody talks at a computer node, agents with each other or you with the main agent, a telegraph key taps it out and the traces of the chips that talk blink in the same rhythm. It is real Morse: who is called (the first letters of the agent's name, `HQ` for the main agent, `OP` for you, `DX` for another session), then `K` (over to you), `QSL` (a report), `?` (the agent waits for you) or `SK` (the turn is over), and the other side answers `R` at a lower pitch. Every node has a pitch of its own. What was said is never sent.
- **Every sound has its own switch, volume and Play button.** The ambient sound has five: the sea and the wind, the weather (rain, gusts, and thunder after the lightning), a village by day, a village by night, and the fans of the Datacenter. The tool calls have four: bells, beeps, machines and Morse code. 100% is as loud as it was made; each can go up to 200%, on top of the volume of its group.
- Both groups step back while an alert plays and go on in a background tab (a phone that is put away goes quiet). They are made in the browser, there are no audio files.
- Click, tap or use the keyboard once to enable audio. The menu shows a message if the browser still blocks it. Only live events play, and simultaneous finishes share one alert; new sub-agents sound one by one, however many start at once. A watch (`Monitor`) that runs out and is only set again plays nothing: the agent still waits, no work is finished. Failed turns (including Claude Code's `StopFailure` hook), failed delegations and aborted Codex turns use the failure sound. A shell command returning a nonzero exit code stays in the log without playing an alert.
- Keyboard / screen-reader users get visually hidden buttons (`#btop-btn`, `#guide-btn`, `#log-toggle`, `#log-show`) that show up when focused. Keys: **B**, **L**, Escape; in the world **F** follow, **0** / Home overview, `+` `−` zoom.
- **Touch / phone:** nothing needs a keyboard or hover. One finger pans, two fingers pinch-zoom, a tap opens the info card, a **long-press** shows a tooltip. One finger zooms too: double-tap, hold, and slide down (closer) or up (further away); a plain double-tap comes a step closer. That is why a tap on the map waits 0.28 s before it counts; buttons and boards answer at once. Agents stay tappable when zoomed out: the touch slop is `max(0, 22 px / scale − half the box)`.
- The side panel shows the crew, elapsed time, tool counts, tokens, a live event log and the thought log. Its ✕ hides it (**L** and the compass show it again). Long event-log entries are cut to one line — click one to expand it, or use **Expand all / Collapse all**.

### Your own sounds

In the speaker menu, **▸** beside an alert lists what it plays. **+ Add sound files** there takes WAV, MP3 or OGG files of up to 10 MB each. An alert with several sounds picks one at random, never the same twice in a row. Without any it is silent.

What you add is kept as a **preset**: a folder of its own in `sounds/` of this repo. Git ignores that folder, so your sounds are never committed.

```
sounds/
  My sounds/
    preset.json      which sound belongs to which alert
    ding.wav
    oh-no-1.wav
    oh-no-2.wav
```

- **✕** deletes a sound, with its file unless another alert plays it. **Delete** beside the name of a preset deletes its folder with all its sounds. Both ask once more first.
- **Export everything** puts all presets, the switches and volumes, and the map (places, colours and names of the islands, the wild islanders) in one file. On another computer **Import .zip** takes it over: presets are added (one that is there already is not doubled), settings and map are replaced. Keep the file to yourself: it has the names of your islands, and your sounds.
- **Export this preset** saves a preset with its sounds in one file. **Import .zip** adds such a file as a new preset. If a sound is missing in it or cannot be played, nothing changes and the menu names it.
- **New** starts another preset, without a sound at first.
- Only a browser on the computer that runs Agent Lab changes the sounds in that folder. With `--lan`, another device can change them too, but for itself alone: what it adds, renames or deletes is kept in its browser, and the computer keeps its own.
- **Every device plays the same**: the preset, the switches and the volumes of the computer that runs Agent Lab (kept in `sounds/settings.json`) hold for every other device too, and an alert with several sounds plays the same one everywhere. What you change on another device holds there alone; the rest still follows the computer. Only **Mute** belongs to each device.
- `--sounds <dir>` keeps the presets in another folder.

A preset can also be made by hand, as a folder in `sounds/` or as a zip to import:

```json
{
  "name": "My sounds",
  "sounds": {
    "main": ["ding.wav"],
    "failed": [{ "phrase": "Oh no", "files": ["oh-no-1.wav", "oh-no-2.wav"] }]
  }
}
```

The alerts are `main`, `rest` (nothing left to do: for 5 seconds nobody has worked or waited for you in any session, and no background job runs; not when a limit has stopped them), `sub`, `spawn`, `failed`, `quota` (the 5-hour limit reached 100%), `week` (the weekly one) and `session`; one that is not listed is silent. The two limits have an alarm of their own that needs no file, in step with the warning lights: a harsh horn for the 5 hours, a deep one for the week, over the sound of the power that goes. Each sub-agent, background job and workflow that stops there goes out with a short sound of its own, the main agent last with a long one, and when the limit is over (or somebody works again) the board boots: a tone for every tool block that lights up, and a chord for the main agent. The alarm goes on until you turn it off, with the plate on the board or the button beside the speaker; the same again turns it back on. A sound that you add is played over it every 5 seconds (`week` without one takes that of `quota`). Each of these sounds has a switch, a volume and a **Play** of its own under *Alarm at a used up limit*; the words are the alerts themselves. Recordings of the same words can share a `phrase`: first a phrase is picked, then one of its files.

Only add audio that you have the right to use.

### Status line data

By default Agent Lab derives what it can: folder, branch and model (from the transcript), context use (≈ estimate), duration (≈) and lines changed. Values only Claude Code knows (effort, 5h / 7d limits, cost) show as `—`. For exact values, wrap your existing statusLine command with `scripts/statusline-tee.mjs`; your terminal status line stays the same and the JSON is also posted to Agent Lab on this machine:

```json
"statusLine": { "type": "command", "command": "node /path/to/agent-lab/scripts/statusline-tee.mjs -- <your existing statusLine command>" }
```

The server keeps only the fields it shows and reduces paths to the last folder name.

**More than one Claude Code profile (`CLAUDE_CONFIG_DIR`).** Each profile has its own settings, so add the hooks and the status line to each: `node scripts/install-hooks.mjs --settings ~/.claude-work/settings.json --apply`, and wrap the `statusLine` in that file. The server reads the transcripts of `~/.claude` and of every `~/.claude-*` beside it. A session of a profile without the hooks is only known when it runs in Herdr, and its board shows `—`.

**Ultracode, permission mode, workflow size, token rate.** Claude Code's status line JSON has no field for these, so `statusline-tee.mjs` reads them from the session's own files (`lib/sessmode.mjs`, read-only, a few ms) and adds them to the JSON it posts as `agent_lab` (your own command still gets the original input):

| Shown | Read from |
|---|---|
| ultracode on | the `/effort` notice in the main transcript: a user record whose content starts `<local-command-stdout>Ultracode on (this session only)…`, or `Set effort level to … · Ultracode on` when the effort changed in the same step, and the `ultra_effort_enter` / `ultra_effort_exit` record written with the next prompt (the last on / off wins; only the bytes added since the last update are scanned, the position is cached in `~/.cache/agent-lab/sessmode.json`) |
| permission mode | `"permissionMode"` of the newest transcript record (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`, `dontAsk`, any newer word as sent). Before the first prompt there is no transcript, and right after `claude --resume` its last message is from the process before: then the mode the running claude process **started** with, from its command line (`--dangerously-skip-permissions`, `--permission-mode`), else `permissions.defaultMode` in the settings files (`lib/startmode.mjs`; Linux reads `/proc`, Windows asks PowerShell once per session and caches pid, start time and mode in `~/.cache/agent-lab/claudeproc.json`) |
| token rate | the latest finished reply in the main transcript (`lib/tokrate.mjs`, see below) |
| workflow size | `workflowSizeGuideline` in `~/.claude.json` (`/config` → Dynamic workflow size) |
| Fable weekly limit | `~/.cache/claude-statusline-state/usage.json`, written every 5 minutes by the [quota-statusline](https://github.com/tarasato/quota-statusline) plugin from `claude -p /usage` (no tokens). Without that plugin, or with an answer older than 30 minutes, it is not shown. A second profile has its own file, `usage-<hash>.json` (plugin 1.1.1 or newer) |

The permission mode does not need the tee: every hook post carries it (`permission_mode`) and the server also reads it from the session's transcript (`permissionMode`, on each hook post and in tail mode); the status line value wins when there is one. Labels: `default` (dim), `accept edits`, `auto`, `don't ask` (amber), `plan` (cyan), **`BYPASS`** (red, for `bypassPermissions`); an unknown mode is shown as Claude Code sent it. A mode changed with shift+tab reaches Claude Code's files and hooks only with the next prompt or tool call, so it shows then, not at the key press. Agent rows and cards show a red `BYPASS` chip when the agent runs without approvals; a sub-agent has the session's mode unless its own hooks say otherwise.

**Token rate (`tok/s`).** Output tokens of the latest finished reply (thinking included) divided by the time from the record before it (the API request, else the last user / tool result record) to its last record. It therefore **includes the wait before the first token** and is lower than the pure generation speed, most of all for short replies. Tool runs, approvals and your own time are not counted. Replies under 50 tokens or 1 second are skipped (the last measurable one stays). The number is dimmed 1 minute after that reply ended and hidden after 10. It is on the herald board and on every agent row / card: the server reads the transcripts of the session heads and of the sub-agents at work every 5 seconds, only files that grew, only their tail.

The herald board shows `model (effort) · fast · ⚡ULTRACODE (size) · mode`, the folded banner `⚡ULTRA · mode`, and while ultracode is on a magenta beam rises from the citadel crystal with a turning rune ring around the tower (guide: *Ultracode beacon*). Running workflows and their agents are already on the map (guild quarters, phase rows).

### The Datacenter: this machine as a giant motherboard

The Datacenter is one island for the whole world (see *What you see*). Each process the crew started (a Bash tool run such as `npm test`, a dev server) is tied to the agent that started it, with a chip such as `⚗ node 98%` under the agent (`⚗` = a test run).

The Datacenter island **is** this machine as a giant motherboard seen from above, blended sci-fi + magic, with the numbers on silkscreen labels, drawn live in the world (crisp at any zoom: it is painted in display pixels over the pixel-art map). Level of detail: zoomed out it shows its parts and lights (dies, phases, DIMMs, LEDs, ports in the country colours); zoom in and every number appears (text smaller than ~6 px is left out). Its static layer (PCB, sockets, slots, chip packages, pins) is a cached bitmap rebuilt only when the countries or the zoom step change; only the dies, LEDs, fills, pulses and numbers are drawn each frame, and nothing at all while the island is off screen.

Press **B** (or tap the island, any uplink mast or the compass) to **fly onto the board**. There: tap a part for its live numbers (tooltip; long-press works too), a country's **port** to fly to that country, the **PCH** for the process list (a small panel with its own ✕), the **GPU card** for **nvtop** (same kind of panel), and **FULL VIEW** in the board's corner (or B again) for the **full view**: the same board full screen with the agents + process lists beside it. Its ✕ (top right), Escape or B closes it (the world keeps moving underneath).

- **CPU socket**: one die per core, coloured and numbered by that core's load; the total in big digits, cores and load average on the silkscreen; a rune circle under the dies turns faster with the load
- **VRM**: eight power phases (chokes) light up with the total CPU
- **RAM**: four DIMMs fill chip by chip with memory used (`used / total`, %), plus a pink **swap** bank. Close up: a row per kind of use, each swap device, and the real slots with the size, speed and part number of each stick (Linux: what systemd put into udev's database at boot, no root needed; Windows: WMI). It says so when sticks run below their rated speed
- **M.2 NVMe**: read (green) / write (amber) activity LEDs blinking with the disk rates, the rates on its label
- **NIC**: the PHY chip next to the rear I/O, RJ45 port LEDs (link + activity), up / down rates
- **PCIe x16**: the GPU card (only when the machine reports a GPU, else the empty slot): fans spinning with the GPU (its fan duty when reported), GPU busy in big digits, the model, VRAM `used / total`, temperature and power, and a mini history graph (GPU % line over VRAM % fill). **Tap it for nvtop**: per GPU its meters (GPU %, VRAM, GTT, memory controller), sensors (edge / junction / memory temperature, power / cap, fan RPM / %), clocks (graphics / memory, current / max), encode / decode, a history graph (GPU % up, VRAM % down) and the **processes using the GPU** (pid, program, VRAM, GPU %, encode / decode %), like nvtop. A panel with ✕ in the world; over the board in the full view (✕ or Escape closes it)
- **Copper traces** connect the parts; pulses flow along them with the real numbers (CPU, memory, disk, network, GPU)
- **Ports**: one per country (session) in the rim, labelled with its name in its colour. A city has a crystal in a gold setting, where its ley-line ends: it breathes while agents work and is grey while the city sleeps. A computer node has an optical socket for the plug of its fibre. The LED beside it is dark while the country sleeps, steady when it is idle and blinks while it works. Point at a port for its agents, tap it to fly to that country. The full view lists the same countries with the numbers written out.
- **PCH** (the chipset) holds the lists: **agents** (the processes the crew started, grouped by workflow phase, e.g. `Build · impl:A2  ⚗ node +3  180%`) and **proc** (top processes by CPU with **name and CPU% only**, Claude Code and its tool runs tagged with the agent and phase that started them). In the world they open in a small panel with a ✕. In the full view, on a wide screen the lists sit beside the board; otherwise tap the PCH to show / hide them (remembered).
- **Phone (390 × 844)**: in the world the camera fits the board to the width (pinch in to read the numbers; its parts answer taps once it spans the view). In the full view the board reflows into a tall, narrow layout that fills the width (silkscreen never under 9 CSS px) and scrolls with a finger drag (or the wheel); the lists open over its lower part.

How it works: the server reads `/proc`, `/sys` and `/run/udev/data/+dmi:id` (read-only, no dependencies) about once a second, **only while a browser is connected**, and streams `sys` events over the same SSE connection. Process command lines never leave the server: only the first word of the kernel process name and numbers are sent. On Windows the same board is filled by a PowerShell helper (see *Windows* below); on macOS only CPU and memory are shown.

GPU (nvtop) sources, all read-only and without root: **AMD** (amdgpu) `/sys/class/drm/cardN/device/` — `gpu_busy_percent`, `mem_busy_percent`, `mem_info_vram_used/total`, `mem_info_gtt_used/total`, `vcn_busy_percent` (encode / decode, one shared engine), `pp_dpm_sclk/mclk` (clock levels), `uevent` (driver, PCI id + slot), `hwmon/hwmonN/` (temp1..3 edge / junction / mem, power1_average / cap, fan1_input / max, pwm1, freq1/2 sclk / mclk); the model name from `product_name` or `/usr/share/hwdata/pci.ids`. **Per process** the way nvtop does it: the open `/dev/dri/*` files of each process this user can see (`/proc/<pid>/fd`, listed again every 10 s) and their `/proc/<pid>/fdinfo/<fd>` (`drm-client-id`, `drm-pdev`, `drm-memory-vram/gtt`, `drm-engine-gfx/compute/enc/dec` ns); a client counts once, GPU % = engine time between two scans over the wall time. The process scan runs at most every 2 s (at most 256 processes with GPU files, 16 rows per GPU). **NVIDIA**: `nvidia-smi --query-gpu=… --format=csv` and `--query-compute-apps` every 2 s, only while the driver is loaded (`/proc/driver/nvidia/gpus`); no per-process GPU % there. Intel cards (no amdgpu files) are not shown yet.

## Install as a plugin

Needs Node.js 18+. Nothing starts by itself: the page runs when you ask for it, and goes on until you stop it.

| Agent | In a shell | Then type |
|---|---|---|
| Claude Code | `claude plugin install agent-lab --marketplace tarasato/agent-lab` | `/agent-lab:lab start` |
| Codex | `codex plugin marketplace add tarasato/agent-lab`, then `codex plugin add agent-lab@agent-lab` | `$agent-lab:lab start` |
| Hermes | `hermes plugins install tarasato/agent-lab --enable`; restart a Hermes that is running | `/agent-lab start` |

At the prompt of Claude Code it is `/plugin install agent-lab --marketplace tarasato/agent-lab`. Then open <http://localhost:6767>. Sessions that were open before the installation have no hooks yet: start them again.

- `start` takes the options of the server (`start --port 6800`, `start --lan`); `status`, `stop`. In Hermes the command takes no options, because others may type it in a chat.
- **`build`** (once per version) gets the Rust server, and `start` takes it from then on. It downloads the ready-made file for Linux (x64, ARM), macOS (Apple, Intel) or Windows (x64) from the [releases](https://github.com/tarasato/agent-lab/releases) and takes it only when its checksum is the one in this repository (`rust/prebuilt.json`). Where there is none (Alpine, Windows on ARM), or with `build --source`, it is built on your computer, which needs [Rust](https://rustup.rs) and a few minutes. Besides `update` and the daily look for a newer version (below) this is the only thing in Agent Lab that goes to the internet. It uses less memory and also shows Codex, Hermes and the other agents; without it only Claude Code is seen, so Codex and Hermes need it.
- **With a password** start it in a terminal of your own, so that the password does not go through a chat: `AGENT_LAB_PWD='…' node <folder of the plugin>/scripts/lab.mjs start --lan`.
- The built server, your own sounds and the log lie outside of the plugin, in `~/.local/share/agent-lab` (Windows: `%LOCALAPPDATA%\agent-lab`), so an update keeps them.
- **`update`** (`/agent-lab:lab update`) brings it to the newest version: it lets the agent that installed the plugin update it, gets the Rust server of that version and starts the page again with the options it had. A page with a password you start yourself, because the password is not kept. `check` only says whether there is a newer one. By hand: `claude plugin marketplace update agent-lab && claude plugin update agent-lab@agent-lab`, then `build`, `stop`, `start`.
- **The page says when a newer version is out.** For that it reads one public file of this repository on GitHub, once a day, and only in a browser on the computer that runs Agent Lab. It sends nothing about you or your sessions, and installs nothing. *Don't look again* in the message ends it.
- The status line (model, limits, context on the herald boards) is not part of the plugin, because a plugin cannot wrap the one you have: see *Status line*.

## Run

Node.js 18+ (the tests need 20+), no dependencies to install for running it (the compiled page is committed; TypeScript is only needed to change it — see *Working on the page (TypeScript)*).

```bash
npm start          # receive hook events → http://localhost:6767
npm run demo       # demo: replays a synthetic session in a loop, no hooks needed
npm run demo:swarm # phased workflow alongside the world demo
npm run demo:world # demo of three countries: one asleep, messages across the sea
npm run tail       # read the latest project's transcripts (read-only), no hooks needed
node server.mjs --tail <folder under ~/.claude/projects>   # pick the project
node server.mjs --lan  # also viewable from a phone on the LAN (default: 127.0.0.1 only)
node server.mjs --lan --lan-output  # the phone also sees the last line that a background command wrote
node server.mjs --lan --lan-all     # the phone sees all that this machine sees, the thought logs too
node server.mjs --lan --lan-all --pwd <password>  # every browser has to give the password first
npm test           # unit tests (node:test)
npm run dev        # for working on Agent Lab: auto restart + live reload (see Dev mode below)
npm run build:web  # after editing web/: type check + compile to public/*.js and lib/*.mjs (needs npm install)
```

Default port **6767**. Options: `--port <n>` (or `AGENT_LAB_PORT`), `--projects-root <dir>`, `--sounds <dir>` (where [your own sounds](#your-own-sounds) are kept); `--tail` can be combined with hooks; `--no-agents` (Rust server) shows Claude Code only.

### Windows

Both servers run on Windows 10 / 11 without admin rights and without anything to install besides Node (and Rust for `alab`): `npm start` / `npm run tail` / `npm run demo`, or `scripts/alab.sh` from Git Bash (it builds and runs `rust/target/release/agent-lab.exe`; a copy that is still running is renamed `agent-lab.exe.old-<pid>` so the build can replace it, and removed on a later run).

While a browser is connected the server runs **one** long-lived `powershell -NoProfile` with `lib/winsys.ps1` (passed through an environment variable + `-EncodedCommand`, so the execution policy does not apply; it ends 30 s after the last browser leaves, when the server stops, or when the server dies) that prints one JSON line every 2 s:

| Board part | Windows source |
|---|---|
| CPU per core, total, RAM used / total, uptime | the OS directly (Node `os`, Rust `NtQuerySystemInformation` / `GlobalMemoryStatusEx`), every second |
| processes (name, CPU %, RAM), Claude Code and its tool runs tied to agents | `NtQuerySystemInformation` (pid, parent pid, CPU time, working set) through a small C# class (`Add-Type`; CIM `Win32_Process` if that is blocked); command lines of `node` / `claude` and their direct children only, server-side only |
| CPU model, per-core clocks | registry `ProcessorNameString`; `Win32_PerfFormattedData_Counters_ProcessorInformation` (every 10 s) |
| RAM parts (apps / kernel pools / standby cache / free), page file, memory slots | `Win32_PerfRawData_PerfOS_Memory`, `Win32_PageFileUsage`, `Win32_PhysicalMemory` + `Win32_PhysicalMemoryArray` |
| disks (model, NVMe / SATA, drive letters, size, read / write rates and IOPS) | `Win32_PerfRawData_PerfDisk_PhysicalDisk` + `MSFT_PhysicalDisk` |
| network interfaces (Wi-Fi / Ethernet / virtual, link, speed, rates) | .NET `NetworkInterface`; idle virtual adapters (VPN, Wi-Fi Direct, Bluetooth) are left out, virtual ones are not counted in the totals |
| NVIDIA GPU (nvtop) | `nvidia-smi.exe` (PATH or System32), same queries as Linux; compute apps every 6 s |

**n/a on Windows** (the board says so instead of breaking): CPU temperature (needs admin / vendor drivers), load average (Windows has none), Wi-Fi signal strength, zram, per-process GPU use (`nvidia-smi` on WDDM lists compute apps only, with no GPU %), AMD / Intel GPU cards (no sysfs; only NVIDIA through `nvidia-smi`). On a laptop with switchable graphics, polling `nvidia-smi` keeps the NVIDIA GPU awake while a browser is open. Symlink tests are skipped without Developer Mode. The Rust port treats a local time without a zone as UTC on Windows (no `mktime`; transcripts always carry `Z`).

### Tail mode (no hooks)

Reads `~/.claude/projects/<project>/<session>.jsonl`, `<session>/subagents/agent-*.jsonl` and workflow sub-agents in `<session>/subagents/workflows/wf_*/agent-*.jsonl` (+ `.meta.json`) **read-only**, for sessions active in the last 30 minutes. Limitation: transcripts have no "waiting for approval" event, so the raised hand needs hooks.

### When does a sub-agent leave? (workflow runs, restarts)

Sub-agent status is also read from the files Claude Code keeps (read-only), in every mode:

- **Workflow journal** `<session>/subagents/workflows/wf_<run>/journal.jsonl`: an agent with a `result` line is done; one with only `started` is still working.
- **Whole run ended**: `<session>/workflows/wf_<run>.json` exists with a final `status` (e.g. `completed`) → every agent of that run is done. Only the `status` and `workflowName` fields are used. A stopped run can be resumed under the same id while the old file is still there: an agent that writes more than 2 seconds after the file is at work, and the run is running again.
- **Transcript end**: the last record of a finished sub-agent is a tool result with `toolEndsTurn: true` (StructuredOutput / SubagentHandback); plain sub-agents may also end with an `end_turn` reply.
- Still: a sub-agent whose transcript has not grown for 15–20 minutes is closed.

Agents that are already finished when the world first sees them never appear, except on the board of a run that still goes on: it shows every agent of every phase. **After a server restart** (hooks only, or hooks + tail) the server rebuilds the sessions whose main transcript changed in the last 30 minutes (up to 12 countries): the head, every sub-agent that is still running and the boards of the runs that go on, so it no longer shows just an idle head until the next hook. **In hook mode** the server checks the journals of the sessions it knows every 5 s (incremental reads, a few small files), so workflow sub-agents appear and leave even if `SubagentStart` / `SubagentStop` hooks never come for them.

`npm start` stays hooks-only on purpose: adding tail to it would count every tool call twice (once from the hook, once from the transcript). Use `--tail` when hooks are not installed.

### Other coding agents (Rust server)

Besides Claude Code, the Rust server (`scripts/alab.sh`) shows every other coding agent it can find on the machine: one country per session, whose head wears a hat and a badge in the agent's colour and goes by the agent's name. Nothing to set up; an agent that is not installed costs nothing. `--no-agents` turns it off; the Node server and the demos show Claude Code only.

| Agent | Read from | Shows | Not available |
|---|---|---|---|
| Codex (CLI, `exec`, desktop) | `~/.codex/sessions/**/rollout-*.jsonl` (`CODEX_HOME`) | start / end of a turn, tool calls and failures, sub-threads, model, context, output tokens, 5 h / 7 d limits | approvals and the end of an interactive session (both come from Herdr) |
| GitHub Copilot CLI | `~/.copilot/session-state/*/events.jsonl` (`COPILOT_HOME`) | turns, tool calls, approvals, sub-agents, model, output tokens, session end | context size (Copilot does not write it down) |
| Hermes | `state.db` in `%LOCALAPPDATA%\hermes` or `~/.hermes` (`HERMES_HOME`) | turns, tool calls by name, sub-agents, model, output tokens, session end | context size, failed tool calls, command names; approvals come from Herdr |
| any other (Gemini, Cursor, OpenCode, Cline, Amp, Grok, Qwen, …) | [Herdr](https://herdr.dev), when its server runs: `herdr agent list` every 2.5 s | name, folder, working / idle / blocked | tool calls, model, tokens |

- **Codex** uses a green hat and badge and its own name. A `codex exec` run starts working on `task_started` and ends on `task_complete` or `turn_aborted`. Interactive sessions go idle between turns. A Windows working directory appears under its final folder name.
- An agent that has a log **and** sits in a Herdr pane is one character: tied by session id, else by folder or title, else to a session of that kind that is still free. Herdr then only adds what the log lacks (blocked, pane closed). Claude Code sessions are never touched by it.
- Finished sessions leave the map after 2 minutes, quiet ones after 30 (Claude Code's stay, as before).
- Everything is read-only: no hooks, no settings, nothing is typed into a pane. From the logs only tool names, the first word(s) of a command, file base names and the folder name are kept; for Hermes the text columns are not even selected. Hermes' database is only opened while Hermes itself has it open. Herdr pane titles can hold prompt text and are never shown.

#### Adding an agent

- **Known to Herdr:** it already shows up. Give it a name and a colour with one row in `web/shared/agents.mts` (then `npm run build:web`); without one it gets a neutral grey and its own name.
- **Writes a JSONL log per session:** add `rust/src/agents/<name>.rs` with a `Format` (`KIND`, `files()` = where the logs are, `record()` = one record → events such as `session`, `prompt`, `tool_start`, `stop`) and one line in `Roots::sources()`. The watcher does the rest. `copilot.rs` is the shortest example.
- **Anything else** (a database, a socket): implement `Source` (`poll()` → events), like `hermes.rs`.
- Tool names go through `tool_of()`, which also builds the safe summary: never put text, arguments or paths in an event. Test it in `rust/tests/agents.rs` with an invented log.

### Big teams, many sessions

- **Scale:** up to 12 countries × 120 agents each. Building the whole world for 12 swarm-sized sessions takes a few milliseconds (a test keeps it under 50 ms).
- **Drawing:** each country's static city (lawns, roads, lots, buildings) is drawn once, in daylight, into its own offscreen canvas (transparent outside the city's organic footprint; evening and night, with lamps and lit windows, are baked into a cached copy per step of the light), at most 2048 px a side (a bigger city is drawn scaled down), and rebuilt only when that country's layout or repo list changes. The world map (land, beaches, borders; 1 px per terrain cell, at most 260k cells) is built once per world layout and repainted only when a country falls asleep / wakes up or its sky moves a step; the sea is drawn procedurally from world position + time. Each frame draws only the countries, buildings and agents inside the camera view.
- **Off screen:** countries outside the view update their crowd 4 times a second instead of every frame; sleeping countries do no path-finding at all. Path-finding (A*) runs per country on its own small grid with reused buffers, never across the world.
- **Messengers** are capped at 12 in flight (older ones are skipped).
- **Labels:** each country picks its own label detail (`labelPolicy`): name tags get shorter, or disappear when zoomed out, except for agents that wait for approval or just failed.
- Workflow meta is read from `~/.claude/projects/<project>/<session>/subagents/workflows/wf_<run>/agent-<id>.meta.json` (`description`, `agentType`, `workflowPhase`), next to the plain `<session>/subagents/agent-<id>.meta.json`. Only the short task description, agent type and phase name are shown, through the same redaction as everything else.

### Dev mode: auto restart + live reload

For working on Agent Lab itself (e.g. an AI editing Agent Lab while you watch):

```bash
npm run dev            # like npm start, plus auto restart + live reload
npm run dev:demo       # the same with the demo (dev:swarm for the big workflow demo)
npm run dev -- --port 6831 --tail   # any server option passes through
```

`scripts/dev.mjs` is a small supervisor (no dependencies, `fs.watch` + `child_process.fork`) that runs `server.mjs --dev` and watches the repo:

| You save | What happens |
|---|---|
| `server.mjs`, `lib/**`, `hooks/**` | the server restarts; the state (sessions, countries, repos, links, agents, workflow phases / groups, the event log) is handed to the new server **in memory over IPC** — never written to disk — so open pages carry on where they were |
| `public/*.css` | open pages swap the stylesheet in place (no reload) |
| `public/**` (other), shared `lib/*.mjs` | open pages reload and keep the UI state: focused session, panel hidden / shown, guide open, collapsed phase groups, expanded rows, panel scroll, the world camera (position, zoom, manual / auto) |
| `web/src/*.ts`, `web/shared/*.mts` | `tsc --watch` re-emits `public/*.js` / `lib/*.mjs` (rows above take over); type errors are printed as `[web] check: …` but never block the reload (`--no-web` turns this off) |
| tests, docs, `*.md`, editor temp / swap files | nothing |

With `--tail` the transcript read positions go along with the state, so the new server carries on from where the old one stopped (no backlog replayed on top, nothing counted twice). The demo (`dev:demo`, `dev:swarm`) is not handed over: it simply starts its scenario again.

- Saves are debounced (150 ms quiet, at most 1 s) into one batch → one restart and/or one reload; pages also reload at most once per 2 s. A formatter or `git checkout` touching many files gives one reload, not a storm.
- If the new server crashes (syntax error, port in use) the supervisor prints the error and waits for the next save — no restart loop. The last handed-over state is kept, so fixing the error brings the world back as it was.
- Ctrl+C stops both. If the supervisor dies, the server exits too (it does not hold the port).
- Pure logic (change classification, debounce, crash policy, reload gating, UI-state encoding) lives in `lib/live.mjs` with tests in `test/live.test.mjs`.

### Working on the page (TypeScript)

The browser code is TypeScript (strict), compiled by `tsc` (the only devDependency: `npm install` once) to the plain ES modules the servers have always served — no bundler, no framework, no runtime change:

| Source (edit this) | Compiled to (committed, served) | |
|---|---|---|
| `web/src/*.ts` | `public/*.js` | the page: app, world renderer (city), art, btop, thought log, i18n |
| `web/shared/*.mts` | `lib/*.mjs` | modules shared with the Node server and the tests (reducer, mapping, redaction, city / world layout, …): the `SHARED` list both servers serve |
| `web/shared/types.d.mts` | — | wire types: snapshot / events / sessions / agents / links, btop samples, thought-log pages |

- `npm run build:web` type checks (`tsconfig.json`) and emits (`web/tsconfig.shared.json`, `web/tsconfig.web.json`); `npm run check:web` / `npx tsc --noEmit` only checks; `npm run dev` (or `npm run dev:web` alone) rebuilds on save.
- The compiled files are committed so `npm start`, the Rust server and `npm test` work from a plain clone with no build step. `test/web-build.test.mjs` fails when they are stale (when TypeScript is installed) — run `npm run build:web` and commit both.
- Never edit `public/*.js` or the shared `lib/*.mjs` by hand; the server-only `lib/*.mjs` (transcript, workflow, sysmon, thoughts, repos, xsession, meta, demo) stay plain JavaScript.

**Server restarts in every mode.** Each server process sends a `boot` id with its snapshot. When the page reconnects to a *restarted* server that came back empty (nothing to backfill from recent transcripts yet, or a dev crash), it does not blank the world: it keeps the last known world on screen, dimmed, with a *Rebuilding* pill and banner, until the new server has seen a session again (or 60 s pass). While the connection is down the page shows *Reconnecting to the Agent Lab server…* and the rack beacon blinks red. `npm start` itself is unchanged (no watching, no restarts); its snapshot only gains the `boot` field.

## Install the hooks (live view of every event)

Not needed with the [plugin](#install-as-a-plugin), which brings its own. Whoever has both gets each event once.

```bash
node scripts/install-hooks.mjs --dry-run   # show what would be added (changes nothing)
node scripts/install-hooks.mjs --apply     # back up settings.json (settings.json.bak-agent-lab-<time>), then merge
node scripts/install-hooks.mjs uninstall   # back up, then remove only the Agent Lab hooks
```

- The hooks are **merged** into the user settings of Claude Code (`settings.json`): existing hooks, permissions and other keys are kept. An invalid JSON file is never touched.
- Existing installations need the updated hook list for Claude Code API failure alerts.
- Hooks added: `PreToolUse` `PostToolUse` `PostToolUseFailure` `PermissionRequest` `Notification` `UserPromptSubmit` `Stop` `StopFailure` `SubagentStart` `SubagentStop` `PreCompact` `SessionStart` `SessionEnd`.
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

- **`--pwd <password>`** (or `AGENT_LAB_PWD`, which keeps it out of the process list and the shell history): a browser gets a login page and nothing else until it gave the password, on this machine too. It is asked again after the browser was closed and after a restart of the server; five wrong ones in a minute make that address wait. Hook posts from this machine need none. The page is plain HTTP: over the internet, put HTTPS in front of it (a reverse proxy, a tunnel or a VPN), or the password can be read on the way.
- Nothing leaves the machine: the server listens on `127.0.0.1` only (unless `--lan`) and makes no outbound calls.
- `POST /hook` and `POST /statusline` are accepted only from this machine and refused for browser requests (an `Origin` header or a non-JSON content type), so other web pages cannot inject events.
- **No message text on the live stream, in the event log, cards or tooltips.** Tool inputs are reduced to short summaries: file name (no path), the first word(s) of a command (e.g. `git push`), the host of a URL, the MCP tool name. Prompts and messages are never shown there — only where they came from (Telegram / terminal).
- **Background work** shows the description that the agent gave the command (redacted, at most as long as an agent's name), or the first word(s) of the command when it has none. Of the output only the progress numbers, the time of the last line and, when there are no numbers, that line itself leave the server. The line is redacted like the thought log, cut to 120 letters and has `~` instead of a home folder. It goes only to a browser on this machine (by a loopback address, or by the machine's own LAN address); other devices get everything else, unless the server runs with `--lan-output` or `--lan-all`. The command itself, its script file and the end of its output are never streamed: they are read when someone opens the job (`GET /api/job/<session>/<job>`), redacted the same way, for a loopback browser like the thought log or with `--lan-all`.
- **The thought log is the only place message text appears, and it is local-only.** `GET /api/agent/<sid>/<aid>/thoughts` reads the transcript on demand (at most 2 MB scanned, 64 KB per answer, 5 requests / s), answers only a loopback socket on an allowed host (LAN devices get 403 even with `--lan`; only `--lan-all` opens it to every device that asks for this machine by an IP address, or by any name with `--pwd`, so use that in a network where you trust everybody), sends `Cache-Control: no-store` and no CORS headers, and every text passes through redaction and a 2000-character cap. It is never put on the SSE stream, in snapshots, in the dev hand-over or in the state; system reminders and meta records are dropped. **One call in full** (`GET /api/agent/<sid>/<aid>/call?line=…&id=…`) is as private and read only when someone opens it: what the tool was given and its answer, so also the text of files that it read or wrote. It is redacted the same way, a value with the name of a secret is never shown, and of a long text only 16,000 characters are sent. Redaction knows the usual forms of secrets, not every one.
- **Repos:** repo events carry only the folder name, the branch and a hashed key (`sha1(root)`, 12 hex). Absolute paths stay in server memory; the hook's file paths are used for the lookup and never stored in events.
- **Cross-session messages** carry session ids / names only (who sent to whom, and when), never the body.
- Everything passes through the redaction filter (`lib/redact.mjs`): `sk-…` `eyJ…` (JWT) `sb_…` `sbp_…` `ghp_…` `github_pat_…` `xox…` `AKIA…` `AIza…` `password=` `token=` `api_key=` `Authorization: Bearer …`, credentials in URLs, private keys and long key-like strings. Redaction runs inside the hook (raw input never leaves the hook process) and again in the server.
- **The map** (`/api/map`): a page that this server gave to a browser on the same machine, or on any device with `--lan-all`, may write what is chosen for the map and the state of the wild islanders, two files below `sounds/` of at most 512 KB each. The names of favourite islands are in it.
- **Your own sounds** are all else that the page can change on the server: audio files and `preset.json` below `sounds/`, under names without a path, and only from a page that this server gave to a browser on the same machine. Everybody who can open the page can hear them. What another device changes stays in its own browser (IndexedDB).
- Tail mode opens transcripts read-only and never writes under `~/.claude`.
- Mind screenshots you share: country names, repo folders / branches, sub-agent task names, descriptions of background commands and file names can reveal what you are working on.

## Layout

```
server.mjs                  HTTP + SSE (no dependencies): hook / tail / demo modes, the thought-log route
hooks/agent-lab-hook.mjs    Claude Code hook → posts event summaries to the server
web/src/*.ts                TypeScript source of public/*.js (the page)
web/shared/*.mts            TypeScript source of the shared lib/*.mjs below (+ types.d.mts: wire types)
lib/mapping.mjs             events → stations / animations, tool-input summaries, trigger tables
lib/redact.mjs              secret redaction
lib/state.mjs               reducer shared by the server and the browser (sessions, countries, repos, links)
lib/transcript.mjs          transcript JSONL reader (tail mode)
lib/sessmode.mjs            ultracode / permission mode / workflow size / token rate from the session's files (statusline-tee, Node only)
lib/startmode.mjs           the permission mode a claude process started with: command line, settings (statusline-tee, Node only)
lib/tokrate.mjs             tokens per second of the latest finished reply in a transcript (server, statusline-tee)
lib/statusline.mjs          herald board content (one board per country) (status line, repo rows, agent count, phases) and each country's own status (countryStatus)
lib/world.mjs               countries (order, colours, flags, sleeping), radial packing around the Datacenter, harbours, the Datacenter island + the line from every country to its port
lib/board.mjs               the mainboard layout (board units) and where it lies on the Datacenter island (shared by the world and the full view)
lib/city.mjs                one country's city: the seeded plan (districts, lots, roads, river, bridges, amenities), repo districts, quarters, weighted A* walk grid, camera, hit-testing
lib/repos.mjs               repo / submodule / worktree + branch lookup (server only, cached)
lib/xsession.mjs            cross-session messages: session index, resolver, incremental scanner (server only)
lib/thoughts.mjs            the local-only thought log reader (server only)
lib/layout.mjs              label detail (labelPolicy) and older layout helpers
lib/groups.mjs              groups of sub-agents (workflow phase / burst of parallel spawns)
lib/meta.mjs                sub-agent meta lookup (plain and workflow sub-agents)
lib/bgtasks.mjs             background commands: start, end and progress, from the transcripts and output files (server only)
lib/sound-files.mjs         the user's own sounds: one folder per preset (server only)
lib/workflow.mjs            sub-agent liveness from files: workflow journal / run status / transcript end, restart backfill
lib/ambience.mjs            status line → city ambience (fog, runes, vault, rings, hour of the day, golems, carts)
lib/legend.mjs              Guide data (built from the mapping tables)
lib/demo.mjs                synthetic demo sessions (classic, swarm, world)
lib/agents.mjs              the other coding agents: name + colour per kind
rust/src/agents/            the other coding agents: Codex, Copilot, Hermes, Herdr (Rust server only)
public/                     web page (compiled from web/src): pixel art drawn in code (no image assets); city.js = the world renderer,
                            city-art.js + art.js = the art, magic.js = the light of a push and the magic circle,
                            weather.js = rain, snow, fog …, skins.js = the board colours, choices.js = what the viewer chose for the map,
                            btop.js = the mainboard renderer (in the world + full view),
                            thoughts.js = the thought-log panel, sounds.js = the alerts and the sound menu,
                            presets.js + zip.js = the user's own sounds, ambient.js = the ambient sound, calls.js = the
                            sounds of the tool calls, machines.js = the old machines at a computer node,
                            layer.js = what ambient.js and calls.js share,
                            i18n.js = all UI strings
scripts/install-hooks.mjs   install / remove the hooks
scripts/release.mjs         the Rust server for five systems, built on one Linux machine, for a GitHub release
scripts/lab.mjs             start / stop / build in the background, for the plugin (skills/lab, __init__.py for Hermes)
scripts/statusline-tee.mjs  (optional) forward the status line JSON to the herald board
test/                       unit tests
```

---

## ภาษาไทย (สรุป)

Agent Lab แสดงการทำงานของ Claude Code เป็นโลกพิกเซลอาร์ตแบบสด: หนึ่ง session = หนึ่งประเทศ (เกาะลอยฟ้า สูงสุด 12 ประเทศ) · แต่ละเมืองมีผังของตัวเองสุ่มจาก session (ถนนโค้ง วงแหวน วงเวียน แม่น้ำ + สะพาน ตลาด วิหาร สวน โรงไฟฟ้า ท่าเรือ + ประภาคาร ลานจอด ไร่นา) เอเจนต์เดินบนถนน · เมืองไม่มีกำแพงและไม่เป็นกรอบสี่เหลี่ยม: ปูพื้นเฉพาะรอบย่านและถนน ขอบไม่เรียบ มีทุ่งหญ้าแทรก · ทุกประเทศมีกระดานผู้ประกาศของตัวเองเหนือเกาะ (ข้อมูลเดียวกับ status line ของ session นั้น + เอเจนต์ทำงาน / ว่าง / ทั้งหมด + เฟส) พับเป็นป้ายย่อได้ด้วยปุ่มลูกศร (จำแยกต่อประเทศ บนมือถือพับไว้ก่อน) · ศูนย์ข้อมูล (Datacenter) มีแห่งเดียวบนเกาะของตัวเองตรงกลางโลกพอดี (ประเทศเรียงล้อมรอบ) = เครื่องนี้ เชื่อมทุกประเทศด้วยสายเลย์จากเสาอัปลิงก์ (พัลส์ = เอเจนต์ที่ทำงานจริง เร็วตาม CPU) · ตัวเกาะศูนย์ข้อมูลคือเมนบอร์ดของเครื่องนี้ แสดงสดบนแผนที่เลย: ซ็อกเก็ต CPU หนึ่ง die ต่อคอร์ VRM สล็อต RAM + swap ไดรฟ์ M.2 ชิป NIC GPU ในสล็อต PCIe และขั้วต่อขยายหนึ่งช่องต่อประเทศ ที่สายเลย์ของประเทศนั้นเสียบอยู่ · ซูมออกเห็นชิ้นส่วนและไฟ ซูมเข้าเห็นทุกตัวเลข · แตะเกาะ เสาอัปลิงก์ หรือกด B เพื่อบินไปที่บอร์ด แล้วแตะชิ้นส่วนเพื่อดูตัวเลข แตะขั้วต่อเพื่อบินไปประเทศนั้น แตะชิป PCH เพื่อเปิดรายการ process (แผงเล็กมี ✕) แตะการ์ด GPU เพื่อเปิด nvtop (กราฟ GPU % / VRAM % อุณหภูมิ พลังงาน พัดลม สัญญาณนาฬิกา encode / decode และรายการ process ที่ใช้ GPU: pid ชื่อ VRAM GPU %) แตะ FULL VIEW (หรือกด B อีกครั้ง) เพื่อดูบอร์ดเต็มจอพร้อมรายการเอเจนต์ / process · บนมือถือบอร์ดเต็มจอเรียงใหม่แนวตั้งและเลื่อนด้วยนิ้ว · ลากกระดานผู้ประกาศที่กางอยู่เพื่อย้ายได้ (จำแยกต่อประเทศ ดับเบิลคลิก / แตะสองครั้งที่หัวกระดานเพื่อวางกลับ) · ทุกหน้าต่างที่เปิดมีปุ่ม ✕ ปิดได้ทั้งเมาส์และนิ้ว · คู่มือ (Guide) อ่านเป็นภาษาไทยได้ · บ้านทุกหลังมีป้ายบอกว่าใช้ทำอะไร (Read / Edit / Run / Test / …) มีเอเจนต์ทำงานอยู่ = ป้ายและขอบที่ดินสว่างตามสีของงาน เรียกเครื่องมือ = ป้ายกระพริบ · กลางวัน → พระอาทิตย์ตก → กลางคืนเปิดไฟ ตามอายุของ session · เอเจนต์หลักสวมหมวกแหลม, sub-agent ผุดขึ้นจากวงเวทแล้วไปทำงานในย่านตามเครื่องมือที่ใช้ · ตอน push / deploy ลานจอดชาร์จแสง สำเร็จแล้วยิงลำแสงขึ้นฟ้า · repo อื่นที่แตะ = ย่าน `folder · branch` · ข้อความข้าม session = เรือเหาะส่งสาร (ไม่แสดงเนื้อหา) · งานที่รันเบื้องหลัง (เทสต์ยาว ๆ build ตัวเฝ้า) มีแถบบอกว่าไปถึงไหนและรันมานานเท่าไร ทั้งในแผงด้านข้าง บนโหนด เหนือบ้านที่งานรันอยู่ และบนกระดานผู้ประกาศ (ใช้ตัวเลขที่โปรแกรมพิมพ์เองเท่านั้น ไม่เดา) · session ที่จบ / เงียบ 10 นาที = ประเทศหลับ · แตะเอเจนต์เพื่อดู thought log (อ่านได้เฉพาะเครื่องนี้ (localhost) ซ่อนความลับก่อนแสดง ไม่ส่งผ่าน LAN หรือ live stream) · รัน `npm start` (hook) / `npm run demo` / `npm run demo:world` / `npm run tail` แล้วเปิด http://localhost:6767 · แก้โค้ดเอง: `npm run dev` (หน้าเว็บเขียนด้วย TypeScript ใน `web/` → `npm install` ครั้งเดียว แล้ว `npm run build:web` คอมไพล์เป็น `public/*.js` + `lib/*.mjs` ที่ commit ไว้) · ติดตั้ง hook ด้วย `node scripts/install-hooks.mjs --dry-run` แล้ว `--apply` · Windows: ใช้ได้ทั้ง Node และ Rust (`alab` ใน Git Bash) ไม่ต้องใช้สิทธิ์ admin · บอร์ด Datacenter เติมข้อมูลด้วย PowerShell ตัวเดียวที่รันค้างไว้ระหว่างเปิดเบราว์เซอร์ (process + agent, ดิสก์, เน็ต, RAM, สล็อต RAM, nvidia-smi) · ที่ไม่มีบน Windows: อุณหภูมิ CPU, load average, สัญญาณ Wi-Fi, GPU ราย process · โหมด permission ทุกค่าขึ้นบนกระดาน (bypass = BYPASS สีแดง) · ข้อมูลไม่ออกนอกเครื่อง · event / feed / การ์ด / tooltip ไม่มีเนื้อหาข้อความ · repo ส่งแค่ชื่อโฟลเดอร์ + branch + key ที่ hash แล้ว

License: MIT
