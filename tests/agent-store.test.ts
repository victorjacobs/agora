// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { AgentStore, agentOwner } from '../server/agent-store'
import { originalAgentAsk } from '../server/agent-summary'

it('persists summary metadata and monotonic read markers without retaining response fields', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-summary-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  let store = new AgentStore(path)
  expect(store.add('owner', 'work', 'chat')).toMatchObject({ readThrough: 0, latestReplyId: 0, unread: false, replyCount: null, cachedAt: 0 })
  store.saveSummary('owner', 'work', 'chat', { title: 'Hermes title', updated: 1700000000000, replyCount: 3, latestReplyId: 8, assistantIds: [2, 8], cachedAt: 100 })
  expect(store.get('owner', 'work', 'chat')).toMatchObject({ unread: true, unreadKey: 'row-2' })
  store.markRead('owner', 'work', 'chat', 20)
  store.markRead('owner', 'work', 'chat', 1)
  store.saveSummary('owner', 'work', 'chat', { title: 'New title', replyCount: 4, latestReplyId: 12, assistantIds: [2, 8, 12], cachedAt: 200 })
  store.close(); store = new AgentStore(path)
  expect(store.get('owner', 'work', 'chat')).toMatchObject({ title: 'New title', readThrough: 20, latestReplyId: 12, unread: false, cachedAt: 200 })
  expect(store.get('other', 'work', 'chat')).toBeUndefined()
  expect(store.get('owner', 'other', 'chat')).toBeUndefined()
  store.close()
})

it('migrates legacy references additively and baselines their existing assistant replies once', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-legacy-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(`CREATE TABLE agent_references (sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, profile TEXT NOT NULL, stored_id TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(owner, profile, stored_id)) STRICT;
    INSERT INTO agent_references VALUES(17, 'owner', 'work', 'legacy', 123);`)
  legacy.close()
  let store = new AgentStore(path)
  expect(store.get('owner', 'work', 'legacy')).toMatchObject({ order: 17, created: 123, readThrough: 0 })
  store.saveSummary('owner', 'work', 'legacy', { replyCount: 1, latestReplyId: 20, assistantIds: [20], cachedAt: 100 })
  expect(store.get('owner', 'work', 'legacy')).toMatchObject({ readThrough: 20, unread: false })
  store.close(); store = new AgentStore(path)
  store.saveSummary('owner', 'work', 'legacy', { replyCount: 3, latestReplyId: 30, assistantIds: [20, 30], cachedAt: 200 })
  expect(store.get('owner', 'work', 'legacy')).toMatchObject({ readThrough: 20, unread: true, unreadKey: 'row-30' })
  store.close()
  const database = new DatabaseSync(path)
  expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name)).toEqual(['agent_references', 'agent_prepared_sessions', 'agent_model_preferences'])
  const fields = database.prepare('PRAGMA table_info(agent_references)').all().map(row => row.name)
  expect(fields).not.toEqual(expect.arrayContaining(['content', 'messages', 'prompt', 'credentials']))
  database.close()
  expect(readFileSync(path).toString()).not.toContain('PRIVATE ROOT')
})

it.each([
  ['data:image/png;base64,aGVs\nbG8=\nKeep this caption', 'Image\nKeep this caption'],
  ['data:image/png;base64,\r\n  aG Vs\r\n\tbG8=\r\nKeep this caption', 'Image\r\nKeep this caption'],
  ['data:image/png;base64,aGVs\nbG8\nAmbiguous caption', undefined],
])('persists only the safe wrapped-image projection across SQLite reopen', (content, ask) => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-image-root-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  let store = new AgentStore(path)
  store.add('owner', 'work', 'chat')
  const messages = [{ id: 1, role: 'user', content }, { id: 2, role: 'user', content: 'LATER ASK' }]
  const projection = originalAgentAsk({ session_id: 'chat', profile: 'work', messages, pagination: { offset: 0, limit: 50, returned: messages.length } }, 'chat', 'work')
  const summary = { replyCount: 0, latestReplyId: 0, assistantIds: [], cachedAt: 100 }
  store.saveSummary('owner', 'work', 'chat', { ...summary, ...projection })
  store.close(); store = new AgentStore(path)
  if (ask === undefined) expect(store.get('owner', 'work', 'chat')).not.toHaveProperty('ask')
  else {
    expect(store.get('owner', 'work', 'chat')).toMatchObject({ ask, rootKey: 'row-1' })
    store.saveSummary('owner', 'work', 'chat', { ...summary, ask: 'LATER ASK', rootKey: 'row-2' })
    store.close(); store = new AgentStore(path)
    expect(store.get('owner', 'work', 'chat')).toMatchObject({ ask, rootKey: 'row-1' })
  }
  store.close()
  expect(readFileSync(path).toString()).not.toMatch(/data:image|aGVs|aG Vs|bG8|LATER ASK|Ambiguous caption/)
})

it('persists only scoped model tokens across reopening the durable store', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-model-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  let store = new AgentStore(path)
  expect(store.modelPreference('owner', 'work')).toBeNull()
  expect(store.saveModelPreference('owner', 'work', { model: 'org/model:latest', provider: 'configured' })).toEqual({ model: 'org/model:latest', provider: 'configured' })
  store.close(); store = new AgentStore(path)
  expect(store.modelPreference('owner', 'work')).toEqual({ model: 'org/model:latest', provider: 'configured' })
  expect(store.modelPreference('other', 'work')).toBeNull()
  expect(store.modelPreference('owner', 'other')).toBeNull()
  for (const model of ['', '--flag', 'two tokens', 'x\u0000y', 'x'.repeat(513)]) expect(() => store.saveModelPreference('owner', 'work', { model, provider: 'configured' })).toThrow()
  store.close()
})

it('keeps prepared provenance durable and scoped without creating feed entries, then promotes on acceptance', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-prepared-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  let store = new AgentStore(path)
  store.prepare('owner', 'work', 'empty')
  store.prepare('owner', 'work', 'empty')
  store.close(); store = new AgentStore(path)
  expect(store.prepared('owner', 'work', 'empty')).toBe(true)
  expect(store.prepared('other', 'work', 'empty')).toBe(false)
  expect(store.prepared('owner', 'other', 'empty')).toBe(false)
  expect(store.get('owner', 'work', 'empty')).toBeUndefined()
  expect(store.list('owner', 'work', 0).entries).toEqual([])
  store.add('owner', 'work', 'empty')
  expect(store.prepared('owner', 'work', 'empty')).toBe(false)
  store.prepare('owner', 'work', 'empty')
  expect(store.prepared('owner', 'work', 'empty')).toBe(false)
  expect(store.list('owner', 'work', 0).entries.map(row => row.id)).toEqual(['empty'])
  store.close()
})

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

it('adds first-ask columns to title-only caches and never replaces an established root', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-root-')); directories.push(directory)
  const path = join(directory, 'app.sqlite')
  let store = new AgentStore(path)
  store.add('owner', 'work', 'chat')
  const summary = { title: 'Generated title', replyCount: 1, latestReplyId: 2, assistantIds: [2], cachedAt: Date.now() }
  store.saveSummary('owner', 'work', 'chat', summary)
  store.close()
  const legacy = new DatabaseSync(path)
  // Reproduce the exact pre-feature title-only schema, not just an empty row.
  for (const column of ['ask', 'root_key']) {
    if (legacy.prepare('PRAGMA table_info(agent_references)').all().some(row => row.name === column)) legacy.exec(`ALTER TABLE agent_references DROP COLUMN ${column}`)
  }
  legacy.close()
  store = new AgentStore(path)
  expect(store.get('owner', 'work', 'chat')).not.toHaveProperty('ask')
  store.saveSummary('owner', 'work', 'chat', { ...summary, ask: 'FIRST ASK', rootKey: 'row-1' })
  store.saveSummary('owner', 'work', 'chat', { ...summary, title: 'Changed title', ask: 'LATER ASK', rootKey: 'row-999' })
  store.saveSummary('owner', 'work', 'chat', { ...summary, title: 'Latest title' })
  store.close(); store = new AgentStore(path)
  expect(store.get('owner', 'work', 'chat')).toMatchObject({ title: 'Latest title', ask: 'FIRST ASK', rootKey: 'row-1' })
  expect(store.get('other', 'work', 'chat')).toBeUndefined()
  store.close()
  expect(readFileSync(path).toString()).not.toContain('LATER ASK')
})
