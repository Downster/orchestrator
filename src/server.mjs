import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { askAgent as askClaude, firstQuestion } from "./discuss.mjs";

const overdueFactor = 2;
const freshContextMilliseconds = 24 * 60 * 60 * 1000;
const millisecondsPerMinute = 60000;
const deliveryRetryMilliseconds = 15000;
const refreshCheckMilliseconds = 15000;
const maximumBodyBytes = 1000000;
const discussionWaitMilliseconds = 660000;
const longestQuietPassMilliseconds = 60 * 60 * 1000;

function isWaitingForAgent(discussion, now) {
  return Boolean(discussion?.waitingSince) && now.getTime() - Date.parse(discussion.waitingSince) < discussionWaitMilliseconds;
}

function isPassRunningTooLong(session, startedAt, now) {
  const allowed = Math.max(longestQuietPassMilliseconds, (session.intervalMinutes ?? 0) * millisecondsPerMinute * overdueFactor);
  return now.getTime() - startedAt > allowed;
}

function isOverdue(session, now) {
  if (!session.intervalMinutes || !session.lastPassAt) return false;
  const allowedGap = session.intervalMinutes * millisecondsPerMinute * overdueFactor;
  return now.getTime() - Date.parse(session.lastPassAt) > allowedGap;
}

export function sessionsDueForRefresh({ sessions, startedAtByName, now }) {
  return sessions.filter((session) => {
    if (!session.refreshCommand || !session.refreshMinutes) return false;
    const startedAt = startedAtByName.get(session.name);
    return startedAt === undefined || now.getTime() - startedAt >= session.refreshMinutes * millisecondsPerMinute;
  });
}

const openBehindScript = `on run argv
  tell application "System Events" to set frontBefore to bundle identifier of first process whose frontmost is true
  do shell script "open -g " & quoted form of (item 1 of argv)
  repeat 15 times
    delay 0.1
    tell application "System Events" to set frontNow to bundle identifier of first process whose frontmost is true
    if frontNow is not frontBefore then
      tell application id frontBefore to activate
      exit repeat
    end if
  end repeat
end run`;

function openInBackground(url) {
  return new Promise((resolve) => {
    if (process.platform !== "darwin") return resolve("unsupported");
    execFile("osascript", ["-e", openBehindScript, url], (error) => resolve(error ? "failed" : "opened"));
  });
}

const keptOutputCharacters = 4000;

function runInShell(command, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, stdio: ["ignore", "pipe", "pipe"], ...options });
    let output = "";
    const keep = (chunk) => { output = (output + chunk).slice(-keptOutputCharacters); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => resolve({ exitCode: -1, output: error.message }));
    child.on("close", (exitCode) => resolve({ exitCode, output }));
  });
}

export function lastLineOf(output) {
  return (output ?? "").split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
}

function isRestartDue(session, now) {
  return Boolean(session.pluggedInAt) && now.getTime() - Date.parse(session.pluggedInAt) > freshContextMilliseconds;
}

function describeOtherAgent(agent, labelByWorkspace) {
  return {
    pane: agent.pane_id,
    label: labelByWorkspace.get(agent.workspace_id) ?? agent.pane_id,
    agent: agent.agent,
    agentStatus: agent.agent_status,
    title: agent.terminal_title_stripped,
  };
}

export function sessionsDueForPass({ sessions, startedAtByName, running, now }) {
  return sessions.filter((session) => {
    if (!session.runCommand || !session.intervalMinutes || running.has(session.name)) return false;
    const lastStart = startedAtByName.get(session.name) ?? (session.lastPassAt ? Date.parse(session.lastPassAt) : 0);
    return now.getTime() - lastStart >= session.intervalMinutes * millisecondsPerMinute;
  });
}

function agentStatusOf(session, agentByPane, running) {
  if (session.runCommand) return running.has(session.name) ? "working" : "idle";
  return agentByPane.get(session.pane)?.agent_status ?? "not-running";
}

function nextPassAt(session, startedAt) {
  if (!session.runCommand || !session.intervalMinutes) return undefined;
  const lastStart = Math.max(startedAt ?? 0, session.lastPassAt ? Date.parse(session.lastPassAt) : 0);
  return new Date(lastStart + session.intervalMinutes * millisecondsPerMinute).toISOString();
}

export function buildState({ sessions, snapshot, now, running = new Set(), passStartedAtByName = new Map(), lastRunByName = new Map() }) {
  const agents = snapshot.type === "ok" ? snapshot.agents : [];
  const workspaces = snapshot.type === "ok" ? snapshot.workspaces : [];
  const agentByPane = new Map(agents.map((agent) => [agent.pane_id, agent]));
  const pluggedPanes = new Set(sessions.map((session) => session.pane));
  const labelByWorkspace = new Map(workspaces.map((workspace) => [workspace.workspace_id, workspace.label]));
  const workspacesWithAgents = new Set(agents.map((agent) => agent.workspace_id));
  return {
    now: now.toISOString(),
    herdr: snapshot.type,
    sessions: sessions.map((session) => ({
      ...session,
      agentStatus: agentStatusOf(session, agentByPane, running),
      overdue: session.runCommand && running.has(session.name)
        ? isPassRunningTooLong(session, passStartedAtByName.get(session.name) ?? now.getTime(), now)
        : isOverdue(session, now),
      restartDue: !session.runCommand && isRestartDue(session, now),
      passStartedAt: running.has(session.name) && passStartedAtByName.has(session.name) ? new Date(passStartedAtByName.get(session.name)).toISOString() : undefined,
      nextPassAt: nextPassAt(session, passStartedAtByName.get(session.name)),
      lastRun: lastRunByName.get(session.name),
    })),
    otherAgents: agents
      .filter((agent) => !pluggedPanes.has(agent.pane_id))
      .map((agent) => describeOtherAgent(agent, labelByWorkspace)),
    emptyWorkspaceCount: workspaces.filter((workspace) => !workspacesWithAgents.has(workspace.workspace_id)).length,
  };
}

export function isTrustedRequest({ method, headers }, port) {
  const trustedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!trustedHosts.includes(headers.host)) return false;
  if (method === "GET") return true;
  const isOwnOrigin = headers.origin === `http://${headers.host}`;
  const isJson = (headers["content-type"] ?? "").startsWith("application/json");
  return method === "POST" && isOwnOrigin && isJson;
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
    if (Buffer.concat(chunks).length > maximumBodyBytes) return undefined;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function wakeMessage(cardIds) {
  return `Orchestrator answer for ${cardIds.join(", ")}. Run \`orch answers\`, act on each answer, then run \`orch done\` for each card.`;
}

export function createOrchestratorServer({ store, herdr, publicDirectory, port, askAgent = askClaude, runCommand = runInShell, openUrl = openInBackground }) {
  const refreshStartedAtByName = new Map();
  const refreshing = new Set();
  const passStartedAtByName = new Map();
  const pendingMessagesByName = new Map();
  const lastRunByName = new Map();

  function startPass(name, message) {
    if (pendingMessagesByName.has(name)) {
      if (message) pendingMessagesByName.get(name).push(message);
      return;
    }
    const session = store.readSession(name);
    if (!session?.runCommand) return;
    pendingMessagesByName.set(name, []);
    passStartedAtByName.set(name, Date.now());
    const env = { ...process.env, ORCH_SESSION: name, ORCH_MESSAGE: message ?? "" };
    runCommand(session.runCommand, { cwd: session.directory, env }).then((outcome) => {
      lastRunByName.set(name, { endedAt: new Date().toISOString(), exitCode: outcome?.exitCode ?? 0, line: lastLineOf(outcome?.output) });
      const pending = pendingMessagesByName.get(name);
      pendingMessagesByName.delete(name);
      if (pending.length > 0) startPass(name, pending.join("\n\n"));
    });
  }

  function startDuePasses() {
    const due = sessionsDueForPass({ sessions: store.readSessions(), startedAtByName: passStartedAtByName, running: pendingMessagesByName, now: new Date() });
    for (const { name } of due) startPass(name);
  }

  function refreshTables() {
    const due = sessionsDueForRefresh({ sessions: store.readSessions(), startedAtByName: refreshStartedAtByName, now: new Date() });
    for (const { name, refreshCommand } of due) {
      if (refreshing.has(name)) continue;
      refreshing.add(name);
      refreshStartedAtByName.set(name, Date.now());
      runCommand(refreshCommand).then(() => refreshing.delete(name));
    }
  }

  async function answerQuestion(session, card, question) {
    const snapshot = await herdr.readSnapshot();
    const agent = snapshot.type === "ok" ? snapshot.agents.find((candidate) => candidate.pane_id === session.pane) : undefined;
    const ownSessionId = card.discussion?.agentSessionId;
    const sourceSessionId = agent?.agent === "claude" ? agent.agent_session?.value : undefined;
    const { discussion: _discussion, ...cardAsRaised } = card;
    const outcome = await askAgent({
      workingDirectory: agent?.cwd ?? session.directory,
      resumeSessionId: ownSessionId ?? sourceSessionId,
      isFork: ownSessionId === undefined,
      prompt: ownSessionId ? question : firstQuestion(cardAsRaised, question),
    });
    store.addDiscussionMessage(session.name, card.id, outcome.type === "answered"
      ? { role: "agent", text: outcome.text, agentSessionId: outcome.agentSessionId }
      : { role: "problem", text: `No answer: ${outcome.reason}.` });
  }

  function handleDiscuss(body) {
    const session = store.readSession(body?.session);
    const card = session?.cards.find((candidate) => candidate.id === body?.cardId);
    if (!card || typeof body.text !== "string" || body.text.trim() === "") {
      return { status: 400, body: { type: "rejected", reason: "a question needs a card and some text" } };
    }
    if (isWaitingForAgent(card.discussion, new Date())) {
      return { status: 409, body: { type: "rejected", reason: "the agent is still answering the last question" } };
    }
    store.addDiscussionMessage(session.name, card.id, { role: "user", text: body.text });
    answerQuestion(session, card, body.text);
    return { status: 200, body: { type: "ok" } };
  }

  async function deliverAnswers() {
    for (const session of store.readSessions()) {
      const cardIds = session.cards
        .filter((card) => card.state === "answered" && !card.answer.delivered)
        .map((card) => card.id);
      if (cardIds.length === 0) continue;
      if (session.runCommand) {
        startPass(session.name, wakeMessage(cardIds));
        store.markDelivered(session.name, cardIds);
        continue;
      }
      const outcome = await herdr.promptAgent(session.pane, wakeMessage(cardIds));
      if (outcome === "delivered") store.markDelivered(session.name, cardIds);
    }
  }

  async function handleAnswer(body) {
    const outcome = store.recordAnswer(body?.session, body?.cardId, body?.answer);
    if (outcome.type === "rejected") return { status: 400, body: outcome };
    await deliverAnswers();
    return { status: 200, body: outcome };
  }

  async function handlePrompt(body) {
    const session = typeof body?.session === "string" ? store.readSession(body.session) : undefined;
    if (session?.runCommand && typeof body.text === "string" && body.text.trim() !== "") {
      startPass(session.name, body.text === session.passCommand ? undefined : body.text);
      return { status: 200, body: { type: "delivered" } };
    }
    if (typeof body?.pane !== "string" || typeof body?.text !== "string" || body.text.trim() === "") {
      return { status: 400, body: { type: "rejected", reason: "a prompt needs a pane and some text" } };
    }
    const outcome = await herdr.promptAgent(body.pane, body.text);
    return { status: outcome === "delivered" ? 200 : 502, body: { type: outcome } };
  }

  async function handleOpen(body) {
    if (typeof body?.url !== "string" || !body.url.startsWith("https://")) {
      return { status: 400, body: { type: "rejected", reason: "only an https:// link can be opened" } };
    }
    const outcome = await openUrl(body.url);
    return { status: outcome === "opened" ? 200 : 501, body: { type: outcome } };
  }

  async function handleState() {
    const running = new Set(pendingMessagesByName.keys());
    const state = buildState({ sessions: store.readSessions(), snapshot: await herdr.readSnapshot(), now: new Date(), running, passStartedAtByName, lastRunByName });
    return { status: 200, body: { ...state, settings: store.readSettings() } };
  }

  function handleSetting(body) {
    const outcome = store.chooseSetting(body?.id, body?.value);
    return { status: outcome.type === "ok" ? 200 : 400, body: outcome };
  }

  const postRoutes = { "/api/answer": handleAnswer, "/api/prompt": handlePrompt, "/api/discuss": handleDiscuss, "/api/open": handleOpen, "/api/setting": handleSetting };

  async function route(request) {
    if (!isTrustedRequest(request, port)) return { status: 403, body: { type: "rejected", reason: "untrusted request" } };
    if (request.method === "GET" && request.url === "/api/state") return handleState();
    const postRoute = request.method === "POST" ? postRoutes[request.url] : undefined;
    if (postRoute) return postRoute(await readJsonBody(request));
    return undefined;
  }

  const server = createServer(async (request, response) => {
    const routed = await route(request);
    if (routed) return sendJson(response, routed.status, routed.body);
    if (request.method !== "GET" || request.url !== "/") return sendJson(response, 404, { type: "not-found" });
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(await readFile(join(publicDirectory, "index.html")));
  });

  const retryTimer = setInterval(deliverAnswers, deliveryRetryMilliseconds);
  const refreshTimer = setInterval(() => {
    refreshTables();
    startDuePasses();
  }, refreshCheckMilliseconds);
  server.on("close", () => {
    clearInterval(retryTimer);
    clearInterval(refreshTimer);
  });
  return server;
}
