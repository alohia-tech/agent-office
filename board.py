"""
board.py - the shared task board.

Every agent reads and writes the same SQLite table. Think of it as a
whiteboard in the office:

    queued -> working -> draft_ready -> approved   (you said yes)
                                     -> rejected   (you said no, with a reason)
              (or "error" if the agent call failed)

SQLite is just a file (office.db) next to this script. No server to install.
"""

import json
import sqlite3
import time
from pathlib import Path

DB_PATH = Path(__file__).with_name("office.db")

STATUSES = ("queued", "working", "draft_ready", "approved", "rejected", "error")

# Columns added after step 1. init_db() adds any that an older office.db lacks,
# so you never have to delete your database when you upgrade.
EXTRA_COLUMNS = {
    "email": "TEXT",            # optional: who a Support reply is for (used by the Gmail tool)
    "review_note": "TEXT",      # your reason when you reject a draft
    "reviewed_at": "REAL",      # when you approved or rejected it
    "edited": "INTEGER DEFAULT 0",  # 1 if you changed the draft before approving
    "input_tokens": "INTEGER DEFAULT 0",   # usage tracking (0 in demo mode)
    "output_tokens": "INTEGER DEFAULT 0",
    "tool_log": "TEXT",         # JSON list of what the tools did after approval
}


def _connect():
    # A fresh connection per call keeps things simple and thread-safe:
    # the web server and the agent threads each open their own.
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row  # rows behave like dicts
    return conn


def _row(r):
    """Turn a database row into a dict, decoding the tool log."""
    if r is None:
        return None
    d = dict(r)
    d["tool_log"] = json.loads(d["tool_log"]) if d.get("tool_log") else []
    return d


def init_db():
    """Create the tasks table the first time, and add any newer columns."""
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                agent        TEXT NOT NULL,          -- which agent owns it: support, content, researcher
                input        TEXT NOT NULL,          -- what you asked for
                status       TEXT NOT NULL DEFAULT 'queued',
                output       TEXT,                   -- the agent's draft (or the error message)
                created_at   REAL NOT NULL,          -- unix timestamps (seconds)
                started_at   REAL,
                finished_at  REAL,
                approved_at  REAL
            )
            """
        )
        existing = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)")}
        for name, kind in EXTRA_COLUMNS.items():
            if name not in existing:
                conn.execute(f"ALTER TABLE tasks ADD COLUMN {name} {kind}")
        # Step 1 called approved tasks "done". Rename them.
        conn.execute("UPDATE tasks SET status = 'approved' WHERE status = 'done'")


def add_task(agent, text, email=None):
    """Put a new task on the board. Returns its id."""
    with _connect() as conn:
        cur = conn.execute(
            "INSERT INTO tasks (agent, input, email, status, created_at) VALUES (?, ?, ?, 'queued', ?)",
            (agent, text, email, time.time()),
        )
        return cur.lastrowid


def get_task(task_id):
    with _connect() as conn:
        return _row(conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())


def claim_next_task(agent):
    """
    Give the agent its oldest queued task and mark it 'working'.
    Returns the task as a dict, or None if there's nothing to do.

    Each agent has exactly one worker thread, so two workers never
    fight over the same task. (When you scale up later, this is the
    place to add proper locking.)
    """
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM tasks WHERE agent = ? AND status = 'queued' ORDER BY id LIMIT 1",
            (agent,),
        ).fetchone()
        if row is None:
            return None
        conn.execute(
            "UPDATE tasks SET status = 'working', started_at = ? WHERE id = ?",
            (time.time(), row["id"]),
        )
        return _row(row)


def save_draft(task_id, output, input_tokens=0, output_tokens=0):
    """The agent finished: store its draft and wait for your review."""
    with _connect() as conn:
        conn.execute(
            """UPDATE tasks SET status = 'draft_ready', output = ?, finished_at = ?,
               input_tokens = ?, output_tokens = ? WHERE id = ?""",
            (output, time.time(), input_tokens, output_tokens, task_id),
        )


def mark_error(task_id, message):
    """Something went wrong (bad key, no internet...). Keep the reason."""
    with _connect() as conn:
        conn.execute(
            "UPDATE tasks SET status = 'error', output = ?, finished_at = ? WHERE id = ?",
            (message, time.time(), task_id),
        )


def edit_draft(task_id, new_text):
    """You changed the draft's wording before approving. Returns True if it worked."""
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE tasks SET output = ?, edited = 1 WHERE id = ? AND status = 'draft_ready'",
            (new_text, task_id),
        )
        return cur.rowcount == 1


def approve(task_id):
    """You said yes to a draft. Returns the approved task, or None if it wasn't waiting."""
    now = time.time()
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE tasks SET status = 'approved', approved_at = ?, reviewed_at = ? "
            "WHERE id = ? AND status = 'draft_ready'",
            (now, now, task_id),
        )
        if cur.rowcount != 1:
            return None
    return get_task(task_id)


def reject(task_id, reason):
    """You said no to a draft. Returns True if it worked."""
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE tasks SET status = 'rejected', review_note = ?, reviewed_at = ? "
            "WHERE id = ? AND status = 'draft_ready'",
            (reason, time.time(), task_id),
        )
        return cur.rowcount == 1


def add_tool_log(task_id, entry):
    """Remember what a tool (Gmail, n8n...) did with an approved task."""
    task = get_task(task_id)
    log = task["tool_log"] + [entry]
    with _connect() as conn:
        conn.execute("UPDATE tasks SET tool_log = ? WHERE id = ?", (json.dumps(log), task_id))


def list_tasks(limit=100):
    """Newest tasks first, as plain dicts (easy to turn into JSON)."""
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM tasks ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [_row(r) for r in rows]


def tasks_with_status(status):
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM tasks WHERE status = ? ORDER BY id", (status,)).fetchall()
        return [_row(r) for r in rows]


def usage_totals():
    """Tokens used per agent, for the Usage counter."""
    with _connect() as conn:
        rows = conn.execute(
            "SELECT agent, COUNT(*) AS tasks, SUM(input_tokens) AS input_tokens, "
            "SUM(output_tokens) AS output_tokens FROM tasks GROUP BY agent"
        ).fetchall()
        return {r["agent"]: dict(r) for r in rows}
