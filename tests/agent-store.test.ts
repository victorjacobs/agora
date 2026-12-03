// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AgentStore, agentOwner } from '../server/agent-store'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })
it('opens the newest bounded chronological window and pages older references without duplicates', () => {
  const store = new AgentStore(':memory:')
  for (let index = 1; index <= 45; index++) store.add('owner', 'work', `chat-${index}`)
  const newest = store.list('owner', 'work', 0)
  expect(newest.entries.map(row => row.id)).toEqual(Array.from({ length: 40 }, (_, index) => `chat-${index + 6}`))
  expect(newest.hasMore).toBe(true)
  const older = store.list('owner', 'work', newest.entries[0]!.order)
  expect(older.entries.map(row => row.id)).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5'])
  expect(older.hasMore).toBe(false)
  store.close()
})
it('keeps reference order across restart and new logins while separating verified principals, endpoints and profiles', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-agent-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  const owner = agentOwner('https://hermes.test/', { provider: 'oidc', user_id: 'alice', org_id: 'family' })
  let store = new AgentStore(path)
  store.add(owner, 'work', 'first')
  store.add(owner, 'work', 'second')
  store.add(owner, 'work', 'first')
  store.close()
  store = new AgentStore(path)
  expect(store.list(agentOwner('https://hermes.test/', { provider: 'oidc', user_id: 'alice', org_id: 'family' }), 'work', 0).entries.map(row => row.id)).toEqual(['first', 'second'])
  expect(store.list(agentOwner('https://hermes.test/', { provider: 'oidc', user_id: 'bob', org_id: 'family' }), 'work', 0).entries).toEqual([])
  expect(store.list(agentOwner('https://other.test/', { provider: 'oidc', user_id: 'alice', org_id: 'family' }), 'work', 0).entries).toEqual([])
  expect(store.list(owner, 'default', 0).entries).toEqual([])
  expect(() => agentOwner('https://hermes.test/', { display_name: 'alice' })).toThrow(/principal/i)
  store.close()
})
