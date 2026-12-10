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

## Open links without losing your place

A link on the page opens in your browser, and a browser comes to the front when it gets a new tab. To open links as background tabs in Chrome instead:

1. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension` folder of this repository.
3. Open `http://127.0.0.1:4747` in Chrome. To give it its own window and Dock icon, choose **Cast, Save, and Share > Install page as app** from Chrome's menu.

A plain click on a link now adds a background tab to your last-used Chrome window, and the page keeps the focus. Without the extension, the page asks the server to open the link and hand the focus back, which shows the browser for a moment.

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

## Run each pass in a fresh session

A loop that keeps one agent session open for days pays for its whole history on every turn. Plug it in with a run command instead, from the directory its passes run in:

```
orch plug-in --name pull-requests --kind loop --title "Pull requests" --every 30 --pass-command "/watch-prs" \
  --run-command "~/.claude/loops/pass.sh sonnet /watch-prs 'python3 ~/.claude/skills/watch-prs/table.py --gate'"
```

The program runs the command every `--every` minutes, and at once when you answer a card, press a button or "Take a pass now", or send a message. It runs one pass at a time per session and queues what arrives during a pass. The command gets `ORCH_SESSION` and `ORCH_MESSAGE`, and `orch` finds its session from `ORCH_SESSION`. Such a session needs no herdr pane.

The page shows when the next pass is due and whether a pass is running. When a pass exits with an error, the page shows the last line it printed, such as a usage limit, until a later pass succeeds. A command that skips a pass can print one line saying why, and the page shows that too.

## Ask about a card

Every open card has an "Ask about this card" button. A question typed there goes to a separate copy of the agent that raised the card, so it starts with everything that session knew, and the session itself is not interrupted. The copy is told to read and not to change anything, and it cannot edit files. Its answers appear under the card.

This needs the `claude` command on the `PATH` of the program. When the session that raised the card is not Claude Code, the question goes to a new agent that is given the card and the session's folder.

## Settings

A dropdown on the page changes a value that your own scripts read. List the dropdowns in `~/.orchestrator/settings.json`:

```
[{ "id": "critic", "label": "Reviews run on", "options": [{ "id": "codex:gpt-6-astra", "label": "Codex, gpt-6-astra" }, { "id": "claude:opus", "label": "Claude, opus" }] }]
```

The page saves the chosen option's `id` in `~/.orchestrator/chosen-settings.json` under the setting's `id`. Until you choose, the first option counts as chosen. A script that reads the file each time it runs picks up a change in every session at once, such as `jq -r '.critic // empty' ~/.orchestrator/chosen-settings.json`.

## Where the data lives

Everything is under `~/.orchestrator`, or under `ORCHESTRATOR_HOME` if you set it.

- `sessions/<name>.json` is written only by the session, through `orch`.
- `answers/<name>.json` is written only by the page.
- `discussions/<name>.json` is written only by the page, and holds the questions you asked about a card.

- `settings.json` is written by you, and lists the dropdowns shown under the sources. `chosen-settings.json` is written only by the page, and holds what you picked.

Each file has one writer, so a session and the page never overwrite each other.

## Safety

The server listens on `127.0.0.1` only. It refuses any request whose `Host` is not its own address, and any `POST` that does not come from its own page, because a delivered message is typed into an agent and other websites must not be able to send one.

## Run the tests

```
npm test
```
