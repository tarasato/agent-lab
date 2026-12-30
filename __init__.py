"""Agent Lab in Hermes Agent: the command /agent-lab. No other agent reads this file.

The server finds the sessions of Hermes by itself (the Rust one, see `build`), so there are no hooks here. The command takes no options of the
server: in a chat others may type it too, and --lan would open the page to them."""
import os
import shutil
import subprocess

TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "scripts", "lab.mjs")
HELP = """/agent-lab start: start the page on this computer, http://localhost:6767
/agent-lab stop: stop the one that was started here
/agent-lab status: whether it runs, and with which server
A newer version: hermes plugins check-updates, in a terminal: node "%s" update
The server that sees Hermes is not there at first. Get it once, in a terminal: node "%s" build""" % (TOOL, TOOL)


def run(typed="", **_):
    word = (typed or "").strip().lower() or "status"
    if word not in ("start", "stop", "status"):
        return HELP
    node = shutil.which("node")
    if not node:
        return "Agent Lab needs Node.js 18 or newer."
    try:
        done = subprocess.run([node, TOOL, word], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return "Agent Lab did not answer."
    return (done.stdout + done.stderr).strip() or "Done."


def register(ctx):
    ctx.register_command("agent-lab", run, description="The page that shows what your agents are doing", args_hint="start | stop | status")
