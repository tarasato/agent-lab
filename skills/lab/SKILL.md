---
name: lab
description: Start or stop Agent Lab, the page in the browser that shows live what the coding agents on this computer are doing, say whether it runs, get its faster server, or update it. Use when the user asks to open, start, stop, check, build or update Agent Lab.
argument-hint: start | stop | status | build | check | update
allowed-tools: Bash(node:*)
---
Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/lab.mjs"` with the words the user gave ($ARGUMENTS), or `start` when there are none, and tell the user in one or two lines what it printed, with the address. The script is `../../scripts/lab.mjs` from the folder of this file.

Run it outside the sandbox if there is one: the page has to go on after this session, and other sessions post to it.

- `start` takes the options of the server, such as `--port 6800`. Without options only this computer can open the page. Add `--lan` (other devices see the page) or `--lan-all` (they read the thought logs and the scripts of background jobs too) only when the user asks for exactly that, and say what it opens.
- A password (`--pwd`) should not go through this chat. Give the user the command to run in a terminal of their own instead: `AGENT_LAB_PWD='…' node <the script> start --lan`.
- `build` gets the Rust server: it downloads the ready-made one of this version from the GitHub release (about 3 MB, checked against the checksum in the repository). Where there is none it builds it here, which needs Rust (`cargo`) and takes a few minutes, so run it in the background. That server uses less memory and also shows Codex, Hermes and other agents; the Node server, which is always there, shows Claude Code only. After a build: `stop`, then `start`.
- `stop` stops only a server that this script started.
- `check` says whether there is a newer version. `update` installs it, gets its server and starts the page again as it was, which closes it for some seconds: only when the user asks for it. Pass on what it says has to be done after it.
