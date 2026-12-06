# agent-watch

A Claude Code mod that shows what your subagents and workflow agents are doing, live, in an **Agents** pane beside the chat — instead of a bare "workflow 1/4" counter.

Each agent gets a card with:

- what it is doing right now (thinking, writing, running a tool, waiting for the model) and for how long
- every tool call with its main argument and duration; failed or denied steps show their error
- the line the agent is currently writing
- turns, tool count, output tokens, context size (with a small sparkline) and cost where the engine reports it
- its final result, as Markdown, with a Copy button

Workflow agents are grouped under the workflow's name with a per-agent progress bar. Agents spawned by other agents nest inside their parent's card. Filter by All / Working / Failed, and clear finished cards in one click. The status line shows how many agents are working.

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
