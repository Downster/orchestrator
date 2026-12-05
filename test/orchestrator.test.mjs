import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildState, createOrchestratorServer, isTrustedRequest } from "../src/server.mjs";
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
  assert.equal(state.sessions[0].agentStatus, "idle");
  assert.deepEqual(state.otherAgents.map((agent) => agent.label), ["investigate"]);
  assert.equal(state.emptyWorkspaceCount, 1);
});
