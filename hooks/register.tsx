import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, Filter, RunInfo, Step } from '../types'

const PANE = 'agent-watch'
// Bump a shape tag when its fields change: it declines what an earlier version stored.
const agents = atom({ plugin: 'agent-watch', key: 'agents' } as const, [], { shape: 'agents-7' })
const runs = atom({ plugin: 'agent-watch', key: 'runs' } as const, {}, { shape: 'runs-1' })
const open = atom({ plugin: 'agent-watch', key: 'open' } as const, [], { shape: 'open-1' })
const filter = atom({ plugin: 'agent-watch', key: 'filter' } as const, 'all', { shape: 'filter-1' })
const history = atom({ plugin: 'agent-watch', key: 'history' } as const, [], { shape: 'history-1' })
const compact = atom({ plugin: 'agent-watch', key: 'compact' } as const, false, { shape: 'compact-1' })
const tick = atom({ plugin: 'agent-watch', key: 'tick' } as const, 0, { shape: 'tick-1' })

// ---------- formatting ----------

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}
const dur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`
}
const num = (n: number) => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`)
// Every cost here is an estimate, so it reads as one: ~$0.42, or <$0.01.
const usd = (n: number) => (n < 0.01 ? '<$0.01' : `~$${n.toFixed(2)}`)
const BARS = '▁▂▃▄▅▆▇█'
const spark = (xs: number[]) => {
  const max = Math.max(...xs, 1)
  return xs.map(x => BARS[Math.min(7, Math.floor((x / max) * 7.99))]).join('')
}
const plain = (s: string) => s.replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]+/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const firstLine = (s: string) => s.split('\n').find(l => l.trim()) ?? ''
const lastLine = (s: string) => s.split('\n').filter(l => l.trim()).pop() ?? ''

// Paths read as their last two parts (~/a/b/c/d.ts → …/c/d.ts), so the file name stays in view.
const short = (s: string) =>
  s.replace(/\/home\/[^/\s'"]+/g, '~').replace(/(?:~\/|\/)(?:[^\s'"/;|&]+\/)+([^\s'"/;|&]+\/[^\s'"/;|&]+)/g, '…/$1')
const str = (v: unknown) => (typeof v === 'string' ? v : '')

// The part of a tool call that says what it is about, per tool.
const argOf = (tool: string, input: Record<string, unknown>) => {
  const path = short(str(input.file_path) || str(input.notebook_path) || str(input.path))
  const range = () => {
    const from = Number(input.offset) || 1
    const n = Number(input.limit)
    return n ? `  :${from}–${from + n - 1}` : input.offset ? `  :${from}–` : ''
  }
  switch (tool) {
    // The model's own one-line description beats a long command line.
    case 'Bash': return clip(str(input.description) || short(firstLine(str(input.command))), 160)
    case 'Read': return path + range()
    case 'Grep': return clip(`${str(input.pattern)}${path ? `  in ${path}` : ''}`, 160)
    case 'Glob': return clip(str(input.pattern) + (path ? `  in ${path}` : ''), 160)
    case 'WebFetch': return clip(str(input.url).replace(/^https?:\/\//, ''), 160)
    case 'Agent': case 'Task': return clip(str(input.description) || str(input.prompt), 160)
  }
  if (path) return path
  const key = ['command', 'pattern', 'url', 'query', 'description', 'prompt', 'skill', 'name'].find(k => typeof input[k] === 'string')
  return key ? clip(short(str(input[key])), 160) : ''
}

// Tools whose reply is boilerplate ("The file … has been updated"): their input says it all.
const QUIET = /^(Edit|Write|MultiEdit|NotebookEdit|TodoWrite)$/

const stripReminders = (s: string) => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')

// One line on what a call returned, from the text the model read.
const outOf = (tool: string, text: string | undefined) => {
  if (text === undefined) return undefined
  const lines = stripReminders(text).split('\n').filter(l => l.trim())
  const n = lines.length
  const head = lines[0] ?? ''
  if (QUIET.test(tool)) return undefined
  if (!n) return tool === 'Bash' ? 'no output' : undefined
  if (tool === 'Read') return `${n} line${n === 1 ? '' : 's'}`
  if (tool === 'Grep' || tool === 'Glob') {
    const found = head.match(/^Found (\d+) (\w+)/)
    if (found) return `${found[1] ?? ''} ${found[2] ?? ''}`
    return /^no (files|matches)/i.test(head) ? 'no matches' : `${n} result${n === 1 ? '' : 's'}`
  }
  const first = clip(short(head), 160)
  return n > 1 ? `${first}   +${n - 1} line${n === 2 ? '' : 's'}` : first
}

// Code drawn in a card takes tab and newline as its only control characters.
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
const head = (s: string, lines: number, chars: number) => clean(s).split('\n').slice(0, lines).join('\n').slice(0, chars)

// What an open card shows under a call: the full command, an edit as a diff, a written file's start.
const detailOf = (tool: string, input: Record<string, unknown>): Step['detail'] => {
  const path = str(input.file_path)
  if (tool === 'Bash' && str(input.description)) return { source: head(str(input.command), 20, 1500), language: 'bash' }
  if (tool === 'Edit' && (str(input.old_string) || str(input.new_string))) {
    const o = head(str(input.old_string), 30, 1200).split('\n')
    const n = head(str(input.new_string), 30, 1200).split('\n')
    return { source: [`@@ -1,${o.length} +1,${n.length} @@`, ...o.map(l => `-${l}`), ...n.map(l => `+${l}`)].join('\n'), format: 'diff', path }
  }
  if (tool === 'Write' && str(input.content)) return { source: head(str(input.content), 20, 1500), path }
  return undefined
}

// Big text only on the latest calls, so the state stays small.
const keepDetail = (steps: Step[]) =>
  steps.slice(-60).map((s, i, xs) => (i < xs.length - 30 && (s.detail || s.outText) ? { ...s, detail: undefined, outText: undefined } : s))

const stepTime = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms / 10) * 10)}ms` : dur(ms))

// Back-to-back calls of one tool on one target read as a single row with a count.
const collapse = (steps: Step[]) =>
  steps.reduce<{ s: Step; n: number }[]>((rows, s) => {
    const last = rows[rows.length - 1]
    if (last && !s.kind && !last.s.kind && last.s.status === 'ok' && s.status === 'ok' && last.s.tool === s.tool && last.s.arg.split('  :')[0] === s.arg.split('  :')[0]) {
      last.n += 1
      last.s = { ...s, ms: (last.s.ms ?? 0) + (s.ms ?? 0) }
    } else rows.push({ s, n: 1 })
    return rows
  }, [])
const toolName = (t: string) => t.replace(/^mcp__(.+?)__/, (_, s: string) => `${s.split(/[-_]/)[0]}·`)
const toolTone = (t: string) =>
  /^(Bash|BashOutput|KillShell|Monitor)$/.test(t) ? 'bashBorder'
  : /^(Read|Grep|Glob|LS|LSP|NotebookRead)$/.test(t) ? 'suggestion'
  : /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(t) ? 'success'
  : /^(WebFetch|WebSearch)$/.test(t) ? 'ide'
  : /^(Agent|Task|SendMessage|Workflow)$/.test(t) ? 'claude'
  : t.startsWith('mcp__') ? 'merged'
  : 'permission'

// ---------- cost estimate ----------

// List prices in $ per million tokens: input, output, cache read, 5-minute cache write (1.25x input).
// shortcut: prices as of 2026-11; 1-hour cache writes (2x input), fast mode, Haiku 5.5 prompts over 100K
// and partner clouds cost more or differently. Update the table when prices change.
const PRICES: [RegExp, number, number, number, number][] = [
  [/^(fable|mythos)-5-2/, 8, 40, 0.2, 10],
  [/^(fable|mythos)-5-1/, 10, 50, 0.25, 12.5],
  [/^(fable|mythos)-5\b/, 10, 50, 1, 12.5],
  [/^opus-5-5/, 4, 20, 0.2, 5],
  [/^opus-(5|4-[678])\b/, 5, 25, 0.5, 6.25],
  [/^sonnet-5-5/, 2, 10, 0.1, 2.5],
  [/^sonnet-5\b/, 2, 10, 0.2, 2.5],
  [/^sonnet-4-6/, 3, 15, 0.3, 3.75],
  [/^haiku-5-5/, 0.1, 0.5, 0.01, 0.125],
  [/^haiku-4-5/, 1, 5, 0.1, 1.25],
]
type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }
const priceOf = (model: string) => {
  const m = model.replace(/^claude-/, '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')
  return PRICES.find(([re]) => re.test(m))
}
const costOf = (model: string, u: Usage) => {
  const p = priceOf(model)
  return p && (u.input_tokens * p[1] + u.output_tokens * p[2] + u.cache_read_input_tokens * p[3] + u.cache_creation_input_tokens * p[4]) / 1e6
}

// ---------- state writes ----------

// The main conversation's own card.
const MAIN = 'main'

const blank = (id: string): AgentRow => ({
  id, label: id === MAIN ? 'Main session' : id.slice(0, 12), prompt: '', type: id === MAIN ? 'main' : 'agent', status: id === MAIN ? 'done' : 'running', activity: 'starting', activityAt: Date.now(),
  turns: 0, tools: 0, steps: [], said: '', thought: '', answer: '', outTokens: 0, inTok: 0, cacheRead: 0, cacheWrite: 0, ctx: 0, ctxHistory: [], startedAt: Date.now(),
})

async function patch($: EngineInterface, id: string, fn: (a: AgentRow) => AgentRow) {
  try {
    await update($, agents, list => {
      const base = list.some(a => a.id === id) ? list : [...list, blank(id)]
      const next = base.map(a => (a.id === id ? fn(a) : a))
      // Keep the newest 80, and the main card wherever it sits.
      return next.length > 80 ? next.filter((a, i) => a.id === MAIN || i >= next.length - 80) : next
    })
    const n = (await read($, agents)).filter(a => a.status === 'running' && a.id !== MAIN).length
    $.ui.status(n ? `◉ ${n} agent${n > 1 ? 's' : ''} working` : undefined)
  } catch {
    // display only: never fail the agent over it
  }
}

// Cost and context window come from the engine's own agent list; workflow agents are not on it.
async function poll($: EngineInterface) {
  const list = await read($, agents)
  if (!list.some(a => a.status === 'running')) return
  const info = new Map((await $.agent.list()).map(i => [i.id, i]))
  await update($, agents, all =>
    all.map(a => {
      // Older engines list no cost or context window: keep what we had.
      const i = info.get(a.id) as { cost?: { usd: number }; contextWindowSize?: number } | undefined
      return i ? { ...a, usd: i.cost?.usd ?? a.usd, ctxMax: i.contextWindowSize ?? a.ctxMax } : a
    }),
  )
  await update($, tick, t => t + 1)
}

// Agents the person stopped from the pane: their next tool calls and model requests end them.
const stopping = new Set<string>()
const STOPPED = 'Stopped from the agent-watch pane.'

// Agents started since nothing was running, for the toast when they have all ended.
const batch = new Set<string>()

// The main loop's running turn, which Stop on the main card cancels.
let mainTurn: string | undefined

async function stopAgent($: EngineInterface, id: string) {
  if (id === MAIN) {
    await patch($, id, a => ({ ...a, stopReq: true }))
    if (mainTurn) await $.turn.abort({ turnId: mainTurn }).catch(() => undefined)
    return
  }
  stopping.add(id)
  await patch($, id, a => ({ ...a, stopReq: true }))
  // A background agent is a task the engine can kill at once, its running tool included.
  // Others (workflow agents) end at their next tool call or model request, through the hooks below.
  await $.tool.call({ tool: 'TaskStop', task_id: id }).catch(() => undefined)
}

// A toast when an agent fails, and one when the last of a batch ends: the pane may be closed.
// A finished agent joins the history kept across sessions (the newest 50, slimmed down).
const HISTORY_KEY = 'history-1'
const isRow = (x: unknown): x is AgentRow =>
  typeof x === 'object' && x !== null && typeof (x as AgentRow).id === 'string' && typeof (x as AgentRow).label === 'string' && Array.isArray((x as AgentRow).steps)

async function remember($: EngineInterface, a: AgentRow) {
  const slim: AgentRow = {
    ...a,
    prompt: a.prompt.slice(0, 600),
    answer: a.answer.slice(0, 2000),
    ctxHistory: [],
    steps: a.steps.slice(-20).map(s => ({ ...s, detail: undefined, outText: undefined })),
  }
  const list = [...(await read($, history)).filter(h => h.id !== a.id), slim].slice(-50)
  await update($, history, () => list)
  await $.store.set(HISTORY_KEY, list)
}

async function announce($: EngineInterface, id: string) {
  if (id === MAIN) return
  const list = await read($, agents)
  const me = list.find(a => a.id === id)
  if (me && me.status !== 'running') await remember($, me).catch(() => {})
  if (me?.status === 'error') void $.ui.toast(`✗ ${me.label} failed`)
  if (list.some(a => a.status === 'running' && a.id !== MAIN) || batch.size === 0) return
  const ended = list.filter(a => batch.has(a.id))
  batch.clear()
  const bad = ended.filter(a => a.status === 'error').length
  const stopped = ended.filter(a => a.status === 'stopped').length
  const extra = [bad ? `${bad} failed` : '', stopped ? `${stopped} stopped` : ''].filter(Boolean).join(', ')
  const what = ended.length === 1 ? ended[0]?.label ?? 'Agent' : `All ${ended.length} agents`
  void $.ui.toast(`${bad ? '✗' : stopped === ended.length ? '■' : '✓'} ${what} finished${extra ? ` (${extra})` : ''}`)
}

// Workflow tool calls by id, so a run's agents can show the workflow's name.
const pendingRuns = new Map<string, RunInfo>()
let lastRun: RunInfo | undefined
const metaField = (script: string, key: string) => script.match(new RegExp(`${key}\\s*:\\s*(['"\`])((?:(?!\\1).)*)\\1`))?.[2] ?? ''

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'agent-watch', description: 'Open the live subagent activity pane' })
    void $.ui.open({ id: PANE, title: 'Agents' })
    const saved = await $.store.get(HISTORY_KEY).catch(() => undefined)
    if (Array.isArray(saved)) await update($, history, () => saved.filter(isRow).slice(-50))
    const dense = await $.store.get('compact').catch(() => undefined)
    if (typeof dense === 'boolean') await update($, compact, () => dense)
    // Redraw once a second while anything runs, so timers tick between events.
    $.clock.every(1000, () => void poll($).catch(() => {}))
    return next(e)
  })

  on('command.run', { command: 'agent-watch' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Agents' })
    return { text: 'Agents pane opened.' }
  })

  // The main loop's turns drive the main card.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      mainTurn = e.turnId
      await patch($, MAIN, a => ({ ...a, status: 'running', stopReq: false, activity: 'starting', activityAt: Date.now(), startedAt: Date.now(), ms: undefined }))
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (!r.agentId) return r
    const run = e.workflow?.runId
    // A resumed run may carry no call id: fall back to the latest Workflow call.
    const known = pendingRuns.get(e.tool_use_id) ?? lastRun
    if (run && known) await update($, runs, all => (all[run] ? all : { ...all, [run]: known })).catch(() => {})
    batch.add(r.agentId)
    await patch($, r.agentId, a => ({
      ...a,
      parent: e.parentAgentId,
      label: clip(e.name || e.description || firstLine(e.prompt), 90),
      prompt: e.prompt.trim().slice(0, 3000),
      type: e.workflow ? 'workflow' : e.fork ? 'fork' : e.subagentType,
      model: r.model,
      run,
      runIdx: e.workflow?.agentIndex,
      status: 'running',
      activity: 'starting',
      activityAt: Date.now(),
      startedAt: Date.now(),
    }))
    return r
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId ?? MAIN
    if (id === MAIN) {
      if (e.tool === 'Workflow') {
        const script = e.script ?? ''
        lastRun = {
          name: e.title || e.name || metaField(script, 'name') || 'Workflow',
          description: e.description || metaField(script, 'description'),
        }
        pendingRuns.set(e.tool_use_id, lastRun)
      }
    }
    if (stopping.has(id)) return { deny: STOPPED }
    const input = e as unknown as Record<string, unknown>
    const prose = (e.tool === 'Bash' && str(input.description) !== '') || e.tool === 'Agent'
    const step: Step = { id: e.tool_use_id, tool: e.tool, arg: argOf(e.tool, input), prose, detail: detailOf(e.tool, input), status: 'run', at: Date.now() }
    await patch($, id, a => ({ ...a, tools: a.tools + 1, activity: 'tool', activityAt: Date.now(), steps: keepDetail([...a.steps, step]) }))
    const ran = await next(e)
    const status: Step['status'] = ran.deny !== undefined ? 'deny' : ran.isError ? 'error' : 'ok'
    const note = ran.deny ?? (ran.isError ? ran.text ?? '' : '')
    await patch($, id, a => ({
      ...a,
      activity: 'waiting',
      activityAt: Date.now(),
      steps: a.steps.map(s => (s.id === step.id ? { ...s, status, ms: Date.now() - s.at, note: note ? clip(note, 240) : undefined, out: status === 'ok' ? outOf(e.tool, ran.text) : undefined, outText: status === 'ok' && !QUIET.test(e.tool) && e.tool !== 'Read' && ran.text ? head(stripReminders(ran.text).trim(), 10, 900) : undefined } : s)),
    }))
    return ran
  })

  // Follow the stream: thinking, writing (with the live line), tokens and context.
  on('turn.step', async function* ($, e, next) {
    const id = e.agentId ?? MAIN
    if (stopping.has(id)) return { turnId: e.turnId, index: e.index, answer: STOPPED, toolUses: [], stopReason: 'end_turn' as const, usage: null }
    void patch($, id, a => ({ ...a, model: e.model, turns: a.turns + 1, activity: 'waiting', activityAt: Date.now() }))
    const it = next(e)
    let buf = ''
    let thinking = ''
    let last = 0
    let lastThought = 0
    for (;;) {
      const r = await it.next()
      if (r.done) {
        const u = r.value.usage
        const said = clip(lastLine(buf), 220)
        // What it wrote before calling tools joins its timeline; a final answer is the result instead.
        const words = clip(plain(buf), 400)
        const say: Step[] = words && r.value.toolUses.length ? [{ id: `say-${e.turnId}-${e.index}`, kind: 'say', tool: '', arg: words, status: 'ok', at: Date.now() }] : []
        await patch($, id, a => {
          if (!u) return { ...a, said: said || a.said, steps: keepDetail([...a.steps, ...say]) }
          const ctx = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens
          const cost = costOf(u.model || e.model, u)
          return {
            ...a,
            said: said || a.said,
            steps: keepDetail([...a.steps, ...say]),
            outTokens: a.outTokens + u.output_tokens,
            inTok: a.inTok + u.input_tokens,
            cacheRead: a.cacheRead + u.cache_read_input_tokens,
            cacheWrite: a.cacheWrite + u.cache_creation_input_tokens,
            estUsd: cost === undefined ? a.estUsd : (a.estUsd ?? 0) + cost,
            ctx,
            ctxHistory: [...a.ctxHistory, ctx].slice(-24),
          }
        })
        return r.value
      }
      const c = r.value
      if (c.kind === 'thinking') {
        thinking += c.text
        if (Date.now() - lastThought > 500) {
          lastThought = Date.now()
          const thought = clip(lastLine(thinking), 200)
          void patch($, id, a => ({ ...a, thought, activity: 'thinking', activityAt: a.activity === 'thinking' ? a.activityAt : Date.now() }))
        }
      }
      if (c.kind === 'text') {
        buf += c.text
        if (Date.now() - last > 350) {
          last = Date.now()
          const said = clip(lastLine(buf), 220)
          void patch($, id, a => ({ ...a, said, activity: 'writing', activityAt: a.activity === 'writing' ? a.activityAt : Date.now() }))
        }
      }
      yield c
    }
  })

  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    const id = e.agentId ?? MAIN
    if (id === MAIN) {
      // The main card goes idle; its answer is already in the chat.
      await patch($, MAIN, a => ({
        ...a,
        status: e.reason === 'error' ? 'error' : 'done',
        stopReq: false,
        ms: Date.now() - a.startedAt,
        steps: a.steps.map(s => (s.status === 'run' ? { ...s, status: 'ok' } : s)),
      }))
    } else {
      const wasStopped = stopping.delete(id)
      await patch($, id, a => ({
        ...a,
        status: wasStopped || a.stopReq ? 'stopped' : e.reason === 'answer' ? 'done' : 'error',
        stopReq: false,
        answer: e.answer.trim().slice(0, 6000) || (e.reason === 'answer' ? '' : `Stopped: ${e.reason}`),
        ms: Date.now() - a.startedAt,
        steps: a.steps.map(s => (s.status === 'run' ? { ...s, status: 'ok' } : s)),
      }))
      await announce($, id).catch(() => {})
    }
    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Markdown, Code } = $.ui.resolve(e)
    const frame = SPIN[(await read($, tick)) % SPIN.length]
    const all = await read($, agents)
    const runInfo = await read($, runs)
    const expanded = new Set(await read($, open))
    const view = await read($, filter)
    const isCompact = await read($, compact)
    const past = await read($, history)
    const now = Date.now()
    const isDesktop = e.surface === 'desktop'

    const tone = { running: 'warning', done: 'success', error: 'error', stopped: 'inactive' } as const
    const dot = { running: frame, done: '✓', error: '✗', stopped: '■' } as const
    const toggle = (id: string) => () => update($, open, ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]))
    const setView = (f: Filter) => () => update($, filter, () => f)
    const clearDone = () => update($, agents, xs => xs.filter(a => a.status === 'running' || a.id === MAIN))
    const setCompact = () => {
      void $.store.set('compact', !isCompact).catch(() => {})
      return update($, compact, () => !isCompact)
    }
    const clearHistory = async () => {
      await $.store.set(HISTORY_KEY, [])
      await update($, history, () => [])
    }

    // The main card stands apart: it counts in none of the agent totals.
    const main = all.find(a => a.id === MAIN)
    const subs = all.filter(a => a.id !== MAIN)
    const running = subs.filter(a => a.status === 'running')
    const failed = subs.filter(a => a.status === 'error')
    const done = subs.filter(a => a.status === 'done')
    const totalOut = subs.reduce((s, a) => s + a.outTokens, 0)
    // The engine's own figure where it has one, else ours; both are estimates.
    const costOfRow = (a: AgentRow) => a.usd ?? a.estUsd
    const totalUsd = subs.reduce((s, a) => s + (costOfRow(a) ?? 0), 0)
    const shown = view === 'running' ? running : view === 'failed' ? failed : subs
    const earlier = past.filter(h => !all.some(a => a.id === h.id)).reverse()

    // A model request with no reply for this long reads as stuck.
    const isSlow = (a: AgentRow) => a.activity === 'waiting' && now - a.activityAt > 90_000
    const activityText = (a: AgentRow) => {
      if (a.stopReq) return 'Stopping…'
      const t = dur(now - a.activityAt)
      const cur = [...a.steps].reverse().find(s => s.status === 'run')
      switch (a.activity) {
        case 'starting': return `Starting · ${t}`
        case 'waiting': return isSlow(a) ? `No reply from the model for ${t}` : `Waiting for model · ${t}`
        case 'thinking': return `Thinking · ${t}`
        case 'writing': return `Writing · ${t}`
        case 'tool': return cur ? `Running ${toolName(cur.tool)} · ${t}` : `Running tools · ${t}`
      }
    }

    const stepRow = ({ s, n }: { s: Step; n: number }, isLive: boolean, showOut: boolean, isOpen: boolean) =>
      s.kind === 'say' ? (
        <Box flexDirection="row" gap={1}>
          <Text color="claude">“</Text>
          <Box flexGrow={1} flexShrink={1} width={0} minWidth={0} overflow="hidden">
            <Text italic color="claude" dimColor={!isLive} wrap={isOpen ? 'wrap' : 'truncate-end'}>{s.arg}</Text>
          </Box>
        </Box>
      ) : (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text color={s.status === 'run' ? 'warning' : s.status === 'ok' ? 'subtle' : 'error'}>
            {s.status === 'run' ? '▸' : s.status === 'ok' ? '✓' : '✗'}
          </Text>
          <Text mono weight="semibold" color={toolTone(s.tool)}>{toolName(s.tool)}</Text>
          {/* width 0 lets the argument shrink and truncate, keeping the time column in view */}
          <Box flexGrow={1} flexShrink={1} width={0} minWidth={0} overflow="hidden">
            <Text mono={!s.prose} dimColor={!isLive} wrap="truncate-end">{n > 1 ? s.arg.split('  :')[0] : s.arg}</Text>
          </Box>
          {n > 1 && <Text size="footnote" tabular color="claude">×{n}</Text>}
          <Text size="footnote" tabular color={s.status === 'run' ? 'warning' : 'inactive'}>
            {s.status === 'run' ? dur(now - s.at) : s.ms !== undefined ? stepTime(s.ms) : ''}
          </Text>
        </Box>
        {showOut && s.out && (
          <Box paddingLeft={2}>
            <Text size="footnote" mono dimColor wrap="truncate-end">↳ {s.out}</Text>
          </Box>
        )}
        {s.note && (
          <Box paddingLeft={2}>
            <Text size="footnote" color="error" wrap={isOpen ? 'wrap' : 'truncate-end'}>{s.status === 'deny' ? 'denied: ' : ''}{s.note}</Text>
          </Box>
        )}
        {isOpen && s.detail && (
          <Box paddingLeft={2} marginTop={1}>
            <Code source={s.detail.source} format={s.detail.format} language={s.detail.language} path={s.detail.path || undefined} wrap={s.detail.format === 'diff' ? 'truncate-end' : 'wrap'} />
          </Box>
        )}
        {isOpen && s.outText && (
          <Box paddingLeft={2} marginTop={1}>
            <Code source={s.outText} wrap="truncate-end" />
          </Box>
        )}
      </Box>
    )

    const meta = (a: AgentRow) => {
      const parts = [a.type, a.model?.replace(/^claude-/, '').replace(/\[.*\]$/, ''), `${a.turns} turn${a.turns === 1 ? '' : 's'}`, `${a.tools} tool${a.tools === 1 ? '' : 's'}`]
      if (a.outTokens) parts.push(`${num(a.outTokens)} out`)
      const cost = costOfRow(a)
      if (cost !== undefined) parts.push(usd(cost))
      return parts.filter(Boolean).join('  ·  ')
    }

    const contextRow = (a: AgentRow) => {
      const pct = a.ctxMax ? Math.round((a.ctx / a.ctxMax) * 100) : undefined
      // Where the time went: tool calls (run one after another, mostly) versus the model.
      const toolMs = a.steps.reduce((t, s) => t + (s.ms ?? (s.status === 'run' ? now - s.at : 0)), 0)
      const total = a.ms ?? now - a.startedAt
      // Under a second of tool time says nothing: leave the split out.
      const showTime = toolMs >= 1000
      if (!a.ctx && !showTime) return null
      return (
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          {a.ctx > 0 && <Text size="footnote" dimColor>context</Text>}
          {a.ctx > 0 && <Text size="footnote" mono dimColor={pct === undefined || pct <= 80} color={pct !== undefined && pct > 80 ? 'error' : 'claude'}>{spark(a.ctxHistory)}</Text>}
          {a.ctx > 0 && <Text size="footnote" tabular dimColor>{num(a.ctx)}{pct !== undefined ? ` · ${pct}%` : ''}</Text>}
          {a.ctx > 0 && showTime && <Text size="footnote" dimColor>  ·  </Text>}
          {showTime && (
            <Text size="footnote" tabular dimColor>
              tools {dur(toolMs)} · model {dur(Math.max(0, total - toolMs))}
            </Text>
          )}
        </Box>
      )
    }

    const card = (a: AgentRow, depth = 0): JSX.Element => {
      const isOpen = expanded.has(a.id)
      const isLive = a.status === 'running'
      const elapsed = a.ms ?? now - a.startedAt
      const rows = collapse(isOpen || isLive ? a.steps : a.steps.filter(s => s.status !== 'ok' && !s.kind))
      const steps = isOpen ? rows : rows.slice(isLive ? -6 : -2)
      const hidden = a.steps.length - steps.reduce((t, r) => t + r.n, 0)
      const kids = shown.filter(c => c.parent === a.id)
      return (
        <Box key={`c-${a.id}`} flexDirection="column" marginLeft={depth ? 2 : 0} borderStyle="round" borderColor={tone[a.status]} borderDimColor={!isLive} overflow="hidden" paddingX={2} paddingY={1} gap={1} hover={{ borderDimColor: false }}>
          <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={2}>
            <Box flexShrink={1} minWidth={0} overflow="hidden" flexDirection="row" gap={1}>
              <Text color={tone[a.status]} weight="bold">{dot[a.status]}</Text>
              {a.runIdx !== undefined && <Text tabular dimColor>#{a.runIdx}</Text>}
              <Text size="heading" weight="semibold" wrap="truncate-end">{a.label}</Text>
            </Box>
            <Text tabular weight={isLive ? 'semibold' : 'regular'} color={isLive ? 'warning' : 'inactive'}>{dur(elapsed)}</Text>
          </Box>
          {isLive && <Text color={isSlow(a) ? 'error' : 'warning'}>{activityText(a)}</Text>}
          </Box>
          <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={2}>
            <Box flexShrink={1} minWidth={0} overflow="hidden"><Text size="footnote" dimColor wrap="truncate-end">{meta(a)}</Text></Box>
            <Box flexDirection="row" gap={2}>
              {isLive && (
                <Button key={`stop-${a.id}`} plain dimColor={a.stopReq} label={a.stopReq ? 'Stopping…' : '■ Stop'} onPress={() => (a.stopReq ? undefined : stopAgent($, a.id))} />
              )}
              {!isLive && a.answer !== '' && (
                <Button key={`cp-${a.id}`} plain dimColor label="Copy" onPress={press => void $.ui.copy({ text: a.answer, surface: press.surface })} />
              )}
              <Button key={`t-${a.id}`} plain dimColor label={isOpen ? 'Less' : 'More'} onPress={toggle(a.id)} />
            </Box>
          </Box>
          {(isLive || isOpen) && contextRow(a)}
          </Box>
          {steps.length > 0 && (
            <Box flexDirection="column" gap={1}>
              {hidden > 0 && (
                <Box paddingLeft={2}>
                  <Button key={`h-${a.id}`} plain dimColor label={`${hidden} ${isLive ? 'earlier' : 'more'} step${hidden === 1 ? '' : 's'} ▸`} onPress={toggle(a.id)} />
                </Box>
              )}
              {steps.map((r, i) => stepRow(r, isLive && i === steps.length - 1, isOpen || (isLive && i >= steps.length - 2), isOpen))}
            </Box>
          )}
          {isLive && a.activity === 'thinking' && a.thought !== '' ? (
            <Box><Text italic dimColor wrap="wrap">∴ {a.thought}</Text></Box>
          ) : isLive && a.activity === 'writing' && a.said !== '' ? (
            <Box><Text italic color="claude" wrap="wrap">“{a.said}”</Text></Box>
          ) : null}
          {!isLive && a.answer !== '' && !isOpen && (
            <Box><Text dimColor wrap="wrap">{clip(plain(a.answer), 240)}</Text></Box>
          )}
          {isOpen && a.prompt !== '' && (
            <Box flexDirection="column" gap={1}>
              <Text size="caption" weight="semibold" dimColor>TASK</Text>
              <Text dimColor wrap="wrap">{a.prompt}</Text>
            </Box>
          )}
          {isOpen && a.answer !== '' && (
            <Box flexDirection="column" gap={1}>
              <Text size="caption" weight="semibold" dimColor>RESULT</Text>
              {isDesktop ? <Markdown text={a.answer} /> : <Text wrap="wrap">{a.answer}</Text>}
            </Box>
          )}
          {kids.length > 0 && (
            <Box flexDirection="column" gap={2}>{kids.map(k => card(k, depth + 1))}</Box>
          )}
        </Box>
      )
    }

    // One line for an agent: what it is doing now, or how it ended.
    const nowLine = (a: AgentRow) => {
      if (a.status === 'running') {
        const cur = [...a.steps].reverse().find(s => !s.kind && s.status === 'run')
        return a.activity === 'tool' && cur ? `${toolName(cur.tool)}  ${cur.arg}` : activityText(a)
      }
      if (a.id === MAIN) return 'Idle'
      const bad = [...a.steps].reverse().find(s => s.status === 'error' || s.status === 'deny')
      return a.status === 'error' && bad?.note ? bad.note : clip(plain(a.answer), 200) || (a.status === 'stopped' ? 'Stopped' : '')
    }
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const when = (t: number) => {
      const d = new Date(t)
      return `${MON[d.getMonth()] ?? ''} ${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    }
    const compactRow = (a: AgentRow, right = dur(a.ms ?? now - a.startedAt)) => (
      <Box key={`k-${a.id}`} flexDirection="row" gap={1} alignItems="center" hover={{ backgroundColor: 'promptBorder' }}>
        <Button key={`o-${a.id}`} plain dimColor label="▸" onPress={toggle(a.id)} />
        <Box flexGrow={2} flexShrink={1} width={0} minWidth={0} overflow="hidden" flexDirection="row" gap={1}>
          <Text color={tone[a.status]} weight="bold">{dot[a.status]}</Text>
          {a.runIdx !== undefined && <Text tabular dimColor>#{a.runIdx}</Text>}
          <Box flexShrink={1} minWidth={0} overflow="hidden"><Text weight="semibold" wrap="truncate-end">{a.label}</Text></Box>
        </Box>
        <Box flexGrow={3} flexShrink={1} width={0} minWidth={0} overflow="hidden">
          <Text size="footnote" color={a.status === 'running' ? 'warning' : a.status === 'error' ? 'error' : undefined} dimColor={a.status === 'done' || a.status === 'stopped'} wrap="truncate-end">{nowLine(a)}</Text>
        </Box>
        <Text size="footnote" tabular dimColor>{right}</Text>
      </Box>
    )
    // In compact mode an agent is a row until opened; an idle main card is always a row.
    const item = (a: AgentRow) =>
      !expanded.has(a.id) && (isCompact || (a.id === MAIN && a.status !== 'running')) ? compactRow(a) : card(a)
    const listGap = isCompact ? 1 : 2

    const order = (xs: AgentRow[]) =>
      [...xs].sort((p, q) => Number(q.status === 'running') - Number(p.status === 'running') || (p.runIdx ?? 0) - (q.runIdx ?? 0) || q.startedAt - p.startedAt)

    // Workflow agents grouped by run, newest run first; top-level subagents after.
    const top = shown.filter(a => !a.parent || !shown.some(p => p.id === a.parent))
    const byRun = new Map<string, AgentRow[]>()
    for (const a of top) if (a.run) byRun.set(a.run, [...(byRun.get(a.run) ?? []), a])
    const solo = top.filter(a => !a.run)

    const runGroup = ([run, members]: [string, AgentRow[]]) => {
      const info = runInfo[run]
      const fin = members.filter(m => m.status !== 'running').length
      const bad = members.filter(m => m.status === 'error').length
      const isDone = fin === members.length
      const t0 = Math.min(...members.map(m => m.startedAt))
      const t1 = isDone ? Math.max(...members.map(m => m.startedAt + (m.ms ?? 0))) : now
      const name = info?.name ?? 'Workflow'
      return (
        <Box key={`r-${run}`} flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Box flexShrink={1} minWidth={0} overflow="hidden" flexDirection="row" gap={1}>
                <Text color={isDone ? (bad ? 'error' : 'success') : 'claude'} weight="bold">{isDone ? (bad ? '✗' : '✓') : '◆'}</Text>
                <Text weight="bold" wrap="truncate-end">{name}</Text>
              </Box>
              <Box flexDirection="row" gap={2} alignItems="center">
                <Text size="caption" tabular dimColor>{fin}/{members.length} · {dur(t1 - t0)}</Text>
                {isDone && <Button key={`g-${run}`} plain dimColor label={expanded.has(`run:${run}`) ? 'Hide' : `Show ${members.length}`} onPress={toggle(`run:${run}`)} />}
              </Box>
            </Box>
            {info?.description ? <Text size="caption" dimColor wrap="truncate-end">{info.description}</Text> : <Text size="caption" mono dimColor>{run}</Text>}
          </Box>
          <Box flexDirection="row" gap={1}>
            {[...members].sort((p, q) => (p.runIdx ?? 0) - (q.runIdx ?? 0)).map(m => (
              <Box key={`s-${m.id}`} flexGrow={1} flexShrink={1} width={0} backgroundColor={m.status === 'running' ? 'promptBorder' : tone[m.status]}>
                <Text size="caption"> </Text>
              </Box>
            ))}
          </Box>
          {/* A finished run folds to its header; Show opens it again. */}
          {(!isDone || expanded.has(`run:${run}`)) && <Box flexDirection="column" gap={listGap}>{order(members).map(item)}</Box>}
        </Box>
      )
    }

    const chip = (f: Filter, label: string, hotkey: string) => (
      <Button key={`f-${f}`} hotkey={hotkey} variant={view === f ? 'primary' : 'secondary'} label={label} onPress={setView(f)} />
    )

    return (
      <Box flexDirection="column" gap={2}>
        {subs.length > 0 && (
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={2}>
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text color={running.length ? 'warning' : failed.length ? 'error' : 'success'} weight="bold">
                {running.length ? frame : failed.length ? '✗' : '✓'}
              </Text>
              <Text weight="semibold" wrap="truncate-end">
                {running.length
                  ? `${running.length} agent${running.length === 1 ? '' : 's'} working`
                  : failed.length ? `${failed.length} failed` : 'All agents done'}
              </Text>
            </Box>
            <Text size="caption" tabular dimColor>
              {[totalOut ? `${num(totalOut)} tokens out` : '', totalUsd ? `${usd(totalUsd)} est.` : ''].filter(Boolean).join('  ·  ')}
            </Text>
          </Box>
        )}
        {subs.length > 0 && (
          <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
            {chip('all', `All ${subs.length}`, '1')}
            {chip('running', `Working ${running.length}`, '2')}
            {chip('failed', `Failed ${failed.length}`, '3')}
            <Box flexGrow={1} />
            <Button key="compact" hotkey="c" plain dimColor label={isCompact ? 'Cards' : 'Compact'} onPress={setCompact} />
            {done.length + failed.length > 0 && <Button key="clear" plain dimColor label="Clear finished" onPress={clearDone} />}
          </Box>
        )}
        {main && view !== 'failed' && (view === 'all' || main.status === 'running') && item(main)}
        {subs.length === 0 && (
          <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={2} paddingY={1} alignItems="center">
            <Text color="claude" weight="bold">◇</Text>
            <Text weight="semibold">No agents yet</Text>
            <Text size="caption" dimColor>Subagents and workflow agents show up here live:</Text>
            <Text size="caption" dimColor>every tool call, what they're writing, tokens and results.</Text>
          </Box>
        )}
        {subs.length > 0 && shown.length === 0 && <Text dimColor>Nothing {view === 'running' ? 'working' : 'failed'} right now.</Text>}
        {[...byRun.entries()].reverse().map(runGroup)}
        {solo.length > 0 && byRun.size > 0 && <Text weight="bold">Subagents</Text>}
        <Box flexDirection="column" gap={listGap}>{order(solo).map(item)}</Box>
        {earlier.length > 0 && (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between" alignItems="center">
              <Button key="history" plain label={`${expanded.has('history') ? '▾' : '▸'} History · ${earlier.length} earlier agent${earlier.length === 1 ? '' : 's'}`} onPress={toggle('history')} />
              {expanded.has('history') && <Button key="history-clear" plain dimColor label="Clear history" onPress={clearHistory} />}
            </Box>
            {expanded.has('history') && (
              <Box flexDirection="column" gap={1}>{earlier.map(h => (expanded.has(h.id) ? card(h) : compactRow(h, when(h.startedAt))))}</Box>
            )}
          </Box>
        )}
      </Box>
    )
  })
}
