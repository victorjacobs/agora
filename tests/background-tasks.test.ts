import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import BackgroundTasks from '../src/BackgroundTasks.vue'
import type { BackgroundTask } from '../src/hermes/tasks'

let cleanup = () => {}
afterEach(() => { cleanup(); document.body.innerHTML = '' })

function mount(tasks: BackgroundTask[], connected = true, error = '') {
  const props = reactive({ tasks, connected, error })
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(BackgroundTasks, props) })
  app.mount(host)
  cleanup = () => app.unmount()
  return { host, props }
}

function group(host: HTMLElement) {
  return host.querySelector<HTMLDetailsElement>('.background-tasks > details')!
}

describe('compact subagent disclosure', () => {
  it('starts as one collapsed native disclosure per supplied group', () => {
    const { host } = mount([
      { key: 'one', goal: 'Inspect the frontend', status: 'running' },
      { key: 'two', goal: 'Inspect the backend', status: 'queued' },
    ])
    expect(group(host)).not.toBeNull()
    expect(group(host).open).toBe(false)
    expect(host.querySelector('.background-tasks')?.getAttribute('aria-label')).toBe('Background tasks')
    expect(group(host).querySelector(':scope > summary')?.textContent).toContain('Subagents')
    expect(group(host).querySelector(':scope > summary')?.textContent).toContain('2 active')
    expect(host.querySelectorAll('li')).toHaveLength(2)
    expect([...host.querySelectorAll<HTMLDetailsElement>('details')].every(details => !details.open)).toBe(true)
  })

  it('reveals exact goals, metadata and literal result text through native task disclosures', () => {
    const goal = 'Review every long goal line\nincluding <literal markup> and its full unabridged ending'
    const result = '  exact output\n<script>not executable</script>\n\n trailing space '
    const { host } = mount([
      { key: 'parent', goal: 'Parent task', status: 'completed', summary: 'Parent result' },
      { key: 'child', goal, status: 'timeout', model: 'test/model', parentId: 'parent', toolCount: 0, tool: 'terminal', summary: result },
    ])
    group(host).querySelector<HTMLElement>(':scope > summary')!.click()
    expect(group(host).open).toBe(true)
    const row = host.querySelectorAll('li')[1]!
    const detail = row.querySelector<HTMLDetailsElement>(':scope > details')
    expect(detail).not.toBeNull()
    expect(detail!.open).toBe(false)
    expect(row.querySelectorAll('.task-goal')).toHaveLength(1)
    expect(row.querySelector('.task-goal')?.textContent).toBe(goal)
    expect(detail!.querySelector(':scope > summary .task-status')?.textContent).toBe('Timed out')
    expect(detail!.querySelector('.task-meta')?.textContent).toContain('Nested task')
    expect(detail!.querySelector('.task-meta')?.textContent).toContain('test/model')
    expect(detail!.querySelector('.task-meta')?.textContent).toContain('0 tool calls')
    expect(detail!.querySelector('.task-meta')?.textContent).toContain('terminal')
    detail!.querySelector<HTMLElement>(':scope > summary')!.click()
    expect(detail!.open).toBe(true)
    expect(detail!.querySelector('pre')?.textContent).toBe(result)
    expect(detail!.textContent).toContain('Error details')
    expect(host.querySelector('script')).toBeNull()
    expect(host.querySelectorAll('.task-goal')).toHaveLength(2)
  })

  it('retains expanded task identity through status updates, reorder, unknown recovery and reconnect', async () => {
    const { host, props } = mount([
      { key: 'child', goal: 'Original goal', status: 'running', toolCount: 1 },
      { key: 'sibling', goal: 'Sibling goal', status: 'queued' },
    ])
    group(host).open = true
    const detail = host.querySelector<HTMLDetailsElement>('li > details')!
    expect(detail).not.toBeNull()
    detail.open = true
    props.tasks = [props.tasks[1]!, { key: 'child', goal: 'Updated full goal', status: 'unknown', model: 'new/model', toolCount: 2, summary: 'Unconfirmed output\n  unchanged' }]
    await nextTick()
    expect(host.querySelectorAll('li > details')[1]).toBe(detail)
    expect(detail.open).toBe(true)
    expect(group(host).open).toBe(true)
    expect(detail.querySelector('.task-goal')?.textContent).toBe('Updated full goal')
    expect(detail.querySelector('.task-status')?.textContent).toBe('No longer in live roster')
    expect(detail.querySelector('pre')?.textContent).toBe('Unconfirmed output\n  unchanged')
    expect(group(host).querySelector(':scope > summary')?.textContent).toContain('1 unknown')
    props.connected = false
    await nextTick()
    expect(group(host).querySelector(':scope > summary')?.textContent).toContain('2 unknown')
    props.connected = true
    props.tasks[1] = { ...props.tasks[1]!, status: 'completed', summary: 'Final result\n  exact' }
    await nextTick()
    expect(detail.open).toBe(true)
    expect(detail.querySelector('.task-status')?.textContent).toBe('Completed')
    expect(detail.querySelector('pre')?.textContent).toBe('Final result\n  exact')
    expect(group(host).querySelector(':scope > summary')?.textContent).toContain('1 completed')
    expect(group(host).querySelector(':scope > summary')?.textContent).not.toContain('unknown')
  })

  it('keeps error-only groups collapsed and omits empty groups', async () => {
    const { host, props } = mount([], true, 'Exact roster error')
    expect(group(host).open).toBe(false)
    expect(group(host).querySelector(':scope > summary')?.textContent).toContain('Error')
    expect(host.textContent).toContain('Exact roster error')
    props.error = ''
    await nextTick()
    expect(host.querySelector('.background-tasks')).toBeNull()
  })

  it('counts lifecycle evidence exactly without treating unknown or interrupted as completed', () => {
    const statuses = ['running', 'working', 'queued', 'starting', 'failed', 'error', 'timeout', 'unknown', 'interrupted', 'completed', 'unrecognized']
    const { host } = mount(statuses.map((status, index) => ({ key: `${index}`, goal: status, status })))
    const summary = group(host).querySelector(':scope > summary')!
    const counts = [...summary.querySelectorAll('.task-count')].map(count => count.textContent)
    expect(counts).toEqual(['4 active', '3 failed', '2 unknown', '1 interrupted', '1 completed'])
    expect(group(host).open).toBe(false)
    expect(host.querySelectorAll('li')).toHaveLength(statuses.length)
  })

  it('shows cached activity as unknown while disconnected and retains both connection and error notices', async () => {
    const { host, props } = mount([{ key: 'cached', goal: 'Cached task', status: 'running' }], false, 'Roster read failed <retry>')
    const summary = () => group(host).querySelector(':scope > summary')!.textContent!
    expect(summary()).toContain('1 unknown')
    expect(summary()).not.toContain('active')
    expect(summary()).toContain('Reconnecting')
    expect(summary()).toContain('Error')
    expect(host.querySelector('.task-status')?.textContent).toBe('Unknown (last: Running)')
    expect(host.querySelector('.task-indicator.running')).toBeNull()
    expect(host.textContent).toContain('Reconnecting. Task status may have changed.')
    expect(host.textContent).toContain('Roster read failed <retry>')
    props.connected = true
    props.error = ''
    await nextTick()
    expect(summary()).toContain('1 active')
    expect(summary()).not.toContain('unknown')
    expect(summary()).not.toContain('Reconnecting')
    expect(summary()).not.toContain('Error')
    expect(host.querySelector('.task-status')?.textContent).toBe('Running')
    expect(group(host).open).toBe(false)
  })
})
