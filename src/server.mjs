import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

const overdueFactor = 2;
const millisecondsPerMinute = 60000;
const deliveryRetryMilliseconds = 15000;
const maximumBodyBytes = 1000000;

function isOverdue(session, now) {
  if (!session.intervalMinutes || !session.lastPassAt) return false;
  const allowedGap = session.intervalMinutes * millisecondsPerMinute * overdueFactor;
  return now.getTime() - Date.parse(session.lastPassAt) > allowedGap;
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

export function buildState({ sessions, snapshot, now }) {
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
      agentStatus: agentByPane.get(session.pane)?.agent_status ?? "not-running",
      overdue: isOverdue(session, now),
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

export function createOrchestratorServer({ store, herdr, publicDirectory, port }) {
  async function deliverAnswers() {
    for (const session of store.readSessions()) {
      const cardIds = session.cards
        .filter((card) => card.state === "answered" && !card.answer.delivered)
        .map((card) => card.id);
      if (cardIds.length === 0) continue;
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
    if (typeof body?.pane !== "string" || typeof body?.text !== "string" || body.text.trim() === "") {
      return { status: 400, body: { type: "rejected", reason: "a prompt needs a pane and some text" } };
    }
    const outcome = await herdr.promptAgent(body.pane, body.text);
    return { status: outcome === "delivered" ? 200 : 502, body: { type: outcome } };
  }

  async function handleState() {
    const state = buildState({ sessions: store.readSessions(), snapshot: await herdr.readSnapshot(), now: new Date() });
    return { status: 200, body: state };
  }

  const postRoutes = { "/api/answer": handleAnswer, "/api/prompt": handlePrompt };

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
  server.on("close", () => clearInterval(retryTimer));
  return server;
}
