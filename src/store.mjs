import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const namePattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const kinds = ["loop", "project", "task"];
const tones = ["good", "bad", "busy", "you"];

function readJson(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
}

function writeJson(path, value) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, undefined, 2)}\n`);
  renameSync(temporaryPath, path);
}

function isText(value) {
  return typeof value === "string" && value.trim() !== "";
}

function isName(value) {
  return typeof value === "string" && namePattern.test(value);
}

function rejected(reason) {
  return { type: "rejected", reason };
}

function optionProblem(option) {
  if (!isName(option?.id)) return "every option needs a kebab-case id";
  if (!isText(option.label)) return `option ${option.id} needs a label`;
  if (option.reply !== undefined && typeof option.reply !== "string") return `the reply of option ${option.id} must be text`;
  return undefined;
}

function decisionProblem(decision) {
  if (!isName(decision?.id)) return "every decision needs a kebab-case id";
  if (!Array.isArray(decision.options) || decision.options.length < 2) {
    return `decision ${decision.id} needs at least two options`;
  }
  return decision.options.map(optionProblem).find(Boolean);
}

function isHttps(value) {
  return typeof value === "string" && value.startsWith("https://");
}

function refProblem(ref) {
  return isText(ref?.label) && isHttps(ref.url) ? undefined : "every ref needs a label and an https:// url";
}

function checkProblem(check) {
  return isName(check?.id) && isText(check.label) ? undefined : "every check needs a kebab-case id and a label";
}

function listProblem(list, itemProblem, listName) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) return `${listName} must be a list`;
  return list.map(itemProblem).find(Boolean);
}

export function cardProblem(card) {
  if (!isName(card?.id)) return "the card needs a kebab-case id";
  if (!isText(card.title)) return "the card needs a title";
  if (!isText(card.body)) return "the card needs a body";
  if (card.reply !== undefined && typeof card.reply !== "string") return "reply must be text";
  if (card.offer !== undefined && typeof card.offer !== "boolean") return "offer must be true or false";
  return (
    listProblem(card.decisions, decisionProblem, "decisions") ??
    listProblem(card.refs, refProblem, "refs") ??
    listProblem(card.checks, checkProblem, "checks")
  );
}

function actionProblem(action) {
  if (!isText(action?.label) || !isText(action.message)) return "every action needs a label and a message";
  if (action.confirm !== undefined && !isText(action.confirm)) return "an action's confirm must be text";
  return undefined;
}

function cellProblem(cell) {
  if (typeof cell?.text !== "string") return "every cell needs text, which may be empty";
  if (cell.actions !== undefined && !Array.isArray(cell.actions)) return "a cell's actions must be a list";
  const problem = (cell.actions ?? []).map(actionProblem).find(Boolean);
  if (problem) return problem;
  if (cell.url !== undefined && !isHttps(cell.url)) return "a cell url must start with https://";
  if (cell.tone !== undefined && !tones.includes(cell.tone)) return `a cell tone must be one of: ${tones.join(", ")}`;
  return undefined;
}

function rowProblem(columnCount) {
  return (row) => {
    if (!Array.isArray(row?.cells) || row.cells.length !== columnCount) return `every row needs ${columnCount} cells`;
    if (row.indent !== undefined && !Number.isInteger(row.indent)) return "a row indent must be a whole number";
    return row.cells.map(cellProblem).find(Boolean);
  };
}

function groupProblem(columnCount) {
  return (group) => {
    if (!isText(group?.title)) return "every group needs a title";
    if (!Array.isArray(group.rows)) return `group ${group.title} needs a list of rows`;
    return group.rows.map(rowProblem(columnCount)).find(Boolean);
  };
}

export function tableProblem(table) {
  if (table?.title !== undefined && !isText(table.title)) return "a table title must be text";
  if (!Array.isArray(table?.columns) || !table.columns.every(isText)) return "the table needs a list of column names";
  if (!Array.isArray(table.groups)) return "the table needs a list of groups";
  return table.groups.map(groupProblem(table.columns.length)).find(Boolean);
}

function choiceProblem(decision, choices) {
  const chosen = choices?.[decision.id];
  const isOffered = decision.options.some((option) => option.id === chosen);
  return isOffered ? undefined : `decision ${decision.id} needs one of its options chosen`;
}

export function answerProblem(card, answer) {
  const decisions = card.decisions ?? [];
  const missingChoice = decisions.map((decision) => choiceProblem(decision, answer?.choices)).find(Boolean);
  if (missingChoice) return missingChoice;
  const hasSomethingToSay = decisions.length > 0 || isText(answer?.text) || (answer?.checks ?? []).length > 0;
  return hasSomethingToSay ? undefined : "an answer to a card with no decisions needs written text";
}

function describeCard(card, answer, discussion) {
  const discussed = discussion ? { ...card, discussion } : card;
  if (card.state === "done") return discussed;
  const isCurrent = answer !== undefined && answer.at > card.askedAt;
  return isCurrent ? { ...discussed, state: "answered", answer } : discussed;
}

export function createStore(home, { now = () => new Date() } = {}) {
  const sessionsDirectory = join(home, "sessions");
  const answersDirectory = join(home, "answers");
  mkdirSync(sessionsDirectory, { recursive: true });
  mkdirSync(answersDirectory, { recursive: true });
  const discussionsDirectory = join(home, "discussions");
  mkdirSync(discussionsDirectory, { recursive: true });
  const discussionsPath = (name) => join(discussionsDirectory, `${name}.json`);
  const readDiscussions = (name) => readJson(discussionsPath(name)) ?? {};

  const sessionPath = (name) => join(sessionsDirectory, `${name}.json`);
  const answersPath = (name) => join(answersDirectory, `${name}.json`);
  const timestamp = () => now().toISOString();
  const readAnswers = (name) => readJson(answersPath(name)) ?? {};

  function changeSession(name, change) {
    const session = isName(name) ? readJson(sessionPath(name)) : undefined;
    if (!session) return rejected(`no session named ${name} is plugged in`);
    writeJson(sessionPath(name), { ...change(session), updatedAt: timestamp() });
    return { type: "ok" };
  }

  function plugIn({ name, kind, title, pane, intervalMinutes, passCommand, refreshCommand, refreshMinutes, runCommand, directory }) {
    if (!isName(name)) return rejected("the session name must be kebab-case");
    if (!kinds.includes(kind)) return rejected(`kind must be one of: ${kinds.join(", ")}`);
    if (!isText(title)) return rejected("the session needs a title");
    if (!isText(pane) && !isText(runCommand)) return rejected("give a herdr pane or a run command, so answers can be delivered");
    if (isText(runCommand) && !isText(directory)) return rejected("a run command needs the directory it runs in");
    const existing = readJson(sessionPath(name));
    if (Boolean(refreshCommand) !== Boolean(refreshMinutes)) return rejected("a refresh needs both a command and a number of minutes");
    const refresh = { refreshCommand: refreshCommand ?? existing?.refreshCommand, refreshMinutes: refreshMinutes ?? existing?.refreshMinutes };
    const session = { cards: {}, ...existing, name, kind, title, pane, intervalMinutes, passCommand, runCommand, directory, ...refresh, pluggedInAt: timestamp(), updatedAt: timestamp() };
    writeJson(sessionPath(name), session);
    return { type: "ok" };
  }

  function reportStatus(name, { status, summary, isPass }) {
    if (!isText(status) && !isPass) return rejected("the status must be one sentence");
    return changeSession(name, (session) => ({
      ...session,
      status: isText(status) ? status : session.status,
      summary: summary ?? session.summary,
      lastPassAt: isPass ? timestamp() : session.lastPassAt,
    }));
  }

  function showTable(name, table) {
    const problem = tableProblem(table);
    if (problem) return rejected(problem);
    const { title, columns, groups } = table;
    const stored = { title, columns, groups, updatedAt: timestamp() };
    return changeSession(name, (session) => ({
      ...session,
      tables: [...(session.tables ?? []).filter((existing) => existing.title !== title), stored],
    }));
  }

  function raiseCard(name, card) {
    const problem = cardProblem(card);
    if (problem) return rejected(problem);
    const { id, title, body, refs, decisions, reply, checks, offer } = card;
    const stored = { id, title, body, refs, decisions, reply, checks, offer, state: "open", askedAt: timestamp() };
    return changeSession(name, (session) => ({ ...session, cards: { ...session.cards, [id]: stored } }));
  }

  function finishCard(name, cardId, result) {
    if (!isText(result)) return rejected("say in one or two sentences what was done with the answer");
    const card = readSession(name)?.cards.find((candidate) => candidate.id === cardId);
    if (!card) return rejected(`session ${name} has no card ${cardId}`);
    return changeSession(name, (session) => ({
      ...session,
      cards: { ...session.cards, [cardId]: { ...session.cards[cardId], state: "done", result, finishedAt: timestamp() } },
    }));
  }

  function readSession(name) {
    const session = isName(name) ? readJson(sessionPath(name)) : undefined;
    if (!session) return undefined;
    const answers = readAnswers(name);
    const discussions = readDiscussions(name);
    const describe = (card) => describeCard(card, answers[card.id], discussions[card.id]);
    return { ...session, cards: Object.values(session.cards).map(describe) };
  }

  function readSessions() {
    return readdirSync(sessionsDirectory)
      .filter((fileName) => fileName.endsWith(".json"))
      .map((fileName) => readSession(fileName.slice(0, -".json".length)));
  }

  function recordAnswer(name, cardId, answer) {
    const card = readSession(name)?.cards.find((candidate) => candidate.id === cardId);
    if (!card) return rejected(`session ${name} has no card ${cardId}`);
    if (card.state === "done") return rejected(`card ${cardId} is already finished`);
    const problem = answerProblem(card, answer);
    if (problem) return rejected(problem);
    const { choices, notes, text, reply, checks } = answer;
    const stored = { choices, notes, text, reply, checks, at: timestamp(), delivered: false };
    writeJson(answersPath(name), { ...readAnswers(name), [cardId]: stored });
    return { type: "ok" };
  }

  function changeDiscussion(name, cardId, change) {
    const discussions = readDiscussions(name);
    const changed = change(discussions[cardId] ?? { messages: [] });
    writeJson(discussionsPath(name), { ...discussions, [cardId]: changed });
    return changed;
  }

  function addDiscussionMessage(name, cardId, { role, text, agentSessionId }) {
    return changeDiscussion(name, cardId, (discussion) => ({
      agentSessionId: agentSessionId ?? discussion.agentSessionId,
      waitingSince: role === "user" ? timestamp() : undefined,
      messages: [...discussion.messages, { role, text, at: timestamp() }],
    }));
  }

  function markDelivered(name, cardIds) {
    const answers = readAnswers(name);
    const delivered = Object.fromEntries(cardIds.map((cardId) => [cardId, { ...answers[cardId], delivered: true }]));
    writeJson(answersPath(name), { ...answers, ...delivered });
  }

  function answeredCards(name) {
    return (readSession(name)?.cards ?? []).filter((card) => card.state === "answered");
  }

  const settingsPath = join(home, "settings.json");
  const chosenSettingsPath = join(home, "chosen-settings.json");
  const readChosenSettings = () => readJson(chosenSettingsPath) ?? {};

  function readSettings() {
    const chosen = readChosenSettings();
    return (readJson(settingsPath) ?? []).map((setting) => ({ ...setting, value: chosen[setting.id] ?? setting.options[0].id }));
  }

  function chooseSetting(id, value) {
    const setting = readSettings().find((candidate) => candidate.id === id);
    if (!setting?.options.some((option) => option.id === value)) return rejected(`setting ${id} has no option ${value}`);
    writeJson(chosenSettingsPath, { ...readChosenSettings(), [id]: value });
    return { type: "ok" };
  }

  function findSessionNameByPane(pane) {
    return pane ? readSessions().find((session) => session.pane === pane)?.name : undefined;
  }

  return {
    plugIn,
    reportStatus,
    showTable,
    raiseCard,
    finishCard,
    readSession,
    readSessions,
    recordAnswer,
    addDiscussionMessage,
    markDelivered,
    answeredCards,
    findSessionNameByPane,
    readSettings,
    chooseSetting,
  };
}
