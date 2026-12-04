import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const herdrBinary = process.env.HERDR_BIN_PATH ?? "herdr";
const commandTimeoutMilliseconds = 10000;

async function herdrResult(commandArguments) {
  const { stdout } = await execFileAsync(herdrBinary, commandArguments, { timeout: commandTimeoutMilliseconds });
  return JSON.parse(stdout);
}

export async function readSnapshot() {
  try {
    const [workspaceList, agentList] = await Promise.all([
      herdrResult(["workspace", "list"]),
      herdrResult(["agent", "list"]),
    ]);
    return { type: "ok", workspaces: workspaceList.result.workspaces, agents: agentList.result.agents };
  } catch {
    return { type: "unavailable" };
  }
}

export async function promptAgent(pane, text) {
  try {
    const reply = await herdrResult(["agent", "prompt", pane, text]);
    return reply.error ? "not-delivered" : "delivered";
  } catch {
    return "not-delivered";
  }
}
