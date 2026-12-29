import { afterEach, expect, it } from 'vitest'
import { createApp, h } from 'vue'
import WorkspaceHeading from '../src/WorkspaceHeading.vue'
let dispose = () => {}
afterEach(() => { dispose(); document.body.innerHTML = '' })
it.each([['agent', undefined, 1], ['chat', undefined, 2], ['agent', false, 0]] as const)('keeps only relevant heading actions for %s (actions=%s)', (value, actions, count) => {
  const host = document.createElement('div'); document.body.append(host)
  const app = createApp({ render: () => h(WorkspaceHeading, { value, agent: true, ...(actions === undefined ? {} : { actions }) }) })
  app.mount(host); dispose = () => app.unmount()
  expect(host.querySelectorAll('.heading-search, .heading-new')).toHaveLength(count)
  if (count) expect(host.querySelector('.heading-search')?.getAttribute('aria-label')).toBe(value === 'agent' ? 'Search Agent threads' : 'Search projects')
  expect(Boolean(host.querySelector('.heading-new'))).toBe(value === 'chat')
  const select = host.querySelector('select')!
  select.value = 'new-project'; select.dispatchEvent(new Event('change'))
  expect(select.value).toBe(value)
})
