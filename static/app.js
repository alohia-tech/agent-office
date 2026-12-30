// app.js - the dashboard's logic. Asks the server for the board every
// 2 seconds and redraws each tab. No framework, just plain JavaScript.

const REFRESH_MS = 2000;
let agentsLoaded = false;
let office = null;   // the 3D office, once Three.js has loaded
let lastData = null;

// Helper: make an element with text. Using textContent (not innerHTML)
// keeps any text the agents write from being treated as HTML.
function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function button(text, className, onClick) {
  const b = el("button", text, className);
  b.type = "button";
  b.onclick = onClick;
  return b;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || res.statusText);
  return data;
}

// ---------------------------------------------------------------- tabs
for (const b of document.querySelectorAll("nav.tabs button")) {
  b.onclick = () => {
    document.querySelectorAll("nav.tabs button").forEach(x => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
    window.dispatchEvent(new Event("resize"));  // lets the 3D view fit its box
  };
}

// ---------------------------------------------------------------- refresh
async function refresh() {
  try {
    const data = await api("GET", "/api/board");
    lastData = data;
    render(data);
  } catch (err) {
    document.getElementById("mode").textContent = "server not reachable";
  }
}

function render(data) {
  document.getElementById("mode").textContent =
    data.mode === "demo" ? "Demo mode: fake replies" : "Live: " + data.model;
  for (const k of ["agents", "working", "idle", "drafts"])
    document.getElementById("c-" + k).textContent = data.counts[k];
  const badge = document.getElementById("badge");
  badge.hidden = data.counts.drafts === 0;
  badge.textContent = data.counts.drafts;

  if (!agentsLoaded) {
    const select = document.getElementById("agent");
    for (const d of data.desks) {
      const opt = el("option", d.name + " (" + d.team + ")");
      opt.value = d.key;
      select.appendChild(opt);
    }
    agentsLoaded = true;
  }

  if (office) office.update(data);
  renderDesks(data);
  renderApprovals(data);
  renderHistory(data);
  renderUsage(data);
}

// ---------------------------------------------------------------- 2D desks
function renderDesks(data) {
  const labels = { idle: "Idle", working: "Working", draft_ready: "Draft ready" };
  const box = document.getElementById("desks");
  box.replaceChildren();
  for (const d of data.desks) {
    const card = el("div", undefined, "desk " + d.status);
    card.append(el("h2", d.name), el("div", d.team, "team"), el("div", d.bubble, "bubble"));
    const status = el("div", undefined, "status");
    status.append(el("span", undefined, "dot"),
      document.createTextNode(labels[d.status] + (d.queued ? " · " + d.queued + " queued" : "") + (d.paused ? " · paused" : "")));
    card.appendChild(status);
    card.appendChild(d.paused
      ? button("Resume", "light", () => api("POST", `/api/agents/${d.key}/resume`).then(refresh))
      : button("Pause", "light", () => api("POST", `/api/agents/${d.key}/pause`).then(refresh)));
    box.appendChild(card);
  }
}

// ---------------------------------------------------------------- approvals
// Cards are kept between refreshes (not redrawn), so what you type in the
// edit box isn't wiped every 2 seconds.
const approvalCards = new Map();  // task id -> card element

function renderApprovals(data) {
  const box = document.getElementById("approvals");
  const drafts = data.tasks.filter(t => t.status === "draft_ready").reverse();  // oldest first
  const ids = new Set(drafts.map(t => t.id));
  for (const [id, card] of approvalCards) if (!ids.has(id)) { card.remove(); approvalCards.delete(id); }
  for (const t of drafts) if (!approvalCards.has(t.id)) {
    const card = approvalCard(t);
    approvalCards.set(t.id, card);
    box.appendChild(card);
  }
  let empty = box.querySelector(".empty");
  if (drafts.length === 0 && !empty) box.appendChild(el("div", "No drafts right now.", "empty"));
  if (drafts.length > 0 && empty) empty.remove();
}

function approvalCard(t) {
  const card = el("div", undefined, "card");
  card.appendChild(el("div", `#${t.id} · ${t.agent}${t.email ? " · for " + t.email : ""}`, "meta"));
  card.appendChild(el("div", "Task: " + t.input));
  const text = el("textarea");
  text.value = t.output;
  text.rows = Math.min(14, Math.max(4, t.output.split("\n").length + 1));
  card.appendChild(text);

  const reason = el("input");
  reason.placeholder = "Reason (for reject)";
  reason.style.flex = "1";
  const redo = el("input");
  redo.type = "checkbox";
  const redoLabel = el("label", " Ask the agent to redo it");
  redoLabel.prepend(redo);
  const msg = el("span", "", "error");

  const actions = el("div", undefined, "actions");
  actions.append(
    button("Approve", "approve", async () => {
      try {
        // Save your edits first if you changed the text.
        if (text.value !== t.output) await api("PUT", `/api/tasks/${t.id}/draft`, { output: text.value });
        await api("POST", `/api/tasks/${t.id}/approve`);
        refresh();
      } catch (e) { msg.textContent = e.message; }
    }),
    button("Save edit", "light", async () => {
      try { await api("PUT", `/api/tasks/${t.id}/draft`, { output: text.value }); t.output = text.value; msg.textContent = "Saved."; }
      catch (e) { msg.textContent = e.message; }
    }),
    reason, redoLabel,
    button("Reject", "reject", async () => {
      try { await api("POST", `/api/tasks/${t.id}/reject`, { reason: reason.value, redo: redo.checked }); refresh(); }
      catch (e) { msg.textContent = e.message; }
    }),
    msg,
  );
  card.appendChild(actions);
  return card;
}

// ---------------------------------------------------------------- history
function renderHistory(data) {
  const box = document.getElementById("history");
  box.replaceChildren();
  const done = data.tasks.filter(t => t.status === "approved" || t.status === "rejected");
  if (done.length === 0) box.appendChild(el("div", "Nothing reviewed yet.", "empty"));
  for (const t of done) {
    const card = el("div", undefined, "card");
    const head = el("div", `#${t.id} · ${t.agent}`, "meta");
    head.appendChild(el("span", t.status, "pill " + t.status));
    if (t.edited) head.appendChild(el("span", "edited by you", "pill"));
    card.append(head, el("div", "Task: " + t.input), el("pre", t.output));
    if (t.status === "rejected") card.appendChild(el("div", "Reason: " + t.review_note, "meta"));
    for (const log of t.tool_log) card.appendChild(el("div", `Tool ${log.tool} (${log.mode}): ${log.result}`, "meta"));
    box.appendChild(card);
  }

  const tbody = document.getElementById("tasks");
  tbody.replaceChildren();
  for (const t of data.tasks) {
    const tr = el("tr");
    tr.append(el("td", t.id), el("td", t.agent), el("td", t.input),
      // Show the reason next to a failed task, e.g. a missing API key
      el("td", t.status === "error" ? "error: " + t.output : t.status));
    tbody.appendChild(tr);
  }
}

// ---------------------------------------------------------------- usage & tools
function renderUsage(data) {
  const tbody = document.getElementById("usage");
  tbody.replaceChildren();
  for (const d of data.desks) {
    const u = data.usage[d.key] || {};
    const tr = el("tr");
    tr.append(el("td", d.name), el("td", u.tasks || 0), el("td", u.input_tokens || 0), el("td", u.output_tokens || 0));
    tbody.appendChild(tr);
  }
  const tools = document.getElementById("tools");
  tools.replaceChildren();
  for (const t of data.tools) {
    const tr = el("tr");
    tr.append(el("td", t.name), el("td", t.mode), el("td", t.detail));
    tools.appendChild(tr);
  }
}

// ---------------------------------------------------------------- form
document.getElementById("task-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("input");
  const email = document.getElementById("email");
  const err = document.getElementById("form-error");
  try {
    await api("POST", "/api/tasks", {
      agent: document.getElementById("agent").value,
      input: input.value,
      email: email.value || null,
    });
    input.value = ""; email.value = ""; err.textContent = "";
  } catch (ex) { err.textContent = ex.message; }
  refresh();
});

// ---------------------------------------------------------------- 3D office
// Loaded separately so the rest of the page works even without internet
// (Three.js comes from a CDN) or without WebGL. The 2D tab is the fallback.
const container = document.getElementById("office3d");
import("/static/office3d.js")
  .then(({ createOffice }) => {
    office = createOffice(container);
    document.getElementById("office3d-msg")?.remove();
    if (lastData) office.update(lastData);
  })
  .catch((err) => {
    document.getElementById("office3d-msg").textContent =
      "The 3D office couldn't load (" + err.message + "). Use the Desks (2D) tab instead.";
  });

refresh();
setInterval(refresh, REFRESH_MS);
