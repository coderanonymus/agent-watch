export type Step = {
  id: string
  tool: string
  arg: string
  status: 'run' | 'ok' | 'deny' | 'error'
  at: number
  ms?: number
  note?: string
  // One line on what the call returned ("120 lines", the first line of output).
  out?: string
  // The argument is prose (a Bash call's description), not code.
  prose?: boolean
}

// What the agent is doing right now.
export type Activity = 'starting' | 'waiting' | 'thinking' | 'writing' | 'tool'

export type AgentRow = {
  id: string
  parent?: string
  label: string
  prompt: string
  type: string
  model?: string
  run?: string
  runIdx?: number
  status: 'running' | 'done' | 'error' | 'stopped'
  // Stop was pressed and the agent has not ended yet.
  stopReq?: boolean
  activity: Activity
  activityAt: number
  turns: number
  tools: number
  steps: Step[]
  said: string
  // The last line of the agent's visible thinking, while it thinks.
  thought: string
  answer: string
  outTokens: number
  ctx: number
  ctxHistory: number[]
  ctxMax?: number
  usd?: number
  startedAt: number
  ms?: number
}

export type RunInfo = { name: string; description: string }

export type Filter = 'all' | 'running' | 'failed'

declare module 'claude-code' {
  interface PluginState {
    'agent-watch': {
      agents: Shaped<AgentRow[]>
      runs: Shaped<Record<string, RunInfo>>
      open: Shaped<string[]>
      filter: Shaped<Filter>
      tick: Shaped<number>
    }
  }
}
