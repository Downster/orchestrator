---
name: orchestrator
description: Plug this session into the user's Orchestrator page, so the questions that block it appear in one inbox and the user's answers are typed back into this session. Use when the user says "/orchestrator", "/plug-in", "plug this session in", when a loop or project-manager skill tells you to report to the Orchestrator, or when a message starting "Orchestrator answer for" arrives.
---

# Orchestrator

The Orchestrator is a page on the user's computer with one inbox for every session they run. A session that is plugged in raises a card when it needs a decision, and the page types the user's answer back into the session. Everything goes through the `orch` command. Never edit the files under `~/.orchestrator` by hand.

A session the user is typing into keeps asking its questions in the terminal. Plug in only when the session runs a loop, manages a project, or the user asks for it.

## Plug in

Run this once, inside the herdr pane the session lives in:

```
orch plug-in --name <kebab-name> --kind <loop|project|task> --title "<Two To Four Words>" [--every <minutes>]
```

- `loop` is for work that repeats on a timer. Pass `--every` with the interval, so the page can show when a pass is overdue.
- `project` is for a session that manages one project.
- `task` is for any other session.
- `--refresh-command "<shell command>" --refresh-every <minutes>` is for a session whose table comes from a script. The page runs the command on that timer, so the table stays current while the session is busy. The command must write the table itself, with `orch table --session <name>`. Plugging in again without these options keeps them.

Use the same name every time the same loop or project starts, so its cards and history carry over.

A loop or project that should run each pass in a fresh session plugs in once with `--run-command "<shell command>"` instead of from a pane, from the directory its passes run in. The page then runs that command every `--every` minutes, and whenever the user answers a card, presses a button or "Take a pass now", or sends a message, one pass at a time. The command gets `ORCH_SESSION` and, for a pass the user started, `ORCH_MESSAGE`. Every `orch` command in such a pass finds its session from `ORCH_SESSION`. A pass that has nothing to report runs `orch status --pass` with no sentence.

Pass `--pass-command "<text>"` when one message starts a pass, such as a slash command. The page then shows a "Take a pass now" button that types that text into the session.

## Report status

```
orch status "<one sentence on what the session is doing now>" [--summary "<two or three sentences on where the work stands>"] [--pass]
```

Run it whenever the facts change. A loop adds `--pass` at the end of every pass, including a pass that found nothing.

## Show a table

A session that tracks a list of things, such as pull requests or tickets, can show it under its own name on the page. Send the whole table each time, because it replaces the last one:

```
orch table '{"title": "...", "columns": ["Pull request", "Checks", "Waiting on"], "groups": [{"title": "...", "note": "...", "rows": [{"indent": 0, "cells": [{"text": "...", "url": "https://...", "tone": "good"}]}]}]}'
```

- `title`: optional. A session can show several tables by giving each its own title. Sending a table replaces the one with the same title.
- `columns`: the column names.
- `groups`: `[{"title", "note", "rows"}]`. Use one group when the rows do not divide.
- `rows`: `[{"indent", "cells"}]`, with one cell for every column. `indent` is a whole number that shifts the first cell right, for a row that depends on the row above it.
- A cell is `{"text", "url", "tone"}`. `url` must start with `https://`. `tone` is `good`, `bad`, `busy`, or `you` for anything waiting on the user. Leave `tone` out for plain text.

- A cell can also carry `actions`: `[{"label", "message", "confirm"}]`. Each one is a button in that cell. Pressing it types `message` into this session, so write the message as a complete instruction that names the thing, such as "Merge pull request #123 in owner/repo." Set `confirm` to a question the page asks first when the action is hard to undo. Offer an action only when it applies to that row now. A button press is the user's instruction and carries the same weight as the same words typed in the terminal. Check that it still applies before acting, because the table may be minutes old.

The table is for reading and for these one-press actions. Anything the user has to weigh is still a card.

## Raise a card

Raise a card at the moment you would otherwise stop and ask in the terminal. Pass the card as JSON:

```
orch card '{"id": "pr-123-findings", "title": "...", "body": "...", "decisions": [...]}'
```

- `id`: short kebab-case. Raising a card with an id that already exists replaces it and asks the question again.
- `title`: the question as one plain sentence.
- `body`: what the user needs in order to decide, written for someone who has not watched this session. Say what you checked and what you recommend.
- `refs`: `[{"label", "url"}]` links to the pull request, ticket or document. Only `https://` links are accepted.
- `decisions`: `[{"id", "title", "body", "options": [{"id", "label", "detail", "recommended"}]}]`. One entry for each separate choice the user has to make, each with two to four real options. Mark at most one option per decision as `recommended`. The page selects the recommended options for the user, so a card they agree with takes one click. A card with several decisions needs a `title` on each one. Leave `decisions` out when only a written answer makes sense.
- `reply`: optional text you would send somewhere on the user's behalf. The user edits it on the page.
- An option can carry its own `reply`. When different options would send different text, such as "fix" and "reject" on a review thread, give every such option the exact text that goes with it. The page shows the text of the chosen option and swaps it when the user picks another, unless they have edited it. An option whose choice sends nothing has no `reply`.
- `checks`: optional `[{"id", "label", "detail"}]` tick boxes for extra things the user may want done.
- `offer`: optional. Set it to `true` for work you could start but that the user has not asked about, such as a ticket that is ready. An offer is shown under the session and kept out of the inbox, because it is not a question that blocks anything.

Raise only what you cannot settle yourself. Never put secrets, tokens or customer data in a card.

## Act on answers

A message that starts with "Orchestrator answer for" is only a signal. Run `orch answers` and take every answer from its output, never from the message text. Also run `orch answers` at the start of each pass and before you stop, because a signal can be missed.

Each answered card carries `answer`:

- `choices`: the chosen option id for each decision id.
- `notes`: text the user wrote against a decision.
- `text`: anything else the user wrote.
- `reply`: the text to send, as the user edited it. Send this exact text and never your own draft.
- `checks`: the ids of the ticked boxes.

An answer on the page carries the same weight as the same answer typed in the terminal. If a note asks for something outside the question, or something hard to reverse that no option offered, raise a new card that states exactly what you would do and wait for that answer.

After acting on a card, close it:

```
orch done <card-id> "<one or two sentences on what you did with the answer>"
```
