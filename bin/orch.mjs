#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as herdr from "../src/herdr.mjs";
import { createOrchestratorServer } from "../src/server.mjs";
import { createStore } from "../src/store.mjs";

const defaultPort = 4747;
const repositoryRoot = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
const store = createStore(process.env.ORCHESTRATOR_HOME ?? join(homedir(), ".orchestrator"));

const usage = `orch plug-in --name <kebab-name> --kind <loop|project|task> --title <text> [--every <minutes>] [--pass-command <text>] [--refresh-command <shell command> --refresh-every <minutes>] [--run-command <shell command>]
orch status [<one sentence>] [--summary <text>] [--pass]   (the sentence may be left out only with --pass)
orch card '<json>'        (or pipe the JSON on standard input)
orch table '<json>'       (or pipe the JSON on standard input)
orch answers
orch sessions
orch done <card-id> <what was done>
orch serve [--port <number>]

Every command except plug-in, sessions and serve finds its session from --session <name>, the ORCH_SESSION variable, or the herdr pane it runs in.

A session plugged in with --run-command has no pane. The page runs that command in the directory plug-in ran in, once per --every minutes and whenever an answer, a button or a message arrives, with ORCH_SESSION and ORCH_MESSAGE set.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    kind: { type: "string" },
    title: { type: "string" },
    every: { type: "string" },
    pane: { type: "string" },
    session: { type: "string" },
    summary: { type: "string" },
    pass: { type: "boolean" },
    "pass-command": { type: "string" },
    "refresh-command": { type: "string" },
    "refresh-every": { type: "string" },
    "run-command": { type: "string" },
    port: { type: "string" },
  },
});
const [command, ...commandArguments] = positionals;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function report(outcome, success) {
  if (outcome.type === "rejected") fail(outcome.reason);
  console.log(success);
}

function sessionName() {
  const name = values.session ?? (process.env.ORCH_SESSION || undefined) ?? store.findSessionNameByPane(process.env.HERDR_PANE_ID);
  return name ?? fail("This pane is not plugged in. Run `orch plug-in` first, or pass --session <name>.");
}

function readJsonArgument() {
  try {
    return JSON.parse(commandArguments[0] ?? readFileSync(0, "utf8"));
  } catch {
    return fail("The argument must be valid JSON.");
  }
}

const commands = {
  "plug-in": () =>
    report(
      store.plugIn({
        name: values.name,
        kind: values.kind,
        title: values.title,
        pane: values["run-command"] ? undefined : values.pane ?? process.env.HERDR_PANE_ID,
        runCommand: values["run-command"],
        directory: values["run-command"] ? process.cwd() : undefined,
        intervalMinutes: values.every === undefined ? undefined : Number(values.every),
        passCommand: values["pass-command"],
        refreshCommand: values["refresh-command"],
        refreshMinutes: values["refresh-every"] === undefined ? undefined : Number(values["refresh-every"]),
      }),
      `Plugged in as ${values.name}.`,
    ),
  status: () =>
    report(
      store.reportStatus(sessionName(), { status: commandArguments[0], summary: values.summary, isPass: values.pass }),
      "Status saved.",
    ),
  card: () => {
    const card = readJsonArgument();
    report(store.raiseCard(sessionName(), card), `Card ${card.id} is in the inbox.`);
  },
  table: () => report(store.showTable(sessionName(), readJsonArgument()), "Table saved."),
  answers: () => console.log(JSON.stringify(store.answeredCards(sessionName()), undefined, 2)),
  sessions: () => {
    const sessions = store.readSessions().map(({ name, kind, title, pane }) => ({ name, kind, title, pane }));
    console.log(JSON.stringify(sessions, undefined, 2));
  },
  done: () =>
    report(
      store.finishCard(sessionName(), commandArguments[0], commandArguments[1]),
      `Card ${commandArguments[0]} is finished.`,
    ),
  serve: () => {
    const port = values.port === undefined ? defaultPort : Number(values.port);
    createOrchestratorServer({ store, herdr, publicDirectory: join(repositoryRoot, "public"), port }).listen(
      port,
      "127.0.0.1",
      () => console.log(`Orchestrator is at http://127.0.0.1:${port}`),
    );
  },
};

const run = commands[command];
if (!run) fail(usage);
run();
