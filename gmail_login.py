"""
gmail_login.py - one-time Gmail sign-in for the Gmail tool.

    python gmail_login.py

Opens your browser, you pick your Google account and allow "compose" access,
and it saves gmail_token.json in this folder. Keep that file private.
You only need this if you set GMAIL_TOOL=draft or GMAIL_TOOL=send.
"""

from tools.gmail_tool import login

if __name__ == "__main__":
    login()
