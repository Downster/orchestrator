# Orchestrator

One inbox for every coding-agent session you run. A session raises a card when it needs a decision from you, and your answer is typed straight back into that session.

The program knows nothing about any employer or any tool other than [herdr](https://herdr.dev). Sessions decide what to ask. The program shows the question and delivers the answer.

## Before you begin

You need Node.js 22 or later, and herdr with at least one agent running in a pane.

## Set it up

1. Put the `orch` command on your `PATH`:

   ```
   ln -s "$PWD/bin/orch.mjs" ~/.local/bin/orch
   ```

2. Install the instructions that teach agents to plug in. Claude Code and Codex both read a skill folder:

   ```
   ln -s "$PWD/skill" ~/.claude/skills/orchestrator
   ln -s "$PWD/skill" ~/.codex/skills/orchestrator
   ```

3. Start the program inside a herdr pane and open the page:

   ```
   orch serve
   ```

   The page is at `http://127.0.0.1:4747`. In Safari, choose File > Add to Dock to give it its own window and icon.

## How a session plugs in

Tell a session to plug in, or run a skill that does. The session then uses these commands, which are described in full in [skill/SKILL.md](skill/SKILL.md):

| Command | What it does |
| --- | --- |
| `orch plug-in` | Registers the session and the herdr pane it runs in. |
| `orch status` | Saves one sentence on what the session is doing. |
| `orch card` | Raises a card in your inbox. |
| `orch table` | Shows a grouped table under the session, such as its pull requests. |
| `orch answers` | Prints the cards you have answered. |
| `orch done` | Closes a card after the session has acted on it. |

A session that is not plugged in still appears in the page under Sessions, where you can send it a message.

## Ask about a card

Every open card has an "Ask about this card" button. A question typed there goes to a separate copy of the agent that raised the card, so it starts with everything that session knew, and the session itself is not interrupted. The copy is told to read and not to change anything, and it cannot edit files. Its answers appear under the card.

This needs the `claude` command on the `PATH` of the program. When the session that raised the card is not Claude Code, the question goes to a new agent that is given the card and the session's folder.

## Where the data lives

Everything is under `~/.orchestrator`, or under `ORCHESTRATOR_HOME` if you set it.

- `sessions/<name>.json` is written only by the session, through `orch`.
- `answers/<name>.json` is written only by the page.
- `discussions/<name>.json` is written only by the page, and holds the questions you asked about a card.

Each file has one writer, so a session and the page never overwrite each other.

## Safety

The server listens on `127.0.0.1` only. It refuses any request whose `Host` is not its own address, and any `POST` that does not come from its own page, because a delivered message is typed into an agent and other websites must not be able to send one.

## Run the tests

```
npm test
```
