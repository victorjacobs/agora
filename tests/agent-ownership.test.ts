import { afterEach, expect, it, vi } from 'vitest'
import { AgentChannel, agentChannelState } from '../src/hermes/agent-channel'
import { ChatClient, initialState, type ChatState } from '../src/hermes/chat'
import { HermesApi } from '../src/hermes/api'
import { ConnectionLost, Gateway } from '../src/hermes/gateway'
import { deferred } from './helpers/deferred'

const endpoint = 'https://hermes.test'
const principal = JSON.stringify(['oidc', 'alice', ''])
const scope = JSON.stringify([endpoint, principal, 'work'])
interface OwnedClient { chat: ChatClient; state: ChatState; gateway: Gateway; prompt: ReturnType<typeof deferred<unknown>> }
const disposables: Array<{ dispose(): void }> = []
afterEach(() => { disposables.splice(0).forEach(item => item.dispose()); localStorage.clear() })
function fixture() {
  const state = agentChannelState()
  const api = new HermesApi()
  vi.spyOn(api, 'request').mockResolvedValue({ scope, principal, profile: 'work', entries: [{ id: 'a', order: 1, created: 1 }], hasMore: false })
  const clients: OwnedClient[] = []
  function make(isolated = true): OwnedClient {
    const child = initialState(), childApi = new HermesApi(), gateway = new Gateway()
    const prompt = deferred<unknown>()
    vi.spyOn(childApi, 'request').mockImplementation(async path => {
      if (path === '/api/agora/connection') return { mode: 'local', endpoint }
      if (path === '/api/status') return { auth_required: true }
      if (path === '/api/auth/me') return { provider: 'oidc', user_id: 'alice' }
      return {}
    })
    vi.spyOn(childApi, 'sessions').mockResolvedValue({ sessions: [], total: 0 })
    vi.spyOn(childApi, 'history').mockResolvedValue({ session_id: 'a', profile: 'work', messages: [{ id: 1, role: 'user', content: 'Original root' }], pagination: { returned: 1, offset: 0, limit: 50 } })
    vi.spyOn(gateway, 'connect').mockResolvedValue()
    vi.spyOn(gateway, 'close')
    vi.spyOn(gateway, 'request').mockImplementation(async method => {
      if (method === 'prompt.submit') return prompt.promise
      if (method === 'session.resume') return { session_id: 'runtime-a', stored_session_id: 'a', info: { running: false } }
      if (method === 'model.options') return { providers: [], model: '', provider: '' }
      if (method === 'config.get') return { value: 'medium' }
      if (method === 'subagent.list') return { subagents: [] }
      if (method === 'process.list') return { processes: [] }
      if (method === 'approval.pending') return { approvals: [] }
      if (method === 'session.active_list') return { sessions: [] }
      return {}
    })
    const chat = new ChatClient(child, childApi, gateway, { origin: endpoint, selected: () => '', select: () => {} }, { isolated, expectedScope: { endpoint, principal, profile: 'work' } })
    disposables.push(chat)
    const result = { chat, state: child, gateway, prompt }; clients.push(result); return result
  }
  const channel = new AgentChannel(state, api, () => make().chat)
  disposables.push(channel); channel.scope(endpoint, principal, 'work')
  return { channel, state, clients, make }
}
it('retains the real uncertain controller through trim and explicit classic handoff', async () => {
  const { channel, state, clients, make } = fixture()
  await channel.enable(); await channel.open('a')
  const owner = clients.at(-1)!
  owner.state.draft = 'Ambiguous followup'
  const sending = owner.chat.send()
  expect(owner.state.sending).toBe(true)
  const handoff = channel.releaseForClassic('a')
  expect(owner.gateway.close).not.toHaveBeenCalled()
  expect(owner.state.uncertain).toBe(true)
  expect(state.threads.get('a')).toBe(owner.chat)
  const classic = make(false)
  await classic.chat.start('work')
  expect(handoff).toEqual({ id: 'a', profile: 'work' })
  classic.chat.quarantineUncertain(handoff!.id, handoff!.profile)
  await classic.chat.open('a', 'work')
  classic.state.draft = 'Do not send before checking'
  expect(classic.state.uncertain).toBe(true)
  expect(classic.chat.canSend()).toBe(false)
  owner.prompt.reject(new ConnectionLost()); await sending
  await owner.chat.connect()
  channel.close(); channel.trim()
  expect(state.threads.get('a')).toBe(owner.chat)
  await channel.open('a')
  expect(state.threads.get('a')).toBe(owner.chat)
  expect(owner.state.draft).toBe('Ambiguous followup')
  expect(owner.state.uncertain).toBe(true)
  expect(owner.chat.canSend()).toBe(false)
  owner.chat.acknowledgeUncertain()
  expect(owner.chat.canSend()).toBe(true)
})
