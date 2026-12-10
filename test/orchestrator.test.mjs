import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildState, createOrchestratorServer, isTrustedRequest, sessionsDueForPass, sessionsDueForRefresh } from "../src/server.mjs";
import { createStore } from "../src/store.mjs";

function createPluggedStore() {
  const clock = { tick: 0 };
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, (clock.tick += 1)));
  const store = createStore(mkdtempSync(join(tmpdir(), "orchestrator-")), { now });
  store.plugIn({ name: "pull-requests", kind: "loop", title: "Pull requests", pane: "w1:p1", intervalMinutes: 10 });
  return store;
}

const findingCard = {
  id: "pr-1-findings",
  title: "The review left one finding that needs a decision.",
  body: "The claim is true.",
  refs: [{ label: "#1", url: "https://example.com/1" }],
  decisions: [
    {
      id: "finding-1",
      options: [
        { id: "fix", label: "Fix in this PR", recommended: true },
        { id: "reject", label: "Reject" },
      ],
    },
  ],
};

function cardState(store) {
  return store.readSession("pull-requests").cards[0].state;
}

test("a raised card is open until it is answered and finished", () => {
  const store = createPluggedStore();
  assert.equal(store.raiseCard("pull-requests", findingCard).type, "ok");
  assert.equal(cardState(store), "open");

  assert.equal(store.recordAnswer("pull-requests", "pr-1-findings", { choices: { "finding-1": "fix" } }).type, "ok");
  assert.equal(cardState(store), "answered");
  assert.deepEqual(store.answeredCards("pull-requests")[0].answer.choices, { "finding-1": "fix" });

  assert.equal(store.finishCard("pull-requests", "pr-1-findings", "Fixed and pushed.").type, "ok");
  assert.equal(cardState(store), "done");
  assert.deepEqual(store.answeredCards("pull-requests"), []);
});

test("raising a card again discards the answer to the earlier question", () => {
  const store = createPluggedStore();
  store.raiseCard("pull-requests", findingCard);
  store.recordAnswer("pull-requests", "pr-1-findings", { choices: { "finding-1": "fix" } });
  store.raiseCard("pull-requests", findingCard);
  assert.equal(cardState(store), "open");
});

test("an answer must choose an offered option for every decision", () => {
  const store = createPluggedStore();
  store.raiseCard("pull-requests", findingCard);
  assert.equal(store.recordAnswer("pull-requests", "pr-1-findings", { choices: {} }).type, "rejected");
  const unknownOption = { choices: { "finding-1": "merge-it" } };
  assert.equal(store.recordAnswer("pull-requests", "pr-1-findings", unknownOption).type, "rejected");
  assert.equal(cardState(store), "open");
});

test("an option's reply must be text", () => {
  const store = createPluggedStore();
  const withReply = (reply) => ({ ...findingCard, decisions: [{ id: "finding-1", options: [{ id: "fix", label: "Fix", reply }, { id: "reject", label: "Reject" }] }] });
  assert.equal(store.raiseCard("pull-requests", withReply("Fixed in the next push.")).type, "ok");
  assert.equal(store.raiseCard("pull-requests", withReply(7)).type, "rejected");
});

test("a card with a link that is not https is rejected", () => {
  const store = createPluggedStore();
  const unsafeCard = { ...findingCard, refs: [{ label: "x", url: "javascript:alert(1)" }] };
  assert.equal(store.raiseCard("pull-requests", unsafeCard).type, "rejected");
});

test("a table is kept only when every row has a cell for every column", () => {
  const store = createPluggedStore();
  const row = { indent: 1, cells: [{ text: "#1 Fix it", url: "https://example.com/1" }, { text: "You", tone: "you" }] };
  const table = { columns: ["Pull request", "Waiting on"], groups: [{ title: "Unassociated", rows: [row] }] };
  assert.equal(store.showTable("pull-requests", table).type, "ok");
  assert.deepEqual(store.readSession("pull-requests").tables[0].groups, table.groups);

  store.showTable("pull-requests", { ...table, title: "Ticket updates" });
  store.showTable("pull-requests", { ...table, title: "Ticket updates", groups: [] });
  const titles = store.readSession("pull-requests").tables.map((stored) => stored.title);
  assert.deepEqual(titles, [undefined, "Ticket updates"]);

  const withAction = (action) => ({ columns: ["Pull request"], groups: [{ title: "Ready", rows: [{ cells: [{ text: "#1", actions: [action] }] }] }] });
  assert.equal(store.showTable("pull-requests", withAction({ label: "Merge", message: "Merge #1.", confirm: "Merge #1?" })).type, "ok");
  assert.equal(store.showTable("pull-requests", withAction({ label: "Merge" })).type, "rejected");

  const shortRow = { ...table, groups: [{ title: "Unassociated", rows: [{ cells: [{ text: "#1" }] }] }] };
  assert.equal(store.showTable("pull-requests", shortRow).type, "rejected");
  const unknownTone = { ...table, groups: [{ title: "Unassociated", rows: [{ cells: [{ text: "#1" }, { text: "x", tone: "red" }] }] }] };
  assert.equal(store.showTable("pull-requests", unknownTone).type, "rejected");
});

test("a question about a card forks the session that raised it, then continues its own conversation", async () => {
  const store = createPluggedStore();
  store.raiseCard("pull-requests", findingCard);
  const port = 47999;
  const asked = [];
  const askAgent = async (request) => {
    asked.push(request);
    return { type: "answered", text: "It guards the retry.", agentSessionId: "side-1" };
  };
  const agents = [{ pane_id: "w1:p1", agent: "claude", cwd: "/repo", agent_session: { value: "loop-1" } }];
  const herdr = { readSnapshot: async () => ({ type: "ok", workspaces: [], agents }), promptAgent: async () => "delivered" };
  const server = createOrchestratorServer({ store, herdr, publicDirectory: "public", port, askAgent });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const ask = (text) => fetch(`http://127.0.0.1:${port}/api/discuss`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ session: "pull-requests", cardId: "pr-1-findings", text }),
  });
  const discussion = () => store.readSession("pull-requests").cards[0].discussion;
  const settled = async () => { while (discussion().waitingSince) await new Promise((resolve) => setTimeout(resolve, 5)); };

  assert.equal((await ask("Why is this needed?")).status, 200);
  await settled();
  assert.equal((await ask("And the other option?")).status, 200);
  await settled();
  server.close();
  server.closeAllConnections();

  assert.deepEqual(asked.map(({ resumeSessionId, isFork, workingDirectory }) => [resumeSessionId, isFork, workingDirectory]), [["loop-1", true, "/repo"], ["side-1", false, "/repo"]]);
  assert.match(asked[0].prompt, /pr-1-findings/);
  assert.equal(asked[1].prompt, "And the other option?");
  assert.deepEqual(discussion().messages.map((message) => message.role), ["user", "agent", "user", "agent"]);
});

test("a session name cannot reach outside the sessions folder", () => {
  const store = createPluggedStore();
  assert.equal(store.raiseCard("../pull-requests", findingCard).type, "rejected");
  assert.equal(store.readSession("../../etc/passwd"), undefined);
});

test("only the page itself may post to the server", () => {
  const json = "application/json";
  const own = { host: "127.0.0.1:4747", origin: "http://127.0.0.1:4747", "content-type": json };
  assert.equal(isTrustedRequest({ method: "POST", headers: own }, 4747), true);
  assert.equal(isTrustedRequest({ method: "GET", headers: { host: "localhost:4747" } }, 4747), true);
  const otherSite = { ...own, origin: "https://example.com" };
  assert.equal(isTrustedRequest({ method: "POST", headers: otherSite }, 4747), false);
  const reboundHost = { ...own, host: "evil.example:4747", origin: "http://evil.example:4747" };
  assert.equal(isTrustedRequest({ method: "POST", headers: reboundHost }, 4747), false);
  const formPost = { ...own, "content-type": "text/plain" };
  assert.equal(isTrustedRequest({ method: "POST", headers: formPost }, 4747), false);
});

test("the state marks a loop overdue and lists agents that are not plugged in", () => {
  const session = { name: "pull-requests", pane: "w1:p1", intervalMinutes: 10, lastPassAt: "2026-01-01T00:00:00.000Z", cards: [] };
  const snapshot = {
    type: "ok",
    workspaces: [
      { workspace_id: "w1", label: "prs" },
      { workspace_id: "w2", label: "investigate" },
      { workspace_id: "w3", label: "empty" },
    ],
    agents: [
      { pane_id: "w1:p1", workspace_id: "w1", agent: "claude", agent_status: "idle" },
      { pane_id: "w2:p1", workspace_id: "w2", agent: "codex", agent_status: "working", terminal_title_stripped: "Investigate" },
    ],
  };
  const state = buildState({ sessions: [session], snapshot, now: new Date("2026-01-01T00:21:00.000Z") });
  assert.equal(state.sessions[0].overdue, true);
  assert.equal(state.sessions[0].restartDue, false);
  const pluggedInYesterday = [{ ...session, pluggedInAt: "2025-12-30T23:00:00.000Z" }];
  assert.equal(buildState({ sessions: pluggedInYesterday, snapshot, now: new Date("2026-01-01T00:21:00.000Z") }).sessions[0].restartDue, true);
  assert.equal(state.sessions[0].agentStatus, "idle");
  assert.deepEqual(state.otherAgents.map((agent) => agent.label), ["investigate"]);
  assert.equal(state.emptyWorkspaceCount, 1);
});

test("a session's refresh command is due at once, then again only after its minutes have passed", () => {
  const sessions = [
    { name: "pull-requests", refreshCommand: "refresh-table", refreshMinutes: 2 },
    { name: "cve-tickets" },
  ];
  const now = new Date("2026-12-07T12:00:00Z");
  const namesDue = (startedAtByName) =>
    sessionsDueForRefresh({ sessions, startedAtByName, now }).map((session) => session.name);
  assert.deepEqual(namesDue(new Map()), ["pull-requests"]);
  assert.deepEqual(namesDue(new Map([["pull-requests", now.getTime() - 60000]])), []);
  assert.deepEqual(namesDue(new Map([["pull-requests", now.getTime() - 120000]])), ["pull-requests"]);
});

test("plugging in again without refresh options keeps the refresh that was set", () => {
  const store = createStore(mkdtempSync(join(tmpdir(), "orchestrator-")));
  const session = { name: "pull-requests", kind: "loop", title: "Pull requests", pane: "w1:p1" };
  store.plugIn({ ...session, refreshCommand: "refresh-table", refreshMinutes: 2 });
  store.plugIn(session);
  assert.equal(store.readSession("pull-requests").refreshCommand, "refresh-table");
  assert.equal(store.plugIn({ ...session, refreshCommand: "refresh-table" }).type, "rejected");
});

test("the server opens an https link behind the page and refuses any other link", async () => {
  const opened = [];
  const port = 47831;
  const server = createOrchestratorServer({
    store: createStore(mkdtempSync(join(tmpdir(), "orchestrator-"))),
    herdr: { readSnapshot: async () => ({ type: "unavailable" }), promptAgent: async () => "not-delivered" },
    publicDirectory: "public",
    port,
    openUrl: async (url) => {
      opened.push(url);
      return "opened";
    },
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const open = (url) =>
    fetch(`http://127.0.0.1:${port}/api/open`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ url }),
    });
  assert.equal((await open("https://example.com/pull/1")).status, 200);
  assert.equal((await open("file:///etc/passwd")).status, 400);
  assert.deepEqual(opened, ["https://example.com/pull/1"]);
  await new Promise((resolve) => server.close(resolve));
});

test("a table cell may hold only buttons", () => {
  const store = createStore(mkdtempSync(join(tmpdir(), "orchestrator-")));
  store.plugIn({ name: "pull-requests", kind: "loop", title: "Pull requests", pane: "w1:p1" });
  const row = { cells: [{ text: "", actions: [{ label: "Merge", message: "Merge it." }] }] };
  assert.equal(store.showTable("pull-requests", { title: "Open", columns: ["Actions"], groups: [{ title: "All", rows: [row] }] }).type, "ok");
});

test("a setting takes only one of its listed options, and the first counts as chosen until one is", () => {
  const home = mkdtempSync(join(tmpdir(), "orchestrator-"));
  const options = [{ id: "codex:gpt-6-astra", label: "Codex" }, { id: "claude:opus", label: "Claude" }];
  writeFileSync(join(home, "settings.json"), JSON.stringify([{ id: "critic", label: "Reviews run on", options }]));
  const store = createStore(home);
  assert.equal(store.readSettings()[0].value, "codex:gpt-6-astra");
  assert.equal(store.chooseSetting("critic", "claude:fable").type, "rejected");
  assert.equal(store.chooseSetting("unknown", "claude:opus").type, "rejected");
  assert.equal(store.chooseSetting("critic", "claude:opus").type, "ok");
  assert.equal(store.readSettings()[0].value, "claude:opus");
  assert.deepEqual(JSON.parse(readFileSync(join(home, "chosen-settings.json"), "utf8")), { critic: "claude:opus" });
});

test("a session with a run command gets a pass for each answer and button, one at a time, with its message", async () => {
  const store = createStore(mkdtempSync(join(tmpdir(), "orchestrator-")));
  store.plugIn({ name: "pull-requests", kind: "loop", title: "Pull requests", runCommand: "pass.sh", directory: "/loop", intervalMinutes: 30, passCommand: "/watch-prs" });
  store.raiseCard("pull-requests", findingCard);
  const runs = [];
  let finishRun;
  const runCommand = (command, options) => {
    runs.push({ command, cwd: options.cwd, message: options.env.ORCH_MESSAGE, session: options.env.ORCH_SESSION });
    return new Promise((resolve) => { finishRun = resolve; });
  };
  const port = 47832;
  const server = createOrchestratorServer({
    store,
    herdr: { readSnapshot: async () => ({ type: "unavailable" }), promptAgent: async () => "not-delivered" },
    publicDirectory: "public",
    port,
    runCommand,
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const post = (path, body) => fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify(body),
  });

  assert.equal((await post("/api/answer", { session: "pull-requests", cardId: "pr-1-findings", answer: { choices: { "finding-1": "fix" } } })).status, 200);
  assert.equal((await post("/api/prompt", { session: "pull-requests", text: "Merge pull request #7 in o/r." })).status, 200);
  assert.equal((await post("/api/prompt", { session: "pull-requests", text: "Merge pull request #8 in o/r." })).status, 200);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0], { command: "pass.sh", cwd: "/loop", message: runs[0].message, session: "pull-requests" });
  assert.match(runs[0].message, /Orchestrator answer for pr-1-findings/);
  assert.equal(store.answeredCards("pull-requests")[0].answer.delivered, true);

  finishRun({ exitCode: 1, output: "working\nYou've hit your limit\n" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const afterFailure = (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).sessions[0];
  assert.equal(afterFailure.lastRun.exitCode, 1);
  assert.equal(afterFailure.lastRun.line, "You've hit your limit");
  assert.equal(typeof afterFailure.passStartedAt, "string");
  assert.equal(runs.length, 2);
  assert.equal(runs[1].message, "Merge pull request #7 in o/r.\n\nMerge pull request #8 in o/r.");
  finishRun();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await post("/api/prompt", { session: "pull-requests", text: "/watch-prs" })).status, 200);
  assert.equal(runs[2].message, "");
  finishRun();
  await new Promise((resolve) => server.close(resolve));
});

test("a run-command session is due once its interval has passed since its last start or recorded pass", () => {
  const now = new Date("2026-01-01T01:00:00.000Z");
  const session = { name: "pull-requests", runCommand: "pass.sh", intervalMinutes: 30, lastPassAt: "2026-01-01T00:40:00.000Z" };
  const due = (overrides, startedAtByName = new Map(), running = new Set()) => sessionsDueForPass({ sessions: [{ ...session, ...overrides }], startedAtByName, running, now }).length === 1;
  assert.equal(due({}), false);
  assert.equal(due({ lastPassAt: "2026-01-01T00:20:00.000Z" }), true);
  assert.equal(due({ lastPassAt: undefined }), true);
  assert.equal(due({ lastPassAt: undefined }, new Map(), new Set(["pull-requests"])), false);
  assert.equal(due({ lastPassAt: undefined }, new Map([["pull-requests", now.getTime() - 60000]])), false);
  assert.equal(due({ runCommand: undefined }), false);
});

test("a run-command session needs no pane, and status may be left out of a pass report", () => {
  const store = createStore(mkdtempSync(join(tmpdir(), "orchestrator-")));
  assert.equal(store.plugIn({ name: "loop", kind: "loop", title: "Loop", runCommand: "pass.sh" }).type, "rejected");
  assert.equal(store.plugIn({ name: "loop", kind: "loop", title: "Loop", runCommand: "pass.sh", directory: "/loop" }).type, "ok");
  store.reportStatus("loop", { status: "Watching.", isPass: true });
  assert.equal(store.reportStatus("loop", { isPass: true }).type, "ok");
  assert.equal(store.readSession("loop").status, "Watching.");
  assert.equal(store.reportStatus("loop", {}).type, "rejected");
  assert.equal(store.findSessionNameByPane(undefined), undefined);
});

test("a run-command session is not overdue while its pass runs, until the pass runs too long", () => {
  const now = new Date("2026-01-03T12:00:00.000Z");
  const session = { name: "pull-requests", kind: "loop", title: "Pull requests", runCommand: "pass.sh", intervalMinutes: 30, lastPassAt: "2026-01-01T00:00:00.000Z", cards: [] };
  const snapshot = { type: "unavailable" };
  const overdue = (running, startedMinutesAgo) => buildState({
    sessions: [session], snapshot, now, running,
    passStartedAtByName: new Map([["pull-requests", now.getTime() - startedMinutesAgo * 60000]]),
  }).sessions[0].overdue;
  assert.equal(overdue(new Set(), 0), true);
  assert.equal(overdue(new Set(["pull-requests"]), 20), false);
  assert.equal(overdue(new Set(["pull-requests"]), 59), false);
  assert.equal(overdue(new Set(["pull-requests"]), 61), true);
});
