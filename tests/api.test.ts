import { afterEach, describe, expect, it, vi } from 'vitest'
import { HermesApi } from '../src/hermes/api'

afterEach(() => vi.unstubAllGlobals())

describe('browser HTTP transport', () => {
  it('sends only native pin metadata and rejects unacknowledged writes', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ok: true, pinned: true }))
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
    const api = new HermesApi(fetcher)
    await api.setPinned('id/escaped', true, 'work')
    expect(fetcher).toHaveBeenCalledWith('/api/sessions/id%2Fescaped', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ pinned: true, profile: 'work' }), credentials: 'same-origin' }))
    await expect(api.setPinned('id/escaped', false, 'work')).rejects.toThrow('did not confirm')
  })
  it('pins with the exact observed session counters and a fresh receipt identity for each action', async () => {
    let revision = 7
    const fetcher = vi.fn(async (_input, options) => {
      if (!options?.method) return Response.json({ session_id: 'id/escaped', exists: true, runtime_revision: revision, runtime_generation: 3 })
      const body = JSON.parse(String(options.body))
      expect(body).toMatchObject({ profile: 'work', expected_revision: revision, expected_generation: 3, request_id: expect.any(String) })
      revision++
      return Response.json({ ok: true, session_id: 'id/escaped', operation: 'sidebar', revision, execution_generation: 3, pinned: body.pinned })
    }) as unknown as typeof fetch
    const api = new HermesApi(fetcher)
    await api.setPinned('id/escaped', true, 'work')
    await api.setPinned('id/escaped', false, 'work')
    const calls = vi.mocked(fetcher).mock.calls
    expect(calls.map(([path]) => path)).toEqual([
      '/api/sessions/id%2Fescaped/mutation-snapshot?profile=work', '/api/sessions/id%2Fescaped',
      '/api/sessions/id%2Fescaped/mutation-snapshot?profile=work', '/api/sessions/id%2Fescaped',
    ])
    expect(JSON.parse(String(calls[1]![1]!.body)).request_id).not.toBe(JSON.parse(String(calls[3]![1]!.body)).request_id)
  })

  it.each(['rename', 'delete'] as const)('fences %s using the producer body/query contract', async action => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ session_id: 'a', exists: true, runtime_revision: 9, runtime_generation: 4 }))
      .mockResolvedValueOnce(Response.json({ ok: true, session_id: 'a', operation: action === 'rename' ? 'sidebar' : 'delete', revision: 10, execution_generation: 4, title: 'New', deleted_ids: ['a'] }))
    const api = new HermesApi(fetcher)
    if (action === 'rename') await expect(api.rename('a', 'New', 'work')).resolves.toMatchObject({ title: 'New' })
    else await api.delete('a', 'work')
    const [path, options] = fetcher.mock.calls[1]!
    const payload = action === 'rename' ? JSON.parse(options.body) : Object.fromEntries(new URL(path, 'https://test').searchParams)
    expect(payload).toMatchObject({ profile: 'work', request_id: expect.any(String), expected_revision: action === 'rename' ? 9 : '9', expected_generation: action === 'rename' ? 4 : '4' })
    expect(options.method).toBe(action === 'rename' ? 'PATCH' : 'DELETE')
    if (action === 'delete') expect(options.body).toBeUndefined()
  })

  it.each(['rename', 'delete'] as const)('keeps %s compatible with a backend whose snapshot route returns 404', async action => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ detail: 'Not Found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json(action === 'rename' ? { title: 'New' } : { ok: true }))
    const api = new HermesApi(fetcher)
    if (action === 'rename') await api.rename('a', 'New', 'work')
    else await api.delete('a', 'work')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1]![0]).toBe(action === 'rename' ? '/api/sessions/a' : '/api/sessions/a?profile=work')
    if (action === 'rename') expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ title: 'New', profile: 'work' })
  })

  it('treats a verified absent delete as idempotent without sending guessed counters', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ session_id: 'a', exists: false, runtime_revision: 0, runtime_generation: null }))
    await expect(new HermesApi(fetcher).delete('a', 'work')).resolves.toMatchObject({ ok: true, already_absent: true })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([401, 403, 409, 500, 503])('never writes or falls back when snapshot fails with HTTP %s', async status => {
    const fetcher = vi.fn().mockImplementation(async () => Response.json({}, { status }))
    const api = new HermesApi(fetcher)
    await expect(api.setPinned('a', true, 'work')).rejects.toMatchObject({ status })
    await expect(api.rename('a', 'New', 'work')).rejects.toMatchObject({ status })
    await expect(api.delete('a', 'work')).rejects.toMatchObject({ status })
    expect(fetcher.mock.calls.every(([, options]) => !options.method)).toBe(true)
  })

  it.each([
    null, {}, { session_id: 'wrong', exists: true, runtime_revision: 1, runtime_generation: 1 },
    { session_id: 'a', exists: true, runtime_revision: '1', runtime_generation: 1 },
    { session_id: 'a', exists: true, runtime_revision: -1, runtime_generation: 1 },
    { session_id: 'a', exists: true, runtime_revision: 1, runtime_generation: undefined },
    { session_id: 'a', exists: false, runtime_revision: 2, runtime_generation: null },
  ])('blocks malformed snapshots without a write: %j', async snapshot => {
    const fetcher = vi.fn().mockImplementation(async () => Response.json(snapshot))
    const api = new HermesApi(fetcher)
    await expect(api.setPinned('a', true, 'work')).rejects.toThrow('invalid mutation snapshot')
    await expect(api.rename('a', 'New', 'work')).rejects.toThrow('invalid mutation snapshot')
    await expect(api.delete('a', 'work')).rejects.toThrow('invalid mutation snapshot')
    expect(fetcher.mock.calls.every(([, options]) => !options.method)).toBe(true)
  })

  it.each(['pin', 'rename'] as const)('blocks %s of an absent session', async action => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ session_id: 'a', exists: false, runtime_revision: 0, runtime_generation: null }))
    const api = new HermesApi(fetcher)
    await expect(action === 'pin' ? api.setPinned('a', true, 'work') : api.rename('a', 'New', 'work')).rejects.toMatchObject({ status: 404 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['pin', 'rename', 'delete'] as const)('does not send %s after its caller scope changes during snapshot discovery', async action => {
    let release!: (response: Response) => void
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve }))
      .mockImplementation(async () => Response.json({ ok: true, pinned: true, title: 'New' }))
    const api = new HermesApi(fetcher)
    let current = true
    const guard = () => current
    const pending = action === 'pin' ? api.setPinned('a', true, 'work', guard)
      : action === 'rename' ? api.rename('a', 'New', 'work', guard) : api.delete('a', 'work', guard)
    current = false
    release(Response.json({ session_id: 'a', exists: true, runtime_revision: 1, runtime_generation: 1 }))
    await expect(pending).rejects.toThrow('scope changed')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([409, 503])('never retries an uncertain or conflicted write (HTTP %s)', async status => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ session_id: 'a', exists: true, runtime_revision: 2, runtime_generation: 0 }))
      .mockResolvedValueOnce(Response.json({ detail: 'revision_conflict' }, { status }))
    await expect(new HermesApi(fetcher).setPinned('a', true, 'work')).rejects.toMatchObject({ status })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([
    { ok: true, pinned: true },
    { ok: true, session_id: 'wrong', operation: 'sidebar', revision: 3, execution_generation: 1, pinned: true },
    { ok: true, session_id: 'a', operation: 'delete', revision: 3, execution_generation: 1, pinned: true },
    { ok: true, session_id: 'a', operation: 'sidebar', revision: '3', execution_generation: 1, pinned: true },
    { ok: true, session_id: 'a', operation: 'sidebar', revision: 3, execution_generation: 9, pinned: true },
    null,
  ])('does not confirm malformed or mismatched fenced receipts: %j', async receipt => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ session_id: 'a', exists: true, runtime_revision: 2, runtime_generation: 1 }))
      .mockResolvedValueOnce(Response.json(receipt))
    await expect(new HermesApi(fetcher).setPinned('a', true, 'work')).rejects.toThrow('did not confirm')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each(['rename', 'delete'] as const)('rejects a fenced %s receipt without its operation projection', async action => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ session_id: 'a', exists: true, runtime_revision: 2, runtime_generation: 1 }))
      .mockResolvedValueOnce(Response.json({ ok: true, session_id: 'a', operation: action === 'rename' ? 'sidebar' : 'delete', revision: 3, execution_generation: 1 }))
    const api = new HermesApi(fetcher)
    await expect(action === 'rename' ? api.rename('a', 'New', 'work') : api.delete('a', 'work')).rejects.toThrow('did not confirm')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('accepts the producer already-absent receipt when deletion races its snapshot', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ session_id: 'a', exists: true, runtime_revision: 2, runtime_generation: 1 }))
      .mockResolvedValueOnce(Response.json({ ok: true, already_absent: true }))
    await expect(new HermesApi(fetcher).delete('a', 'work')).resolves.toEqual({ ok: true, already_absent: true })
  })

  it('omits a null generation instead of inventing one', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ session_id: 'a', exists: true, runtime_revision: 0, runtime_generation: null }))
      .mockResolvedValueOnce(Response.json({ ok: true, session_id: 'a', operation: 'sidebar', revision: 1, execution_generation: null, pinned: true }))
    await new HermesApi(fetcher).setPinned('a', true, 'work')
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).not.toHaveProperty('expected_generation')
  })

  it('searches stored chats with the profile and excludes cron and subagent sessions', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [] })))
    const api = new HermesApi(fetcher)
    await api.searchSessions('a phrase & more', 'work')
    const url = new URL(fetcher.mock.calls[0]![0], 'https://agora.test')
    expect(url.pathname).toBe('/api/sessions/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'a phrase & more', profile: 'work', limit: '100', exclude_sources: 'cron,subagent' })
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('excludes cron and subagent sessions from paginated recent chats', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ sessions: [], total: 0 })))
    const api = new HermesApi(fetcher)
    await api.sessions('work', 20)
    const url = new URL(fetcher.mock.calls[0]![0], 'https://agora.test')
    expect(url.pathname).toBe('/api/sessions')
    expect(Object.fromEntries(url.searchParams)).toEqual({ profile: 'work', offset: '20', limit: '20', order: 'recent', exclude_sources: 'cron,subagent' })
  })

  it('preserves the browser global receiver and sends the local session cookie', async () => {
    const browserFetch = vi.fn(function (this: unknown) {
      if (this !== globalThis) throw new TypeError('Illegal invocation')
      return Promise.resolve(new Response(JSON.stringify({ display_name: 'Synthetic operator' })))
    })
    vi.stubGlobal('fetch', browserFetch)
    const api = new HermesApi()
    await expect(api.request('/api/auth/me')).resolves.toEqual({ display_name: 'Synthetic operator' })
    expect(browserFetch).toHaveBeenCalledWith('/api/auth/me', expect.objectContaining({ credentials: 'same-origin' }))
  })
})
