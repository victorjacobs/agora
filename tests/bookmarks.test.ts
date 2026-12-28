import { afterEach, describe, expect, it } from 'vitest'
import { LocalWorkspaces, workspaceMetadata } from '../src/local-workspaces'

afterEach(() => localStorage.clear())
describe('scoped For later bookmarks', () => {
  it('stores reference fields only and restores only the exact verified scope', () => {
    const state = workspaceMetadata(), store = new LocalWorkspaces(state)
    store.scope('endpoint', 'alice', 'work')
    const reference = { id: 'thread', profile: 'work', title: 'Private title', draft: 'Private draft' }
    store.bookmark(reference)
    expect(JSON.parse(Object.values(localStorage)[0]!)).toEqual({ version: 1, bookmarks: [{ id: 'thread', profile: 'work' }] })
    for (const scope of [['endpoint', 'bob', 'work'], ['endpoint', 'alice', 'other'], ['', 'alice', 'work'], ['endpoint', 'dashboard', 'work']]) {
      store.scope(scope[0]!, scope[1]!, scope[2]!)
      expect(store.saved(reference)).toBe(false)
    }
    store.scope('endpoint', 'alice', 'work')
    expect(store.saved(reference)).toBe(true)
    store.bookmark(reference)
    expect(state.bookmarks).toEqual([])
  })
  it('ignores obsolete groups without migrating or writing on load', () => {
    const key = `agora.workspaces:${JSON.stringify(['endpoint', 'alice', 'work'])}`
    const legacy = JSON.stringify({ version: 1, projects: [{ id: 'old', name: 'Old group', chats: [] }], bookmarks: [{ id: 'thread', profile: 'work', text: 'Not stored' }, { id: 'foreign', profile: 'other' }] })
    localStorage.setItem(key, legacy)
    const state = workspaceMetadata(), store = new LocalWorkspaces(state)
    store.scope('endpoint', 'alice', 'work')
    expect(state.bookmarks).toEqual([{ id: 'thread', profile: 'work' }])
    expect(state).not.toHaveProperty('projects')
    expect(localStorage.getItem(key)).toBe(legacy)
    store.bookmark({ id: 'second', profile: 'work' })
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ version: 1, bookmarks: [{ id: 'thread', profile: 'work' }, { id: 'second', profile: 'work' }] })
  })
  it('rejects invalid and foreign-profile references and never falls back to an unscoped key', () => {
    const state = workspaceMetadata(), store = new LocalWorkspaces(state)
    store.bookmark({ id: 'thread', profile: 'work' })
    expect(localStorage.length).toBe(0)
    store.scope('endpoint', 'alice', 'work')
    store.bookmark({ id: 'thread', profile: 'other' })
    store.bookmark({ id: '', profile: 'work' })
    expect(state.bookmarks).toEqual([])
    expect(localStorage.length).toBe(0)
  })
  it('keeps bookmarks in memory with a warning when storage is blocked', () => {
    const state = workspaceMetadata()
    const store = new LocalWorkspaces(state, { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } })
    store.scope('endpoint', 'alice', 'work')
    store.bookmark({ id: 'thread', profile: 'work' })
    expect(store.saved({ id: 'thread', profile: 'work' })).toBe(true)
    expect(state.error).toContain('this tab')
  })
})
