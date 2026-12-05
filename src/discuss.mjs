import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const claudeBinary = process.env.ORCHESTRATOR_CLAUDE_BIN ?? "claude";
const answerTimeoutMilliseconds = 600000;
const maximumOutputBytes = 20000000;

const rules = `You are answering the user's questions from their Orchestrator page about a card that is waiting for their decision. Investigate as much as the question needs and answer plainly. This is a side conversation: read anything, but do not edit files, commit, push, comment, merge, close cards or change anything anywhere. Do not run orch commands. If the user reaches a decision, tell them to choose it on the card.`;

export function firstQuestion(card, question) {
  return `I am looking at this card on the Orchestrator page and need more context before I answer it.\n\n${JSON.stringify(card, undefined, 2)}\n\nMy question: ${question}`;
}

export async function askAgent({ workingDirectory, resumeSessionId, isFork, prompt }) {
  const resume = resumeSessionId ? ["--resume", resumeSessionId, ...(isFork ? ["--fork-session"] : [])] : [];
  const commandArguments = [
    "-p", prompt, "--output-format", "json", "--permission-mode", "default",
    "--disallowedTools", "Edit", "Write", "NotebookEdit", "--append-system-prompt", rules, ...resume,
  ];
  try {
    const { stdout } = await execFileAsync(claudeBinary, commandArguments, {
      cwd: workingDirectory, timeout: answerTimeoutMilliseconds, maxBuffer: maximumOutputBytes,
    });
    const reply = JSON.parse(stdout);
    if (typeof reply.result !== "string" || reply.is_error) return { type: "failed", reason: String(reply.result ?? "the agent gave no answer") };
    return { type: "answered", text: reply.result, agentSessionId: reply.session_id };
  } catch (caught) {
    return { type: "failed", reason: caught.killed ? "the agent took longer than ten minutes" : "the agent could not be started" };
  }
}
