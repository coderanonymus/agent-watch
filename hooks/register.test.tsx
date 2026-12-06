import { expect, test } from 'claude-code/testing'

declare const console: { log: (s: string) => void }

const PANE = {
  plugin: 'agent-watch',
  component: 'Pane',
  requestId: 'agent-watch',
  props: {
    title: 'Agents',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const spawnBase = { provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false } as const
const usage = { model: 'claude-haiku-5-5', input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 9000, cache_creation_input_tokens: 800 }

test('the pane follows subagents and a workflow run', async ($, on) => {
  let next = 0
  const ids = ['a1', 'w1', 'w2', 'w3']
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: ids[next++] }))
  on('agent.list', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.copy', () => ({ value: { isCopied: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('tool.call', (_, e) => {
    const input = e as { command?: string; file_path?: string }
    if (input.command === 'false') return { isError: true, result: null, text: 'exit code 1: no such file' }
    if (e.tool === 'Read') return { result: {}, text: '1\tconst a = 1\n2\tconst b = 2\n3\texport { a, b }' }
    return { result: {}, text: 'src/login.ts:12: login()\nsrc/auth.ts:3: login' }
  })
  on('turn.step', async function* (_, e) {
    yield { kind: 'thinking', index: 0, text: 'The refresh path is the likely culprit.', ref: 0 }
    yield { kind: 'text', index: 1, text: 'Checking the auth handler for the token refresh.\n', ref: 0 }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [{ id: 'u1', name: 'Read', input: {} }], stopReason: 'tool_use', usage }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))

  // A plain subagent with a few steps, still running.
  await $.agent.spawn({ ...spawnBase, tool_use_id: 't1', prompt: 'find the bug', description: 'Hunt auth bug', subagentType: 'Explore' })
  for await (const _ of $.turn.step({ turnId: 'x', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'a1' })) void _
  await $.tool.call({ tool: 'Read', file_path: '/home/user/app/src/auth/refresh.ts', agentId: 'a1' })
  await $.tool.call({ tool: 'Bash', command: 'grep -rn login src', agentId: 'a1' })
  await $.tool.call({ tool: 'Read', file_path: '/home/user/app/src/auth/session.ts', offset: 1, limit: 120, agentId: 'a1' })
  await $.tool.call({ tool: 'Read', file_path: '/home/user/app/src/auth/session.ts', offset: 121, limit: 120, agentId: 'a1' })
  await $.tool.call({ tool: 'Bash', command: 'D=/tmp/claude-1000/bundled-skills/2.1.330/af1d44dd0ebf088b2a141ef7db15281c/plugin-authoring/types; grep -n Pane $D/claude-code.d.ts | head', description: 'Find the Pane props in the API types', agentId: 'a1' })
  await $.tool.call({ tool: 'Edit', file_path: '/home/user/app/src/auth/refresh.ts', old_string: 'if (expired) return', new_string: 'if (expired) return refresh()', agentId: 'a1' })
  // A main-loop call belongs to the main card, not to an agent.
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  // A workflow run: one done, one failed step, one still going.
  await $.tool.call({ tool: 'Workflow', script: "export const meta = { name: 'review-changes', description: 'Review the diff' }" })
  const wf = (i: number, d: string) => $.agent.spawn({ ...spawnBase, tool_use_id: 'wf-call', prompt: d, description: d, subagentType: 'general-purpose', workflow: { runId: 'wf_abc123', agentIndex: i } })
  await wf(1, 'review:bugs')
  await wf(2, 'review:perf')
  await wf(3, 'verify:auth.ts')
  await $.tool.call({ tool: 'Read', file_path: '/home/user/app/auth.ts', agentId: 'w1' })
  await $.turn.complete({ answer: 'Found **2** real bugs in auth.ts.', durationMs: 9000, isAborted: false, turnId: 't', agentId: 'w1', reason: 'answer' })
  await $.tool.call({ tool: 'Bash', command: 'false', agentId: 'w2' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Print the drawn tree for the HTML preview.
  console.log('TREE::' + JSON.stringify(await ui.drawn()))

  expect((await ui.find({ type: 'Text', text: /^Hunt auth bug$/ }))?.text).toBe('Hunt auth bug')
  expect((await ui.find({ type: 'Text', text: /grep -rn login/ }))?.text).toBe('grep -rn login src')
  expect(await ui.find({ type: 'Text', text: /^review-changes$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /exit code 1/ }))?.text).toContain('no such file')
  expect(await ui.find({ type: 'Text', text: /^ls$/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Main session$/ }))?.text).toBe('Main session')
  expect((await ui.find({ type: 'Button', text: /^All 4$/ }))).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /session\.ts/ }))?.text).toBe('…/auth/session.ts')
  expect((await ui.find({ type: 'Text', text: /^×2$/ }))?.text).toBe('×2')
  expect((await ui.find({ type: 'Text', text: /Pane props/ }))?.text).toBe('Find the Pane props in the API types')
  // The last steps of a running agent show what they returned.
  expect((await ui.find({ type: 'Text', text: /↳ src\/login/ }))?.text).toBe('↳ src/login.ts:12: login()   +1 line')

  // The terminal draws the same tree.
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await term.find({ type: 'Text', text: /^Hunt auth bug$/ }))?.text).toBe('Hunt auth bug')
  await term.unmount()

  // What the agent wrote before its calls sits in its timeline.
  expect((await ui.find({ type: 'Text', text: /^Checking the auth handler/ }))?.text).toBe('Checking the auth handler for the token refresh.')
  // An open card shows the full command and the edit as a diff.
  await ui.press({ key: 't-a1' })
  const codes = await ui.findAll({ type: 'Code' })
  expect((await ui.find({ type: 'Text', text: /↳ 3 lines/ }))?.text).toBe('↳ 3 lines')
  expect(codes.some(c => JSON.stringify(c).includes('grep -n Pane'))).toBe(true)
  expect(codes.some(c => JSON.stringify(c).includes('+if (expired) return refresh()'))).toBe(true)
  await ui.press({ key: 't-a1' })

  // Filters narrow the list.
  await ui.press({ key: 'f-failed' })
  expect(await ui.find({ type: 'Text', text: /^Hunt auth bug$/ })).toBeUndefined()
  await ui.unmount()
})

test('Stop ends a running agent: its task is stopped and its next calls are refused', async ($, on) => {
  const stopped: string[] = []
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string }).text))
    return { value: undefined }
  })
  on('agent.spawn', () => ({ model: 'm', agentId: 'b1' }))
  on('agent.list', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskStop') stopped.push(String((e as { task_id?: string }).task_id))
    return { result: {} }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))

  await $.agent.spawn({ ...spawnBase, tool_use_id: 't9', prompt: 'long job', description: 'Long job', subagentType: 'general-purpose' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'stop-b1' })
  expect(stopped).toEqual(['b1'])
  expect((await ui.find({ type: 'Text', text: /Stopping/ }))).toBeDefined()

  const ran = await $.tool.call({ tool: 'Bash', command: 'echo next', agentId: 'b1' })
  expect(ran.deny).toBe('Stopped from the agent-watch pane.')

  await $.turn.complete({ answer: '', durationMs: 10, isAborted: true, turnId: 't', agentId: 'b1', reason: 'aborted' })
  expect(await ui.find({ type: 'Button', text: /Stop/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^■$/ }))?.text).toBe('■')
  expect(toasts).toEqual(['■ Long job finished (1 stopped)'])
  await ui.unmount()
})

test('main card, cost estimate, compact rows and history', async ($, on) => {
  const stored: Record<string, unknown> = {}
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'c1' }))
  on('agent.list', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    const { key, value } = e as { key: string; value: unknown }
    stored[key] = value
    return { value: undefined }
  })
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { ...usage, model: 'claude-opus-5-5' } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))

  // The main loop's turn shows on its own card while it runs.
  await $.turn.start({ text: 'run the tests', turnId: 'm1' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Main session$/ }))?.text).toBe('Main session')
  expect((await ui.find({ type: 'Text', text: /^npm test$/ }))?.text).toBe('npm test')
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 'm1', reason: 'answer' })
  expect((await ui.find({ type: 'Text', text: /^Idle$/ }))?.text).toBe('Idle')

  // A workflow-style agent with no engine cost gets an estimate from its tokens:
  // 1200 in x $4 + 340 out x $20 + 9000 cache read x $0.20 + 800 cache write x $5, per million = $0.0174.
  await $.agent.spawn({ ...spawnBase, tool_use_id: 't5', prompt: 'p', description: 'Estimate me', subagentType: 'general-purpose' })
  for await (const _ of $.turn.step({ turnId: 'c', index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId: 'c1' })) void _
  expect((await ui.find({ type: 'Text', text: /Estimate me/ }))).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /~\$0\.02/ }))?.text).toContain('~$0.02')

  // Compact mode: one row per agent, opened by its ▸.
  await ui.press({ key: 'compact' })
  expect(await ui.find({ type: 'Button', text: /Stop/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Estimate me$/ }))?.text).toBe('Estimate me')
  expect(stored.compact).toBe(true)

  // A finished agent is kept in the store, and shows under History once cleared from the list.
  await $.turn.complete({ answer: 'all good', durationMs: 9, isAborted: false, turnId: 'c', agentId: 'c1', reason: 'answer' })
  expect(Array.isArray(stored['history-1']) && (stored['history-1'] as { id: string }[]).some(h => h.id === 'c1')).toBe(true)
  await ui.press({ key: 'clear' })
  await ui.press({ key: 'history' })
  expect((await ui.find({ type: 'Text', text: /^Estimate me$/ }))?.text).toBe('Estimate me')
  await ui.unmount()
})
