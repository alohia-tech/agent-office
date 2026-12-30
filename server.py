"""
server.py - starts everything with one command:  python server.py

It does two jobs:
  1. Runs one background "worker" thread per agent. Each worker checks the
     board every second, picks up its next queued task, and asks its agent
     to write a draft.
  2. Runs a small web server (FastAPI) that serves the dashboard page and the
     JSON endpoints the page talks to.

Then open http://127.0.0.1:8000 in your browser.
"""

import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import board
import tools
from agents import AGENTS, EFFORT, MODEL, PROVIDER, active_model, demo_mode_on, run_agent

STATIC_DIR = Path(__file__).with_name("static")
POLL_SECONDS = 1.0

# Agents you paused from the page. A paused agent finishes its current task
# but doesn't pick up new ones. (Kept in memory: a restart un-pauses everyone.)
PAUSED = set()


# ---------------------------------------------------------------------------
# Agent workers
# ---------------------------------------------------------------------------

def worker_loop(agent_key, stop_event):
    """Forever: grab the next task for this agent, do it, save the draft."""
    while not stop_event.is_set():
        task = None if agent_key in PAUSED else board.claim_next_task(agent_key)
        if task is None:
            stop_event.wait(POLL_SECONDS)  # nothing to do (or paused), nap for a second
            continue
        print(f"[{agent_key}] working on task #{task['id']}")
        try:
            draft, tokens_in, tokens_out = run_agent(agent_key, task["input"])
            board.save_draft(task["id"], draft, tokens_in, tokens_out)
            print(f"[{agent_key}] draft ready for task #{task['id']}")
        except Exception as exc:  # keep the worker alive whatever happens
            board.mark_error(task["id"], f"{type(exc).__name__}: {exc}")
            print(f"[{agent_key}] task #{task['id']} failed: {exc}")


def run_tools_in_background(task):
    """After you approve, hand the task to any tools you switched on (Gmail, n8n)."""
    def job():
        for entry in tools.run_after_approval(task):
            board.add_tool_log(task["id"], entry)
            print(f"[tools] task #{task['id']}: {entry['tool']} -> {entry['result']}")
    threading.Thread(target=job, daemon=True).start()


@asynccontextmanager
async def lifespan(app):
    # Runs once when the server starts, and again (after "yield") when it stops.
    board.init_db()
    # If the server stopped mid-task last time, put those tasks back in the queue.
    for t in board.tasks_with_status("working"):
        board.add_task(t["agent"], t["input"], t["email"])
        board.mark_error(t["id"], "Server restarted while working; re-queued as a new task.")

    stop_event = threading.Event()
    for key in AGENTS:
        threading.Thread(target=worker_loop, args=(key, stop_event), daemon=True).start()
    mode = "DEMO (fake replies)" if demo_mode_on() else f"LIVE ({PROVIDER}: {active_model()})"
    print(f"Agent office started in {mode} mode with {len(AGENTS)} agents.")
    for t in tools.status():
        print(f"  tool {t['name']}: {t['mode']} - {t['detail']}")
    yield
    stop_event.set()


app = FastAPI(title="Agent Office", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


# ---------------------------------------------------------------------------
# Reading the board
# ---------------------------------------------------------------------------

@app.get("/")
def home():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/board")
def get_board():
    """Everything the page needs in one call: desks, counters, tasks, usage, tools."""
    tasks = board.list_tasks(limit=100)
    usage = board.usage_totals()

    desks = []
    for key, info in AGENTS.items():
        mine = [t for t in tasks if t["agent"] == key]
        working = [t for t in mine if t["status"] == "working"]
        drafts = [t for t in mine if t["status"] == "draft_ready"]
        queued = [t for t in mine if t["status"] == "queued"]
        # Desk status: working beats draft_ready beats idle.
        if working:
            status, bubble = "working", "Working on: " + working[0]["input"][:60]
        elif drafts:
            status, bubble = "draft_ready", f"{len(drafts)} draft(s) waiting for you"
        elif key in PAUSED:
            status, bubble = "idle", "Paused by you"
        else:
            status, bubble = "idle", "Nothing to do, watching the film"
        u = usage.get(key, {})
        desks.append({
            "key": key,
            "name": info["name"],
            "team": info["team"],
            "status": status,
            "bubble": bubble,
            "queued": len(queued),
            "paused": key in PAUSED,
            "tokens": (u.get("input_tokens") or 0) + (u.get("output_tokens") or 0),
        })

    return {
        "mode": "demo" if demo_mode_on() else "live",
        "model": active_model(),
        "counts": {
            "agents": len(AGENTS),
            "working": sum(d["status"] == "working" for d in desks),
            "idle": sum(d["status"] == "idle" for d in desks),
            "drafts": len(board.tasks_with_status("draft_ready")),
        },
        "desks": desks,
        "tasks": tasks,
        "usage": usage,
        "tools": tools.status(),
    }


# ---------------------------------------------------------------------------
# Giving work
# ---------------------------------------------------------------------------

class NewTask(BaseModel):
    agent: str
    input: str
    email: Optional[str] = None  # customer's address, for Support replies


@app.post("/api/tasks")
def create_task(body: NewTask):
    if body.agent not in AGENTS:
        raise HTTPException(400, f"Unknown agent '{body.agent}'. Use one of: {', '.join(AGENTS)}")
    text = body.input.strip()
    if not text:
        raise HTTPException(400, "Task text is empty.")
    email = (body.email or "").strip() or None
    if email and ("@" not in email or " " in email):
        raise HTTPException(400, "That email address doesn't look right.")
    task_id = board.add_task(body.agent, text, email)
    return {"id": task_id, "status": "queued"}


# ---------------------------------------------------------------------------
# Reviewing drafts (the Approvals tab)
# ---------------------------------------------------------------------------

class Edit(BaseModel):
    output: str


@app.put("/api/tasks/{task_id}/draft")
def edit_task_draft(task_id: int, body: Edit):
    if not body.output.strip():
        raise HTTPException(400, "The draft can't be empty.")
    if not board.edit_draft(task_id, body.output):
        raise HTTPException(404, "No draft waiting with that id.")
    return {"id": task_id, "status": "draft_ready", "edited": True}


@app.post("/api/tasks/{task_id}/approve")
def approve_task(task_id: int):
    task = board.approve(task_id)
    if task is None:
        raise HTTPException(404, "No draft waiting with that id.")
    run_tools_in_background(task)  # does nothing unless you switched a tool on
    return {"id": task_id, "status": "approved"}


class Rejection(BaseModel):
    reason: str = ""
    redo: bool = False  # True = give the task back to the agent with your feedback


@app.post("/api/tasks/{task_id}/reject")
def reject_task(task_id: int, body: Rejection):
    task = board.get_task(task_id)
    reason = body.reason.strip() or "No reason given"
    if task is None or not board.reject(task_id, reason):
        raise HTTPException(404, "No draft waiting with that id.")
    new_id = None
    if body.redo:
        # The agent sees its old draft and your feedback, and tries again.
        retry_text = (
            f"{task['input']}\n\n"
            f"Feedback on your last draft: {reason}\n\n"
            f"Your last draft was:\n{task['output']}"
        )
        new_id = board.add_task(task["agent"], retry_text, task["email"])
    return {"id": task_id, "status": "rejected", "redo_task_id": new_id}


# ---------------------------------------------------------------------------
# Pausing agents
# ---------------------------------------------------------------------------

@app.post("/api/agents/{agent_key}/pause")
def pause_agent(agent_key: str):
    if agent_key not in AGENTS:
        raise HTTPException(404, "No such agent.")
    PAUSED.add(agent_key)
    return {"agent": agent_key, "paused": True}


@app.post("/api/agents/{agent_key}/resume")
def resume_agent(agent_key: str):
    if agent_key not in AGENTS:
        raise HTTPException(404, "No such agent.")
    PAUSED.discard(agent_key)
    return {"agent": agent_key, "paused": False}


if __name__ == "__main__":
    port = int(os.getenv("PORT", "8000"))
    # 127.0.0.1 means only your own computer can open the page.
    uvicorn.run(app, host="127.0.0.1", port=port)
