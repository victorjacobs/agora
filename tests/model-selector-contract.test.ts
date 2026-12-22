import { expect, it, vi } from 'vitest'
import { ChatClient, initialState } from '../src/hermes/chat'
import { HermesApi } from '../src/hermes/api'
import { Gateway } from '../src/hermes/gateway'

it.each(['value', 'info'])('keeps the selected session model after a %s acknowledgement when lazy inventory reports the profile default', async acknowledgement => {
  const state = initialState()
  state.connection = 'ready'
  state.runtime = 'prepared-runtime'
  state.selected = 'prepared-session'
  state.profile = 'work'
  state.model = 'hermes-default'
  state.provider = 'configured'
  state.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['hermes-default', 'remembered-agent-model'] }]
  let sessionModel = state.model
  const gateway = new Gateway()
  vi.spyOn(gateway, 'request').mockImplementation(async (method, params) => {
    if (method === 'config.set') {
      sessionModel = String(params?.value).split(' ')[0]!
      return acknowledgement === 'info' ? { info: { model: sessionModel, provider: 'configured' } } : { value: sessionModel, confirm_required: false, scope: 'session' }
    }
    if (method === 'model.options') return { providers: state.modelProviders, model: 'hermes-default', provider: 'default-provider' }
    if (method === 'config.get') return { value: 'medium' }
    throw new Error(`Unexpected RPC: ${method}`)
  })
  const chat = new ChatClient(state, new HermesApi(), gateway, { origin: 'https://fixture.test', selected: () => '', select: () => {} })
  const applied = vi.fn()
  chat.onModelApplied = applied
  await chat.chooseModel({ model: 'remembered-agent-model', provider: 'configured' })
  await chat.refreshSettings()
  const displayed = state.model
  chat.dispose()
  expect(sessionModel).toBe('remembered-agent-model')
  expect(applied).toHaveBeenCalledExactlyOnceWith({ model: 'remembered-agent-model', provider: 'configured' })
  expect(displayed).toBe(sessionModel)
  expect(state.provider).toBe('configured')
})

it('refreshes default choices before a session exists', async () => {
  const state = initialState()
  state.connection = 'ready'
  state.model = 'old-default'; state.provider = 'old-provider'
  const gateway = new Gateway()
  const providers = [{ slug: 'new-provider', name: 'New provider', models: ['new-default'] }]
  vi.spyOn(gateway, 'request').mockImplementation(async method => {
    if (method === 'model.options') return { providers, model: 'new-default', provider: 'new-provider' }
    if (method === 'config.get') return { value: 'high' }
    throw new Error(`Unexpected RPC: ${method}`)
  })
  const chat = new ChatClient(state, new HermesApi(), gateway)
  await chat.refreshSettings()
  chat.dispose()
  expect(state).toMatchObject({ model: 'new-default', provider: 'new-provider', modelProviders: providers, reasoning: 'high' })
})

it('keeps newer session info authoritative while refreshing available choices and reasoning', async () => {
  const state = initialState()
  state.connection = 'ready'; state.runtime = 'runtime'; state.selected = 'stored'
  const gateway = new Gateway()
  const providers = [{ slug: 'session-provider', name: 'Session provider', models: ['session-model'] }]
  vi.spyOn(gateway, 'request').mockImplementation(async method => {
    if (method === 'model.options') return { providers, model: 'default-model', provider: 'default-provider' }
    if (method === 'config.get') return { value: 'high' }
    throw new Error(`Unexpected RPC: ${method}`)
  })
  const chat = new ChatClient(state, new HermesApi(), gateway)
  gateway.onEvent?.({ type: 'session.info', session_id: 'runtime', payload: { model: 'session-model', provider: 'session-provider' } })
  await chat.refreshSettings()
  chat.dispose()
  expect(state).toMatchObject({ model: 'session-model', provider: 'session-provider', modelProviders: providers, reasoning: 'high' })
})

it('keeps inventory-only fallbacks refreshable until a session model is confirmed', async () => {
  const state = initialState()
  state.connection = 'ready'; state.runtime = 'runtime'; state.selected = 'stored'
  let model = 'old-default'
  const gateway = new Gateway()
  vi.spyOn(gateway, 'request').mockImplementation(async method => {
    if (method === 'model.options') return { providers: [], model, provider: 'default-provider' }
    if (method === 'config.get') return { value: 'high' }
    throw new Error(`Unexpected RPC: ${method}`)
  })
  const chat = new ChatClient(state, new HermesApi(), gateway)
  await chat.refreshSettings()
  expect(state.model).toBe('old-default')
  model = 'new-default'
  await chat.refreshSettings()
  chat.dispose()
  expect(state.model).toBe('new-default')
})
