"""
tools/ - what happens AFTER you approve a draft.

Agents never use these tools on their own. A tool only runs when you press
Approve, and only if you switched it on with an environment variable.
Every tool is OFF by default.

Each tool module has:
    NAME            short name shown on the page
    mode()          "off", "stub" or a real mode
    describe()      one line about its current setup
    handle(task)    do the work for one approved task; returns a short
                    result string, or None if the task doesn't apply

"stub" mode is a dry run: the tool writes down what it WOULD do and
contacts nothing. Use it to check your setup safely.

To add a tool (Slack, WhatsApp...), copy n8n_tool.py, change it, and add it
to TOOLS below.
"""

import time

from . import gmail_tool, n8n_tool

TOOLS = [gmail_tool, n8n_tool]


def status():
    """How every tool is set up right now, for the page and the start-up log."""
    return [{"name": t.NAME, "mode": t.mode(), "detail": t.describe()} for t in TOOLS]


def run_after_approval(task):
    """Give an approved task to each tool that is on. Returns log entries."""
    log = []
    for t in TOOLS:
        if t.mode() == "off":
            continue
        try:
            result = t.handle(task)
            if result is None:
                continue  # this tool doesn't apply to this task
            ok = True
        except Exception as exc:  # a broken tool must never break approving
            result, ok = f"failed: {type(exc).__name__}: {exc}", False
        log.append({"tool": t.NAME, "mode": t.mode(), "ok": ok, "result": result, "at": time.time()})
    return log
