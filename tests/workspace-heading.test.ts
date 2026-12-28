import { afterEach, expect, it } from 'vitest'
import { createApp, h } from 'vue'
import WorkspaceHeading from '../src/WorkspaceHeading.vue'
let dispose = () => {}
afterEach(() => { dispose(); document.body.innerHTML = '' })
it.each([undefined, false])('keeps heading actions available by default (explicit actions=%s)', actions => {
  const host = document.createElement('div'); document.body.append(host)
  const app = createApp({ render: () => h(WorkspaceHeading, { value: 'agent', agent: true, projects: [], available: true, ...(actions === undefined ? {} : { actions }) }) })
  app.mount(host); dispose = () => app.unmount()
  expect(host.querySelectorAll('.heading-search, .heading-new')).toHaveLength(actions === false ? 0 : 2)
  const select = host.querySelector('select')!
  select.value = 'new-project'; select.dispatchEvent(new Event('change'))
  expect(select.value).toBe('agent')
})
