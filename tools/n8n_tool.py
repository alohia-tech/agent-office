"""
n8n_tool.py - posts each approved draft to an n8n webhook.

In n8n, add a "Webhook" trigger node (method POST), copy its Production URL,
and put it in N8N_WEBHOOK_URL. Your n8n flow can then do anything with the
draft: post it to Slack, save it to a sheet, send a WhatsApp message...

Settings (environment variables):
    N8N_TOOL         off (default) | stub | on
    N8N_WEBHOOK_URL  the webhook address from n8n
    N8N_AGENTS       optional, which agents to forward, e.g. "content,researcher"
                     (default: all agents)
    N8N_SECRET       optional, sent as the X-Agent-Office-Secret header so your
                     flow can check the call really came from your office
"""

import json
import os
import urllib.request

NAME = "n8n"


def mode():
    value = os.getenv("N8N_TOOL", "off").strip().lower()
    return value if value in ("off", "stub", "on") else "off"


def _url():
    return os.getenv("N8N_WEBHOOK_URL", "").strip()


def _agents():
    raw = os.getenv("N8N_AGENTS", "").strip()
    return {a.strip() for a in raw.split(",") if a.strip()} or None  # None = all


def describe():
    m = mode()
    if m == "off":
        return "Off. Set N8N_TOOL=stub or on to use it."
    who = ", ".join(sorted(_agents())) if _agents() else "all agents"
    if m == "on" and not _url():
        return "On, but N8N_WEBHOOK_URL is empty."
    return f"{m}: forwards approved drafts from {who}"


def payload(task):
    """The JSON your n8n flow receives."""
    return {
        "task_id": task["id"],
        "agent": task["agent"],
        "task": task["input"],
        "draft": task["output"],
        "edited_by_you": bool(task.get("edited")),
        "customer_email": task.get("email"),
        "approved_at": task.get("approved_at"),
    }


def handle(task):
    agents = _agents()
    if agents and task["agent"] not in agents:
        return None
    body = payload(task)
    if mode() == "stub":
        return f"dry run: would POST task #{task['id']} to the webhook"
    url = _url()
    if not url.startswith(("https://", "http://")):
        raise ValueError("N8N_WEBHOOK_URL must start with https:// (or http:// for a local n8n)")
    headers = {"Content-Type": "application/json"}
    if os.getenv("N8N_SECRET"):
        headers["X-Agent-Office-Secret"] = os.getenv("N8N_SECRET")
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        return f"posted to webhook, n8n answered {resp.status}"
