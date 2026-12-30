"""
gmail_tool.py - turns an approved Support reply into a Gmail draft (or email).

It only acts on Support tasks that have a customer email address. By default
it makes a DRAFT in your Gmail, so you still press Send yourself in Gmail.
Only GMAIL_TOOL=send sends the email straight away (after you approve it here).

Settings (environment variables):
    GMAIL_TOOL     off (default) | stub | draft | send
    GMAIL_SUBJECT  optional subject line (default: "Re: your message")

One-time setup for draft/send (see README, "Turn on Gmail"):
    1. In Google Cloud, create an OAuth client of type "Desktop app" and
       download it as gmail_credentials.json into this project folder.
    2. pip install -r requirements-tools.txt
    3. python gmail_login.py     (opens your browser once;
       saves gmail_token.json so you don't have to sign in again)
"""

import base64
import os
import sys
from email.message import EmailMessage
from pathlib import Path

NAME = "gmail"

PROJECT_DIR = Path(__file__).resolve().parent.parent
CREDENTIALS_FILE = PROJECT_DIR / "gmail_credentials.json"  # from Google Cloud (keep private)
TOKEN_FILE = PROJECT_DIR / "gmail_token.json"              # created by gmail_login.py (keep private)

# gmail.compose lets the app create drafts and send mail, and nothing else
# (it can't read your inbox).
SCOPES = ["https://www.googleapis.com/auth/gmail.compose"]


def mode():
    value = os.getenv("GMAIL_TOOL", "off").strip().lower()
    return value if value in ("off", "stub", "draft", "send") else "off"


def describe():
    m = mode()
    if m == "off":
        return "Off. Set GMAIL_TOOL=stub, draft or send to use it."
    if m == "stub":
        return "stub: dry run for approved Support replies with an email"
    if not TOKEN_FILE.exists():
        return f"{m}: not signed in yet. Run: python gmail_login.py"
    return f"{m}: approved Support replies become Gmail {'emails' if m == 'send' else 'drafts'}"


def build_message(task, sender="me"):
    """The email itself, as Gmail's API wants it (base64url-encoded)."""
    msg = EmailMessage()
    msg["To"] = task["email"]
    msg["Subject"] = os.getenv("GMAIL_SUBJECT", "Re: your message")
    msg.set_content(task["output"])
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    return {"raw": raw}


def _service():
    """Connect to Gmail with the saved sign-in. Imported lazily so the rest
    of the app runs without the Google packages installed."""
    if not TOKEN_FILE.exists():
        raise RuntimeError("Not signed in. Run: python gmail_login.py")
    try:
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
        from googleapiclient.discovery import build
    except ImportError:
        raise RuntimeError("Gmail packages missing. Run: pip install -r requirements-tools.txt")
    creds = Credentials.from_authorized_user_file(str(TOKEN_FILE), SCOPES)
    if not creds.valid and creds.expired and creds.refresh_token:
        creds.refresh(Request())
        TOKEN_FILE.write_text(creds.to_json())
    return build("gmail", "v1", credentials=creds)


def handle(task, service=None):
    # Only Support replies with a customer address become emails.
    if task["agent"] != "support" or not task.get("email"):
        return None
    m = mode()
    if m == "stub":
        return f"dry run: would create a Gmail draft to {task['email']}"
    service = service or _service()
    message = build_message(task)
    if m == "send":
        sent = service.users().messages().send(userId="me", body=message).execute()
        return f"sent to {task['email']} (Gmail id {sent.get('id')})"
    draft = service.users().drafts().create(userId="me", body={"message": message}).execute()
    return f"Gmail draft created for {task['email']} (draft id {draft.get('id')})"


def login():
    """One-time sign-in. Opens your browser and saves gmail_token.json."""
    try:
        from google_auth_oauthlib.flow import InstalledAppFlow
    except ImportError:
        sys.exit("Gmail packages missing. Run: pip install -r requirements-tools.txt")

    if not CREDENTIALS_FILE.exists():
        sys.exit(f"Put your Google OAuth client file at {CREDENTIALS_FILE} first (see README).")
    flow = InstalledAppFlow.from_client_secrets_file(str(CREDENTIALS_FILE), SCOPES)
    creds = flow.run_local_server(port=0)
    TOKEN_FILE.write_text(creds.to_json())
    print(f"Signed in. Saved {TOKEN_FILE.name}. Keep this file private.")
