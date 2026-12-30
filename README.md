# Agent Office

**Your own AI team, in a 3D office you can watch.**

![Agent Office: Support and Researcher at their desks with drafts waiting, Content in the cinema](docs/thumbnail.png)

Give a task to Support, Content or Researcher and watch the agent walk to its
desk, write a draft and hand it to you. When there's nothing to do, it heads
to the cinema. You read, edit, approve or reject every draft, and no reply is
sent or passed to another tool until you approve it.

Runs on your computer with Claude or Gemini. Try it in demo mode with no API key.

What you get:
- **Office (3D):** an isometric office with a room per team. Agents sit at
  their desks when they work and walk to the cinema when they're idle.
- **Desks (2D):** the same status as simple cards, with Pause and Resume.
- **Approvals:** read each draft, edit it, approve it, or reject it with a
  reason (and optionally send it back to the agent to redo).
- **History:** everything you approved or rejected, and what the tools did.
- **Usage & tools:** tokens used per agent, and which tools are switched on.
- **Tools (off by default):** after you approve, a Support reply can become a
  Gmail draft, and any draft can be posted to your n8n webhook.

## Run it (demo mode, no API key needed)

You need Python 3.10 or newer.

**Mac / Linux (Terminal):**

```bash
cd agent-office
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python server.py
```

**Windows (PowerShell):**

```powershell
cd agent-office
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python server.py
```

(If PowerShell blocks the activate script, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or use Command Prompt with `.venv\Scripts\activate.bat`.)

Open **http://127.0.0.1:8000**. Add a task at the bottom of the page and watch
the agent go to its desk (yellow), finish (green), then review it in Approvals.
Press `Ctrl+C` in the terminal to stop everything.

Next time, you only need `cd agent-office`, the activate line, and `python server.py`.

## How it works

### The files

| File | Job |
|---|---|
| `server.py` | Starts everything. Runs one worker per agent and the web server |
| `agents.py` | The agents: their role prompts, the model, and the call to Claude (or fake replies in demo mode) |
| `board.py` | The task board: one SQLite table in `office.db` that everyone reads and writes |
| `tools/` | What happens after you approve: `gmail_tool.py`, `n8n_tool.py` |
| `gmail_login.py` | One-time Gmail sign-in, only if you use the Gmail tool |
| `static/index.html` | The page layout and styles |
| `static/app.js` | The page logic: tabs, approvals, the task form |
| `static/office3d.js`, `static/layout.js` | The 3D office (Three.js) and where each room, desk and seat goes |

### How a task reaches an agent, step by step

1. **You type a task** in the form, pick an agent, and press Add task.
   The page sends it to the server (`POST /api/tasks`).
2. **The server writes it on the board** as a new row in `office.db` with
   status `queued`.
3. **The agent's worker picks it up.** Each agent has its own worker in
   `server.py` that checks the board every second. It takes its oldest
   queued task and marks it `working`. (The 3D figure walks to its desk.)
4. **The worker calls the agent** (`run_agent` in `agents.py`). The agent's
   role prompt from `AGENTS` goes to Claude as the **system** prompt, and your
   task text goes as the **user** message. In demo mode it waits a few
   seconds and returns a made-up reply instead.
5. **The draft goes back on the board** with status `draft_ready`, together
   with the tokens it used.
6. **The page shows it.** Every 2 seconds the page asks for the whole board
   (`GET /api/board`) and redraws the counters, desks and Approvals tab.
7. **You decide.**
   - **Approve:** status becomes `approved`, and any tools you switched on run.
   - **Edit then approve:** your wording is saved and marked "edited by you".
   - **Reject:** status becomes `rejected` with your reason. Tick "Ask the
     agent to redo it" and a new task goes to the same agent, containing the
     original task, your feedback and its last draft.

```
form → POST /api/tasks → board (queued) → worker → Claude (role prompt + task)
     → board (draft_ready) → Approvals tab → approved → tools (if on)
                                           → rejected → (optional) new task to redo
```

### How you control the agents

| You want to... | Do this |
|---|---|
| Approve, edit or reject a draft | Approvals tab |
| Stop one agent taking new tasks | Desks (2D) tab, Pause. It finishes its current task first. Resume to continue |
| Stop everything | `Ctrl+C` in the terminal. Unfinished tasks are re-queued on the next start |
| Change what an agent does or how it writes | Edit its `prompt` in `AGENTS` in `agents.py`, then restart |
| Add an agent | Add an entry to `AGENTS` (see below), then restart |
| Use real Claude replies | Set `DEMO_MODE=0` and your API key (see below) |
| Pick the model | `AGENT_MODEL`, for example `claude-haiku-5-5` for cheaper, faster drafts |
| Make it think more or less | `AGENT_EFFORT` = `low`, `medium` or `high` |
| Turn tools on or off | `GMAIL_TOOL` and `N8N_TOOL` (see below). All off by default |
| Start with an empty board | Stop the server and delete `office.db` |

Agents never send anything on their own. They only write drafts. Tools run
only after you press Approve, and only if you switched them on.

## Use real Claude replies

Sign in, or set an API key from https://platform.claude.com:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

Then start in live mode.

**Mac / Linux:**

```bash
export ANTHROPIC_API_KEY="sk-ant-..."   # skip this line if you used ant auth login
export DEMO_MODE=0
python server.py
```

**Windows (PowerShell):**

```powershell
$env:ANTHROPIC_API_KEY = "sk-ant-..."   # skip this line if you used ant auth login
$env:DEMO_MODE = "0"
python server.py
```

The badge at the top says **Live** when real replies are on. If a task fails,
the History tab's task table shows why (usually a missing or wrong key).

Notes:
- The default model `claude-opus-5-6` needs your Claude Console organization
  to keep data for 30 days. With zero data retention, use `claude-opus-5-5`
  or Haiku.
- If Claude declines a task for safety reasons, the API retries it on a
  fallback model by itself (`fallbacks="default"` in `agents.py`).

## Tools (step 4)

Every tool has a **stub** mode: a dry run that writes down what it would do
and contacts nothing. Try stub first, then switch to the real mode.

### n8n webhook

Posts every approved draft to an n8n workflow, which can then post to Slack,
save to Google Sheets, send WhatsApp messages and so on.

1. In n8n, start a workflow with a **Webhook** node, method **POST**. Copy its
   Production URL and activate the workflow.
2. Start the office with:

```bash
export N8N_TOOL=on                       # or stub for a dry run
export N8N_WEBHOOK_URL="https://your-n8n.example.com/webhook/agent-office"
export N8N_AGENTS="support,content"      # optional, default is all agents
export N8N_SECRET="pick-a-long-random-word"  # optional, see below
python server.py
```

(PowerShell: `$env:N8N_TOOL = "on"` and so on.)

Your workflow receives JSON like this:

```json
{ "task_id": 1, "agent": "support", "task": "Order late", "draft": "Hi Asha, ...",
  "edited_by_you": false, "customer_email": "asha@example.com", "approved_at": 1798562683.2 }
```

If you set `N8N_SECRET`, it arrives in the `X-Agent-Office-Secret` header.
Add an IF node in n8n that checks it, so strangers can't post to your flow.

### Gmail

Turns an approved Support reply into a **Gmail draft** to the customer email
you typed in the form. You still press Send in Gmail. `GMAIL_TOOL=send`
sends it straight away instead, so use that only once you trust it.

One-time setup:

1. In https://console.cloud.google.com create a project, enable the
   **Gmail API**, set up the OAuth consent screen (add yourself as a test
   user), then create **Credentials → OAuth client ID → Desktop app**.
   Download the JSON and save it in this folder as `gmail_credentials.json`.
2. `pip install -r requirements-tools.txt`
3. `python gmail_login.py`. Your browser opens. Allow access, and it saves
   `gmail_token.json`. The app only asks for "compose" access: it can create
   drafts and send, but can't read your inbox.
4. Start the office with `GMAIL_TOOL=draft` (or `stub` for a dry run).

Keep `gmail_credentials.json`, `gmail_token.json` and `office.db` private.
They're already in `.gitignore`.

### Add your own tool

Copy `tools/n8n_tool.py`, change `NAME`, `mode()`, `describe()` and
`handle(task)`, and add it to `TOOLS` in `tools/__init__.py`.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_MODE` | auto | `1` = fake replies, `0` = real Claude. Auto: real only if `ANTHROPIC_API_KEY` is set |
| `AGENT_MODEL` | `claude-opus-5-6` | Model for all agents |
| `AGENT_EFFORT` | `medium` | `low`, `medium` or `high` |
| `PORT` | `8000` | Port for the page |
| `GMAIL_TOOL` | `off` | `off`, `stub`, `draft` or `send` |
| `GMAIL_SUBJECT` | `Re: your message` | Subject line for Gmail drafts |
| `N8N_TOOL` | `off` | `off`, `stub` or `on` |
| `N8N_WEBHOOK_URL` | empty | Your n8n webhook address |
| `N8N_AGENTS` | all | Which agents' drafts to forward, comma separated |
| `N8N_SECRET` | empty | Sent as the `X-Agent-Office-Secret` header |

## Add a fourth agent

In `agents.py`, add an entry to `AGENTS`:

```python
"coder": {
    "name": "Coder",
    "team": "Development",
    "prompt": "You are the Coder agent. Write short, working Python snippets with one line of explanation.",
},
```

Restart the server. A new team gets its own room in the 3D office, and the
agent gets a desk, a cinema seat and a place in the task form.

## If the 3D office doesn't load

It loads Three.js from the internet (cdn.jsdelivr.net). Without internet, or
on a browser without WebGL, the Office tab says so and everything else still
works. Use the Desks (2D) tab instead.

## Using Google Gemini instead of Claude

Set these before `python server.py` (PowerShell):

```
$env:LLM_PROVIDER = "gemini"
$env:GEMINI_API_KEY = "your-gemini-key"
$env:DEMO_MODE = "0"
```

Get a key at Google AI Studio. `GEMINI_MODEL` picks the model (default `gemini-3.5-flash-lite`).
