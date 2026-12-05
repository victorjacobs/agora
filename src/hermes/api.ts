import type { HistoryPage, SessionRow } from './types'

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export class HermesApi {
  constructor(private fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await this.fetcher(path, {
      ...options,
      credentials: 'same-origin',
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    })

    if (!response.ok) {
      let detail = `Hermes returned HTTP ${response.status}`
      try {
        const body = await response.json()
        if (typeof body.detail === 'string') detail = body.detail
      } catch { /* Proxies may return an HTML error page. */ }
      throw new HttpError(response.status, detail)
    }

    return response.json() as Promise<T>
  }

  query(values: Record<string, string | number | undefined>): string {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    return params.toString()
  }

  sessions(profile: string | undefined, offset = 0) {
    return this.request<{ sessions: SessionRow[]; total: number; offset?: number; limit?: number; storage?: Record<string, string> }>(
      `/api/sessions?${this.query({ profile, offset, limit: 20, order: 'recent', exclude_sources: 'cron,subagent' })}`,
    )
  }

  searchSessions(query: string, profile?: string) {
    return this.request<{ results: SessionRow[] }>(`/api/sessions/search?${this.query({
      q: query, profile, limit: 100, exclude_sources: 'cron,subagent',
    })}`)
  }

  session(id: string, profile: string) {
    return this.request<SessionRow>(`/api/sessions/${encodeURIComponent(id)}?${this.query({ profile })}`)
  }

  history(id: string, profile: string | undefined, offset = 0) {
    return this.request<HistoryPage>(`/api/sessions/${encodeURIComponent(id)}/messages?${this.query({
      profile, offset, limit: 50, order: 'latest', inline_images: 'true', include_compacted: 'true',
    })}`)
  }

  async rename(id: string, title: string, profile?: string, current: () => boolean = () => true) {
    const result = await this.mutateSession(id, profile, 'PATCH', { title }, current)
    return result as { title: string | null }
  }

  private async mutationIdentity(id: string, profile?: string) {
    let value: unknown
    try {
      value = await this.request(`/api/sessions/${encodeURIComponent(id)}/mutation-snapshot?${this.query({ profile })}`)
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined
      throw error
    }
    const snapshot = value as { session_id?: unknown; exists?: unknown; runtime_revision?: unknown; runtime_generation?: unknown } | null
    const counter = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    if (!snapshot || snapshot.session_id !== id || typeof snapshot.exists !== 'boolean'
      || !counter(snapshot.runtime_revision) || (snapshot.runtime_generation !== null && !counter(snapshot.runtime_generation))
      || (!snapshot.exists && (snapshot.runtime_revision !== 0 || snapshot.runtime_generation !== null))) {
      throw new Error('Hermes returned an invalid mutation snapshot. Reconnect before trying again.')
    }
    if (!snapshot.exists) return null
    return { request_id: crypto.randomUUID(), expected_revision: snapshot.runtime_revision,
      ...(snapshot.runtime_generation === null ? {} : { expected_generation: snapshot.runtime_generation }) }
  }

  private async mutateSession(id: string, profile: string | undefined, method: 'PATCH' | 'DELETE', changes: { title?: string; pinned?: boolean } = {}, current: () => boolean = () => true) {
    if (!current()) throw new Error('Your Hermes scope changed. Reconnect before trying again.')
    const identity = await this.mutationIdentity(id, profile)
    if (!current()) throw new Error('Your Hermes scope changed. Reconnect before trying again.')
    if (identity === null) {
      if (method === 'DELETE') return { ok: true, already_absent: true }
      throw new HttpError(404, 'This chat no longer exists. Refresh chats before trying again.')
    }
    const path = `/api/sessions/${encodeURIComponent(id)}`
    const result = await this.request<{
      ok?: boolean; pinned?: boolean; title?: string | null; already_absent?: boolean;
      session_id?: string; operation?: string; revision?: number; execution_generation?: number | null; deleted_ids?: string[];
    }>(
      method === 'DELETE' ? `${path}?${this.query({ profile, ...identity })}` : path,
      { method, ...(method === 'PATCH' ? { body: JSON.stringify({ ...changes, profile, ...identity }) } : {}) },
    )
    if (!result || typeof result !== 'object') throw new Error('Hermes did not confirm the chat update. Refresh chats before trying again.')
    if (identity && !(method === 'DELETE' && result.ok === true && result.already_absent === true)) {
      if (result.ok !== true || result.session_id !== id || result.operation !== (method === 'PATCH' ? 'sidebar' : 'delete')
        || !Number.isSafeInteger(result.revision) || result.revision! < identity.expected_revision
        || result.execution_generation !== (identity.expected_generation ?? null)
        || (changes.title !== undefined && result.title !== null && typeof result.title !== 'string')
        || (method === 'DELETE' && (!Array.isArray(result.deleted_ids) || !result.deleted_ids.includes(id)
          || result.deleted_ids.some(value => typeof value !== 'string' || !value)))) {
        throw new Error('Hermes did not confirm the chat update. Refresh chats before trying again.')
      }
    }
    return result
  }

  async setPinned(id: string, pinned: boolean, profile: string, current: () => boolean = () => true) {
    const result = await this.mutateSession(id, profile, 'PATCH', { pinned }, current)
    if (result.ok !== true || result.pinned !== pinned) throw new Error('Hermes did not confirm the pin update.')
  }

  delete(id: string, profile?: string, current: () => boolean = () => true) {
    return this.mutateSession(id, profile, 'DELETE', {}, current)
  }
}
