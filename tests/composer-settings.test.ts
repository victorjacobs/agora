import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import ComposerSettings from '../src/ComposerSettings.vue'
import { initialState } from '../src/hermes/chat'
import { mockDialogs } from './helpers/dialog'

mockDialogs()
let cleanup = () => {}
afterEach(() => { cleanup(); document.body.innerHTML = '' })
function mount() {
  const state = reactive(initialState())
  Object.assign(state, { connection: 'ready', selected: 'fictional', model: 'first', provider: 'fixture', reasoning: 'medium', modelProviders: [{ slug: 'fixture', name: 'Fixture', models: ['first', 'second'] }] })
  const model = vi.fn(), confirm = vi.fn(), reasoning = vi.fn(), retry = vi.fn()
  const host = document.createElement('div'); document.body.append(host)
  const app = createApp(() => h(ComposerSettings, { state, onModel: model, onConfirm: confirm, onReasoning: reasoning, onRetry: retry }))
  app.mount(host); cleanup = () => app.unmount()
  const trigger = host.querySelector<HTMLButtonElement>('.composer-options-trigger')!
  const dialog = host.querySelector<HTMLDialogElement>('dialog')!
  return { host, state, model, confirm, reasoning, retry, trigger, dialog }
}

it('keeps choices behind one named options control and routes explicit choices without submitting', async () => {
  const view = mount()
  expect(view.dialog.open).toBe(false)
  expect(view.trigger.getAttribute('aria-label')).toBe('Message options')
  expect(view.trigger.getAttribute('aria-controls')).toBe(view.dialog.id)
  view.trigger.click(); await nextTick()
  expect(view.dialog.open).toBe(true)
  expect(view.trigger.getAttribute('aria-expanded')).toBe('true')
  const model = view.host.querySelector<HTMLSelectElement>('[aria-label="Model"]')!
  model.value = JSON.stringify(['fixture', 'second']); model.dispatchEvent(new Event('change', { bubbles: true }))
  expect(view.model).toHaveBeenCalledExactlyOnceWith({ provider: 'fixture', model: 'second' })
  expect(model.value).toBe(JSON.stringify(['fixture', 'first']))
  const reasoning = view.host.querySelector<HTMLSelectElement>('[aria-label="Reasoning effort"]')!
  reasoning.value = 'high'; reasoning.dispatchEvent(new Event('change', { bubbles: true }))
  expect(view.reasoning).toHaveBeenCalledExactlyOnceWith('high')
  expect(view.confirm).not.toHaveBeenCalled()
})

it('closes options for guarded changes, errors and owner changes while keeping decisions visible outside', async () => {
  const view = mount()
  view.trigger.click()
  view.state.modelConfirmation = { model: 'second', provider: 'fixture', message: 'Confirm fictional model cost.' }
  await nextTick()
  expect(view.dialog.open).toBe(false)
  const decision = view.host.querySelector<HTMLElement>('.settings-confirmation')!
  expect(decision.closest('dialog')).toBeNull()
  expect(view.confirm).not.toHaveBeenCalled()
  decision.querySelector('button')!.click()
  expect(view.confirm).toHaveBeenCalledOnce()
  view.state.modelConfirmation = undefined
  await nextTick()
  view.trigger.click()
  view.state.settingsError = 'Fictional switch failed.'
  await nextTick()
  expect(view.dialog.open).toBe(false)
  const error = view.host.querySelector<HTMLElement>('[role="alert"]')!
  expect(error.textContent).toContain('Fictional switch failed.')
  expect(error.closest('dialog')).toBeNull()
  error.querySelector('button')!.click()
  expect(view.retry).toHaveBeenCalledOnce()
  view.trigger.click()
  view.state.selected = 'another-owner'
  await nextTick()
  expect(view.dialog.open).toBe(false)
})
