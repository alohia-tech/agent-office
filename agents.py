"""
agents.py - the three agents.

An "agent" here is simply:
  1. a role prompt (who it is and how it should write), and
  2. one call to Claude with that prompt plus the task.

In demo mode we skip Claude and return a canned reply, so you can watch
the office work without an API key.
"""

import os
import random
import time

# ---------------------------------------------------------------------------
# Settings (change them with environment variables, no code edits needed)
# ---------------------------------------------------------------------------

# Which Claude model the agents use. claude-haiku-5-5 is a cheaper, faster option.
MODEL = os.getenv("AGENT_MODEL", "claude-opus-5-6")

# How hard the model thinks: low, medium, high. Medium suits short drafts.
EFFORT = os.getenv("AGENT_EFFORT", "medium")

# Which AI service the agents call: "claude" (default) or "gemini".
PROVIDER = os.getenv("LLM_PROVIDER", "claude").strip().lower()

# Which Gemini model to use when PROVIDER is "gemini".
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")


def demo_mode_on():
    """
    DEMO_MODE=1 -> always fake replies.
    DEMO_MODE=0 -> always call Claude.
    Not set     -> real replies only if the chosen service's API key is set
                   (ANTHROPIC_API_KEY for Claude, GEMINI_API_KEY for Gemini).
    """
    setting = os.getenv("DEMO_MODE", "").strip()
    if setting == "1":
        return True
    if setting == "0":
        return False
    if PROVIDER == "gemini":
        return not (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY"))
    return not os.getenv("ANTHROPIC_API_KEY")


def active_model():
    """The model name shown on the page."""
    return GEMINI_MODEL if PROVIDER == "gemini" else MODEL


# ---------------------------------------------------------------------------
# The team. Add a fourth agent by adding an entry here (and it appears on the page).
# ---------------------------------------------------------------------------

AGENTS = {
    "support": {
        "name": "Support",
        "team": "Customer Care",
        "prompt": (
            "You are the Support agent in a small company's customer care team. "
            "You draft replies to customer messages. Be warm, clear and brief "
            "(under 120 words). Apologise once if something went wrong, give the "
            "next step, and never promise refunds or dates you can't confirm. "
            "Write only the reply, ready for a human to review."
        ),
    },
    "content": {
        "name": "Content",
        "team": "Marketing",
        "prompt": (
            "You are the Content agent in a small marketing team. You draft "
            "social posts, short blog intros and email copy. Match the format "
            "asked for, keep it punchy, and end with one clear call to action. "
            "Write only the draft, ready for a human to review."
        ),
    },
    "researcher": {
        "name": "Researcher",
        "team": "Marketing",
        "prompt": (
            "You are the Researcher agent. Given a question or topic, write a "
            "short research brief: 3 to 5 bullet points of key findings, then "
            "one line on what to look into next. Say plainly when something is "
            "your general knowledge rather than a checked fact, because you "
            "have no web access."
        ),
    },
}


# ---------------------------------------------------------------------------
# Demo replies (no API key needed)
# ---------------------------------------------------------------------------

def _demo_reply(agent_key, task_text):
    time.sleep(random.uniform(3, 6))  # pretend to think, so you can see "working"
    if "Feedback on your last draft:" in task_text:
        return "[DEMO] Revised draft, taking your feedback into account. (Turn off demo mode for a real rewrite.)"
    short = task_text.strip().replace("\n", " ")[:80]
    if agent_key == "support":
        return (
            f"[DEMO] Hi there, thanks for reaching out about \"{short}\". "
            "I'm sorry for the trouble. I've passed this to the team and we'll "
            "update you within one working day. Could you reply with a photo so we can sort it quickly?"
        )
    if agent_key == "content":
        return (
            f"[DEMO] Post idea for \"{short}\":\n"
            "Small change, big difference. Here's how we make your day easier. "
            "Tap the link in bio to see it in action!"
        )
    return (
        f"[DEMO] Research brief: \"{short}\"\n"
        "- Finding one (placeholder)\n- Finding two (placeholder)\n- Finding three (placeholder)\n"
        "Next: turn off demo mode for a real brief."
    )


# ---------------------------------------------------------------------------
# Real replies from Claude
# ---------------------------------------------------------------------------

_client = None


def _get_client():
    # Import and create the client only when needed, so demo mode works
    # even if the anthropic package isn't installed yet.
    global _client
    if _client is None:
        import anthropic

        # Reads ANTHROPIC_API_KEY (or an `ant auth login` profile) by itself.
        _client = anthropic.Anthropic()
    return _client


def _claude_reply(agent_key, task_text):
    client = _get_client()
    response = client.beta.messages.create(
        model=MODEL,
        max_tokens=16000,
        system=AGENTS[agent_key]["prompt"],
        messages=[{"role": "user", "content": task_text}],
        output_config={"effort": EFFORT},
        # If Claude declines a request for safety reasons, the API retries it
        # on a suitable fallback model in the same call.
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
    )

    usage = response.usage
    tokens = (usage.input_tokens, usage.output_tokens)

    if response.stop_reason == "refusal":
        return "The model declined this task. Try rewording it.", *tokens

    # A response is a list of blocks (thinking, text...). Keep the text ones.
    text = "".join(block.text for block in response.content if block.type == "text").strip()
    if response.stop_reason == "max_tokens":
        text += "\n\n[cut off: the reply hit the length limit]"
    return text or "(empty reply)", *tokens


# ---------------------------------------------------------------------------
# Real replies from Gemini
# ---------------------------------------------------------------------------

_gemini_client = None


def _gemini_reply(agent_key, task_text):
    global _gemini_client
    from google import genai
    from google.genai import types

    if _gemini_client is None:
        # Reads GEMINI_API_KEY (or GOOGLE_API_KEY) by itself.
        _gemini_client = genai.Client()

    response = _gemini_client.models.generate_content(
        model=GEMINI_MODEL,
        contents=task_text,
        config=types.GenerateContentConfig(
            system_instruction=AGENTS[agent_key]["prompt"],
        ),
    )
    usage = response.usage_metadata
    tokens_in = (usage.prompt_token_count or 0) if usage else 0
    tokens_out = (usage.candidates_token_count or 0) if usage else 0
    text = (response.text or "").strip()
    return text or "(empty reply)", tokens_in, tokens_out


def run_agent(agent_key, task_text):
    """
    Do one task. Returns (draft_text, input_tokens, output_tokens).
    Demo mode uses no tokens, so both counts are 0.
    """
    if demo_mode_on():
        return _demo_reply(agent_key, task_text), 0, 0
    if PROVIDER == "gemini":
        return _gemini_reply(agent_key, task_text)
    return _claude_reply(agent_key, task_text)
