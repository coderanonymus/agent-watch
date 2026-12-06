# agent-watch

A Claude Code mod that shows what your subagents and workflow agents are doing, live, in an **Agents** pane beside the chat — instead of a bare "workflow 1/4" counter.

<p align="center"><img src="docs/screenshot.png" alt="The Agents pane: a review-changes workflow with three agents and per-agent progress bar, plus a running Explore subagent showing its tool calls and current line" width="460"></p>

<p align="center"><sub>A render of the pane from the mod's test data; the app's own styling differs slightly.</sub></p>

Each agent gets a card with:

- what it is doing right now (thinking, writing, running a tool, waiting for the model) and for how long
- every tool call, summarized per tool (a Bash call's own description, a Read's file and line range, a Grep's pattern and folder), with its duration; repeated calls on one file collapse to ×N
- what the agent says between its calls, in order with them, so the card reads as a running log
- what the latest calls returned (`↳ 120 lines`, the first line of a command's output); failed or denied steps show their error
- its live thinking while it thinks, and a warning when the model hasn't replied for over 90 seconds
- the line the agent is currently writing
- turns, tool count, output tokens, context size (with a small sparkline), time in tools versus the model, and its cost: the engine's figure where it has one, otherwise an estimate from the agent's tokens at list prices (workflow agents included). Every cost is an estimate, marked `~`
- its final result, as Markdown, with a Copy button
- **More** opens the full log: each Bash call's full command, every edit as a coloured diff, the start of each written file, and the first lines of what each call returned
- a **Stop** button while it runs: a background agent is stopped at once; a workflow agent ends at its next tool call or model request

Workflow agents are grouped under the workflow's name with a per-agent progress bar. A finished workflow folds down to its header line; **Show** opens it again. Agents spawned by other agents nest inside their parent's card. A **Main session** card shows what the main chat itself is doing, with its own steps and a Stop that cancels the running turn; it folds to one line while idle.

**Compact** (key `c`) turns every agent into one row (status, name, what it is doing now, time) so a dozen parallel agents fit on one screen; ▸ opens a row into its full card.

<p align="center"><img src="docs/compact.png" alt="Compact mode: one row per agent with its current activity and time" width="560"></p>

Finished agents are kept across sessions (the newest 50) under **History**, with when they ran; open one to see its steps and result again.

Filter by All / Working / Failed (keys `1` `2` `3` while the pane has focus), and clear finished cards in one click. The status line shows how many agents are working, and a toast tells you when an agent fails or the last one finishes, even with the pane closed.

## Install

In Claude Code:

```
/plugin install agent-watch --marketplace coderanonymus/agent-watch
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```bash
claude plugin install agent-watch --marketplace coderanonymus/agent-watch
```

In the desktop app: click **+** by the prompt box → **Plugins** → **Add marketplace** (`coderanonymus/agent-watch`) → **Add plugin**.

The pane opens on session start; reopen it with `/agent-watch`.

## Develop

```bash
claude plugin validate .
claude plugin test .
```

## License

MIT
