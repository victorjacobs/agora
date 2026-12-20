import { randomBytes, timingSafeEqual } from 'node:crypto'
import { AgentStore, agentOwner, agentPrincipal, validAgentModelToken, type AgentReference } from './agent-store.ts'
import { AGENT_OLDEST_LIMIT, AGENT_SUMMARY_LIMIT, AGENT_SUMMARY_TTL, originalAgentAsk, summarizeAgent } from './agent-summary.ts'

import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import WebSocket, { WebSocketServer } from 'ws'
import { BridgeError, createAuthorization, endpointURL, NativeSession, upstreamURL } from './native-session.ts'
import { DEFAULT_SESSION_IDLE_SECONDS, MAX_PUSH_WATCHES, SessionStore, sessionOwner, type StoredSession, type PushWatch } from './session-store.ts'
import { validateSubscription, type PushConfig } from './push.ts'
import { PushObserver } from './push-observer.ts'

const CALLBACK_PATH = '/auth/native/callback'
const LOGIN_TTL = 5 * 60_000
const MAX_HTTP_BODY = 1024 * 1024
// A 10 MiB image expands to roughly 13.3 MiB of base64 before RPC metadata.
const MAX_WEBSOCKET_PAYLOAD = 16 * 1024 * 1024

// Slots are shared across bridge instances; queued work never holds transcript data.
let agentRefreshActive = 0
const agentRefreshQueue: Array<() => Promise<void>> = []
function pumpAgentRefreshes() {
  while (agentRefreshActive < 2 && agentRefreshQueue.length) {
    const run = agentRefreshQueue.shift()!
    agentRefreshActive++
    void run().catch(() => {}).finally(() => { agentRefreshActive--; pumpAgentRefreshes() })
  }
}

function logSocketError(peer: 'browser' | 'upstream', error: Error) {
  const code = (error as NodeJS.ErrnoException).code
  console.warn(JSON.stringify({
    event: 'agora.websocket.error', peer,
    code: code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' ? code : 'TRANSPORT_ERROR',
    maxPayloadBytes: MAX_WEBSOCKET_PAYLOAD,
  }))
}

interface Login {
  state: string
  verifier: string
  expires: number
  next: string
  origin: string
}
interface BrowserSession {
  native: NativeSession
  sockets: Set<WebSocket>
  lastUsed: number
  routes: Map<string, PushWatch>
  observer?: PushObserver
}

function cookie(request: IncomingMessage, name: string): string | undefined {
  return request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1)
}

function equal(first: string, second: string) {
  const a = Buffer.from(first)
  const b = Buffer.from(second)
  return a.length === b.length && timingSafeEqual(a, b)
}

function localOrigin(request: IncomingMessage): string {
  const host = request.headers.host
  const port = request.socket.localPort
  if (!host || ![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host)) {
    throw new BridgeError(403, 'Invalid local Host header.')
  }
  return `http://${host}`
}

function checkOrigin(request: IncomingMessage, origin: string, required = false) {
  const supplied = request.headers.origin
  if ((supplied && supplied !== origin) || (required && supplied !== origin) || request.headers['sec-fetch-site'] === 'cross-site') {
    throw new BridgeError(403, 'This request must come from the Agora application.')
  }
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

function redirect(response: ServerResponse, destination: string, cookies: string[] = []) {
  response.writeHead(303, { Location: destination, 'Set-Cookie': cookies, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  response.end()
}

export function publicOriginURL(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== 'https:' || value.replace(/\/$/, '') !== url.origin) {
    throw new Error('AGORA_PUBLIC_ORIGIN must be a canonical HTTPS origin without credentials, path, query, or fragment.')
  }
  return url
}

function safeNext(value: string | null) {
  if (!value || !/^\/(?:\?[^\r\n\\]*)?$/.test(value)) return '/'
  return value
}

function allowedRoute(path: string, method: string) {
  if (path === '/api/cron/jobs') return ['GET', 'POST'].includes(method)
  if (/^\/api\/cron\/jobs\/[^/]+$/.test(path)) return ['GET', 'PUT', 'DELETE'].includes(method)
  if (/^\/api\/cron\/jobs\/[^/]+\/runs$/.test(path)) return method === 'GET'
  if (/^\/api\/cron\/jobs\/[^/]+\/(pause|resume|trigger)$/.test(path)) return method === 'POST'
  if (method === 'GET' && ['/api/status', '/api/auth/providers', '/api/auth/me', '/api/agora/connection', '/api/media', '/api/media/proxy', '/api/fs/read-data-url', '/api/fs/download'].includes(path)) return true
  if (method === 'POST' && path === '/api/auth/ws-ticket') return true
  if (['PUT', 'DELETE'].includes(method) && path === '/api/learning/node') return true
  if (method === 'GET' && ['/api/sessions', '/api/sessions/search', '/api/profiles/active', '/api/memory', '/api/learning/graph', '/api/learning/node'].includes(path)) return true
  if (method === 'GET' && /^\/api\/sessions\/[^/]+\/(messages|mutation-snapshot)$/.test(path)) return true
  return ['GET', 'PATCH', 'DELETE'].includes(method) && /^\/api\/sessions\/[^/]+$/.test(path)
}

async function readBody(request: IncomingMessage, limit = MAX_HTTP_BODY): Promise<string | undefined> {
  const parts: Buffer[] = []
  let length = 0
  for await (const part of request) {
    length += part.length
    if (length > limit) throw new BridgeError(413, 'Request body is too large.')
    parts.push(Buffer.from(part))
  }
  return length ? Buffer.concat(parts).toString('utf8') : undefined
}

export class HermesBridge {
  readonly endpoint: URL
  readonly publicOrigin?: URL
  private sessionCookie: string
  private loginCookie: string
  private sessions = new Map<string, BrowserSession>()
  private logins = new Map<string, Login>()
  private socketServer = new WebSocketServer({ noServer: true, maxPayload: MAX_WEBSOCKET_PAYLOAD })
  private cleanupTimer: ReturnType<typeof setInterval>
  private fetcher: typeof fetch
  private store: SessionStore
  private agentStore?: AgentStore
  private agentDb?: string
  private agentJobs = new Map<string, { pending: boolean; attempted: number }>()
  private disposed = false
  private servers = new Set<Server>()
  private sessionIdleSeconds: number
  private pushConfig?: PushConfig

  constructor(endpoint: string, fetcher: typeof fetch = fetch, options: { publicOrigin?: string; sessionDb?: string; agentDb?: string; sessionIdleSeconds?: number; push?: PushConfig } = {}) {
    this.endpoint = endpointURL(endpoint)
    this.publicOrigin = options.publicOrigin === undefined ? undefined : publicOriginURL(options.publicOrigin)
    this.sessionCookie = this.publicOrigin ? '__Host-agora_session' : 'agora_local_session'
    this.loginCookie = this.publicOrigin ? '__Host-agora_login' : 'agora_local_login'
    this.fetcher = fetcher
    this.pushConfig = options.push
    this.agentDb = options.agentDb
    this.sessionIdleSeconds = options.sessionIdleSeconds ?? DEFAULT_SESSION_IDLE_SECONDS
    if (!Number.isSafeInteger(this.sessionIdleSeconds) || this.sessionIdleSeconds <= 0 || !Number.isSafeInteger(this.sessionIdleSeconds * 1000)) {
      throw new Error('AGORA_SESSION_IDLE_SECONDS must be a positive integer number of seconds.')
    }
    this.store = new SessionStore(options.sessionDb || ':memory:', JSON.stringify([this.endpoint.href, this.publicOrigin?.origin || '']))
    this.store.prune(Date.now() - this.sessionIdleSeconds * 1000)
    this.cleanupTimer = setInterval(() => this.cleanup(), 60_000)
    this.cleanupTimer.unref()
    if (this.pushConfig) for (const owner of this.store.pushOwners()) {
      const stored = this.store.getOwner(owner)
      if (stored) { const session = this.createSession(owner, stored); this.sessions.set(owner, session); this.startObserver(owner, session) }
    }
  }

  attach(server: Server) {
    this.servers.add(server)
    server.on('upgrade', this.upgrade)
    server.once('close', this.dispose)
  }

  dispose = () => {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.cleanupTimer)
    for (const server of this.servers) {
      server.off('upgrade', this.upgrade)
      server.off('close', this.dispose)
    }
    this.servers.clear()
    for (const session of this.sessions.values()) this.closeSession(session)
    this.sessions.clear()
    this.logins.clear()
    this.socketServer.close()
    this.store.close()
    this.agentStore?.close()
  }

  private createSession(id: string, stored?: StoredSession): BrowserSession {
    const native = new NativeSession(this.endpoint, this.fetcher, {
      tokens: stored?.tokens,
      onTokens: tokens => {
        if (this.disposed) throw new BridgeError(503, 'The Agora service is shutting down.')
        if (tokens) this.store.saveOwner(id, tokens, session.lastUsed)
        else this.removeSession(id)
      },
    })
    const session: BrowserSession = { native, sockets: new Set<WebSocket>(), lastUsed: stored?.lastUsed ?? Date.now(), routes: new Map() }
    return session
  }

  middleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    try { this.requestOrigin(request) }
    catch (error) {
      json(response, 403, { detail: error instanceof Error ? error.message : 'Invalid Host header.' })
      return
    }
    const path = (request.url || '').split('?')[0]
    if (!path.startsWith('/api/') && !path.startsWith('/auth/') && path !== '/login') return next()
    void this.handle(request, response).catch(error => {
      if (!response.headersSent) json(response, error instanceof BridgeError ? error.status : 502, {
        detail: error instanceof BridgeError ? error.message : 'Unable to reach the configured Hermes server.',
      })
      else response.end()
    })
  }

  private requestOrigin(request: IncomingMessage): string {
    if (!this.publicOrigin) return localOrigin(request)
    if (request.headers.host !== this.publicOrigin.host) throw new BridgeError(403, 'Invalid public Host header.')
    // The configured origin is authoritative; forwarding headers never choose callbacks or security policy.
    return this.publicOrigin.origin
  }

  private browserCookie(name: string, value: string, maxAge?: number) {
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${this.publicOrigin ? '; Secure' : ''}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const origin = this.requestOrigin(request)
    const url = new URL(request.url!, origin)
    const method = request.method || 'GET'
    response.setHeader('Cache-Control', 'no-store')
    if (url.pathname === CALLBACK_PATH && method === 'GET') {
      const loginId = cookie(request, this.loginCookie)
      const pending = loginId ? this.logins.get(loginId) : undefined
      const state = url.searchParams.get('state') || ''
      const code = url.searchParams.get('code') || ''
      if (!pending || pending.expires < Date.now() || pending.origin !== origin || !equal(state, pending.state) || !code) {
        throw new BridgeError(400, 'Invalid or expired login callback. Return to Agora and start sign-in again.')
      }
      this.logins.delete(loginId!)
      const id = randomBytes(32).toString('base64url')
      const session = this.createSession(sessionOwner(id))
      await session.native.exchange(code, pending.verifier)
      const previous = cookie(request, this.sessionCookie)
      if (previous) this.removeSession(sessionOwner(previous))
      this.sessions.set(sessionOwner(id), session)
      return redirect(response, pending.next, [this.browserCookie(this.sessionCookie, id, this.sessionIdleSeconds), this.browserCookie(this.loginCookie, '', 0)])
    }
    checkOrigin(request, origin, !['GET', 'HEAD'].includes(method))

    if (url.pathname === '/login' && method === 'GET') {
      this.cleanup()
      if (this.logins.size >= 100) throw new BridgeError(429, 'Too many pending sign-ins. Try again shortly.')
      const status = await new NativeSession(this.endpoint, this.fetcher).request('/api/status', {}, false)
      if (!status.ok || !(await status.json()).auth_flows?.includes('native_pkce')) {
        throw new BridgeError(502, 'This Hermes server does not advertise native_pkce login support.')
      }
      const authorization = createAuthorization(this.endpoint, `${this.publicOrigin ? origin : origin.replace('localhost', '127.0.0.1')}${CALLBACK_PATH}`)
      // The callback must return to the same browser cookie host. Use the IP
      // origin throughout local mode, since Hermes requires a loopback literal.
      if (!this.publicOrigin && !origin.startsWith('http://127.0.0.1:')) {
        return redirect(response, `http://127.0.0.1:${request.socket.localPort}${url.pathname}${url.search}`)
      }
      const id = randomBytes(32).toString('base64url')
      const previous = cookie(request, this.loginCookie)
      if (previous) this.logins.delete(previous)
      this.logins.set(id, { state: authorization.state, verifier: authorization.verifier, origin, expires: Date.now() + LOGIN_TTL, next: safeNext(url.searchParams.get('next')) })
      return redirect(response, authorization.url.href, [this.browserCookie(this.loginCookie, id, LOGIN_TTL / 1000)])
    }

    if (url.pathname === '/auth/logout' && method === 'POST') {
      const id = cookie(request, this.sessionCookie)
      if (id) this.removeSession(sessionOwner(id))
      const loginId = cookie(request, this.loginCookie)
      if (loginId) this.logins.delete(loginId)
      return redirect(response, '/', [this.browserCookie(this.sessionCookie, '', 0), this.browserCookie(this.loginCookie, '', 0)])
    }
    if (url.pathname === '/api/agora/agent') return this.handleAgent(request, response, url, method)
    if (url.pathname === '/api/agora/push') return this.handlePush(request, response, method)
    if (!allowedRoute(url.pathname, method)) throw new BridgeError(404, 'Unsupported Agora API route.')
    if (url.pathname === '/api/agora/connection') {
      return json(response, 200, { mode: this.publicOrigin ? 'hosted' : 'local', endpoint: this.endpoint.href.replace(/\/$/, '') })
    }
    const publicRoute = ['/api/status', '/api/auth/providers'].includes(url.pathname)
    const session = publicRoute ? undefined : this.browserSession(request)
    const native = session?.native || new NativeSession(this.endpoint, this.fetcher)
    const upstream = await native.request(url.pathname + url.search, { method, body: await readBody(request) }, !publicRoute)
    if (upstream.status >= 300 && upstream.status < 400) throw new BridgeError(502, 'Hermes unexpectedly redirected an API request.')
    const sessionId = cookie(request, this.sessionCookie)
    if (session && sessionId && upstream.ok && this.sessions.get(sessionOwner(sessionId)) === session) {
      response.setHeader('Set-Cookie', this.browserCookie(this.sessionCookie, sessionId, this.sessionIdleSeconds))
    }
    if (url.pathname === '/api/fs/download' && upstream.ok) {
      response.setHeader('Content-Disposition', upstream.headers.get('content-disposition') || 'attachment')
      response.setHeader('X-Content-Type-Options', 'nosniff')
    }
    response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' })
    response.end(Buffer.from(await upstream.arrayBuffer()))
  }

  private refreshAgent(owner: string, profile: string, entries: AgentReference[], session: BrowserSession, force = false) {
    const active = () => !this.disposed && [...this.sessions.values()].includes(session) && session.lastUsed > Date.now() - this.sessionIdleSeconds * 1000
    for (const entry of entries) {
      const key = JSON.stringify([owner, profile, entry.id])
      const job = this.agentJobs.get(key)
      if (job?.pending || !force && (entry.ask !== undefined && Date.now() - entry.cachedAt < AGENT_SUMMARY_TTL || job && Date.now() - job.attempted < AGENT_SUMMARY_TTL)) continue
      const state = { pending: true, attempted: Date.now() }
      this.agentJobs.set(key, state)
      agentRefreshQueue.push(async () => {
        try {
          if (!active()) return
          const base = `/api/sessions/${encodeURIComponent(entry.id)}`
          const query = `profile=${encodeURIComponent(profile)}`
          const metadata = await session.native.request(`${base}?${query}`)
          if (!active()) return
          if (!metadata.ok) throw new Error('Agent metadata unavailable.')
          const stored: unknown = await metadata.json()
          const identity = stored as { id?: unknown; profile?: unknown } | null
          if (identity?.id !== entry.id || identity.profile !== profile) throw new Error('Agent metadata identity changed.')
          const messages = await session.native.request(`${base}/messages?${query}&order=latest&limit=${AGENT_SUMMARY_LIMIT}&offset=0&inline_images=false&include_compacted=true`)
          if (!active()) return
          if (!messages.ok) throw new Error('Agent history unavailable.')
          const summary = summarizeAgent(stored, await messages.json(), entry.id, profile)
          if (this.agentStore!.get(owner, profile, entry.id)?.ask === undefined) {
            try {
              const oldest = await session.native.request(`${base}/messages?${query}&order=oldest&limit=${AGENT_OLDEST_LIMIT}&offset=0&inline_images=false&include_compacted=true`)
              if (!active()) return
              if (oldest.ok) Object.assign(summary, originalAgentAsk(await oldest.json(), entry.id, profile))
            } catch {
              // An unproven root must not fall back to a later user in the tail.
            }
          }
          const verified = await session.native.request('/api/auth/me')
          if (!active()) return
          if (!verified.ok || agentOwner(this.endpoint.href, await verified.json()) !== owner) throw new Error('Agent identity changed.')
          if (active()) this.agentStore!.saveSummary(owner, profile, entry.id, summary)
        } catch {
          if (active()) this.agentStore!.unavailable(owner, profile, entry.id)
        } finally { state.pending = false; state.attempted = Date.now() }
      })
    }
    pumpAgentRefreshes()
    return entries.some(entry => this.agentJobs.get(JSON.stringify([owner, profile, entry.id]))?.pending)
  }

  private async handleAgent(request: IncomingMessage, response: ServerResponse, url: URL, method: string) {
    const session = this.browserSession(request)
    if (!['GET', 'POST'].includes(method)) throw new BridgeError(405, 'Unsupported Agent metadata method.')
    const profile = url.searchParams.get('profile') || ''
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(profile) || [...url.searchParams.keys()].some(key => !['profile', 'before', 'id'].includes(key))) throw new BridgeError(400, 'An explicit valid profile is required.')
    const ids = url.searchParams.getAll('id')
    if (ids.length > 40 || ids.some(id => method !== 'GET' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id) || url.searchParams.has('before'))) throw new BridgeError(400, 'Invalid Agent reference lookup.')
    const before = Number(url.searchParams.get('before') || 0)
    if (!Number.isSafeInteger(before) || before < 0 || (method === 'POST' && url.searchParams.has('before'))) throw new BridgeError(400, 'Invalid Agent page cursor.')
    const identity = await session.native.request('/api/auth/me')
    if (!identity.ok) throw new BridgeError(identity.status === 401 ? 401 : 503, 'Agent identity is unavailable. Try again after reconnecting.')
    let owner: string, principal: string
    try { const value: unknown = await identity.json(); owner = agentOwner(this.endpoint.href, value); principal = agentPrincipal(value) }
    catch { throw new BridgeError(503, 'Agent view requires a verified stable Hermes principal.') }
    const stillCurrent = () => {
      if (this.browserSession(request) !== session) throw new BridgeError(401, 'Your Hermes login changed. Reopen Agent view.')
    }
    stillCurrent()
    const scope = JSON.stringify([this.endpoint.href.replace(/\/$/, ''), principal, profile])
    if (!this.agentDb) throw new BridgeError(503, 'Durable Agent metadata storage is unavailable.')
    this.agentStore ||= new AgentStore(this.agentDb)
    if (method === 'GET') {
      const entries = [...new Set(ids)].flatMap(id => {
        const entry = this.agentStore!.get(owner, profile, id)
        return entry ? [entry] : []
      })
      if (ids.length) return json(response, 200, { scope, principal, profile, entries: entries.map(({ id, order, created }) => ({ id, order, created })), preparedIds: [...new Set(ids)].filter(id => this.agentStore!.prepared(owner, profile, id)), hasMore: false, summaryCache: true, summaryPending: entries.some(entry => this.agentJobs.get(JSON.stringify([owner, profile, entry.id]))?.pending) })
      const page = this.agentStore.list(owner, profile, before)
      const summaryPending = this.refreshAgent(owner, profile, page.entries, session)
      return json(response, 200, { scope, principal, profile, ...page, preparedSessions: true, modelPreference: this.agentStore.modelPreference(owner, profile), summaryCache: true, summaryPending })
    }
    let value: unknown
    try { value = JSON.parse(await readBody(request, 16_384) || ''); stillCurrent() }
    catch (error) { if (error instanceof BridgeError) throw error; throw new BridgeError(400, 'Invalid Agent reference.') }
    const body = value as { id?: unknown; scope?: unknown; action?: unknown; ids?: unknown; readThrough?: unknown; model?: unknown; provider?: unknown } | null
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.scope !== 'string') throw new BridgeError(400, 'Invalid Agent request.')
    if (body.scope !== scope) throw new BridgeError(409, 'Your Hermes scope changed. Reopen Agent view before writing a reference.')
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id)
    if (body.action === 'model') {
      if (Object.keys(body).length !== 4 || !validAgentModelToken(body.model) || !validAgentModelToken(body.provider)) throw new BridgeError(400, 'Invalid Agent model preference.')
      const modelPreference = this.agentStore.saveModelPreference(owner, profile, { model: body.model, provider: body.provider })
      return json(response, 200, { scope, principal, profile, modelPreference })
    }
    if (body.action === 'refresh') {
      if (Object.keys(body).length !== 3 || !Array.isArray(body.ids) || body.ids.length > 40 || !body.ids.every(validId)) throw new BridgeError(400, 'Invalid Agent refresh.')
      const entries = [...new Set(body.ids as string[])].map(id => this.agentStore!.get(owner, profile, id))
      if (entries.some(entry => !entry)) throw new BridgeError(404, 'Agent reference not found.')
      const rows = entries as AgentReference[]
      const summaryPending = this.refreshAgent(owner, profile, rows, session, true)
      return json(response, 200, { scope, principal, profile, entries: rows, hasMore: false, summaryCache: true, summaryPending })
    }
    if (body.action === 'read') {
      if (Object.keys(body).length !== 4 || !validId(body.id) || !Number.isSafeInteger(body.readThrough) || (body.readThrough as number) < 0) throw new BridgeError(400, 'Invalid Agent read watermark.')
      const entry = this.agentStore.markRead(owner, profile, body.id, body.readThrough as number)
      if (!entry) throw new BridgeError(404, 'Agent reference not found.')
      return json(response, 200, { scope, principal, profile, entry, summaryCache: true })
    }
    const preparing = body.action === 'prepare'
    if (Object.keys(body).length !== (preparing ? 3 : 2) || !validId(body.id)) throw new BridgeError(400, 'Invalid Agent reference.')
    const metadata = await session.native.request(`/api/sessions/${encodeURIComponent(body.id)}?profile=${encodeURIComponent(profile)}`)
    // Fresh runtimes need not have a stored row until a model switch or first prompt.
    if (preparing && metadata.status === 404) {
      stillCurrent()
      return json(response, 200, { scope, principal, profile, id: body.id, prepared: false })
    }
    if (!metadata.ok) throw new BridgeError(metadata.status === 404 ? 404 : 503, 'The stored chat could not be verified. No Agent reference was written.')
    const stored = await metadata.json() as { id?: unknown; profile?: unknown }
    if (stored.id !== body.id || stored.profile !== profile) throw new BridgeError(502, 'Hermes returned a different stored chat identity. No Agent reference was written.')
    const verified = await session.native.request('/api/auth/me')
    if (!verified.ok) throw new BridgeError(verified.status === 401 ? 401 : 503, 'Agent identity is unavailable. No reference was written.')
    let verifiedOwner: string
    try { verifiedOwner = agentOwner(this.endpoint.href, await verified.json()) }
    catch { throw new BridgeError(503, 'Agent identity is unavailable. No reference was written.') }
    stillCurrent()
    if (verifiedOwner !== owner) throw new BridgeError(409, 'Your Hermes scope changed. No Agent reference was written.')
    if (preparing) {
      this.agentStore.prepare(owner, profile, body.id)
      return json(response, 200, { scope, principal, profile, id: body.id, prepared: true })
    }
    return json(response, 200, { scope, principal, profile, entry: this.agentStore.add(owner, profile, body.id), summaryCache: true })
  }

  private browserSession(request: IncomingMessage): BrowserSession {
    if (this.disposed) throw new BridgeError(401, 'This Agora service has stopped.')
    const rawId = cookie(request, this.sessionCookie)
    const id = rawId ? sessionOwner(rawId) : undefined
    let session = id ? this.sessions.get(id) : undefined
    if (id && !session) {
      const stored = this.store.getOwner(id)
      if (stored) { session = this.createSession(id, stored); this.sessions.set(id, session) }
    }
    if (!session) throw new BridgeError(401, 'Sign in to your Hermes server to continue.')
    if (session.lastUsed <= Date.now() - this.sessionIdleSeconds * 1000) {
      this.removeSession(id!)
      throw new BridgeError(401, 'Your Agora login expired after inactivity. Sign in again.')
    }
    session.lastUsed = Date.now()
    this.store.touchOwner(id!, session.lastUsed)
    return session
  }

  private upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((request.url || '').split('?')[0] !== '/api/ws') {
      if (this.publicOrigin) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    void this.connectSocket(request, socket, head).catch(error => {
      const status = error instanceof BridgeError ? error.status : 502
      if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} Connection rejected\r\nConnection: close\r\n\r\n`)
    })
  }

  private async connectSocket(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const origin = this.requestOrigin(request)
    checkOrigin(request, origin, true)
    const session = this.browserSession(request)
    const protocols = request.headers['sec-websocket-protocol']?.split(',').map(value => value.trim()) || []
    if (!protocols.includes('hermes-gateway-v1')) throw new BridgeError(400, 'Unsupported gateway protocol.')
    const ticketResponse = await session.native.request('/api/auth/ws-ticket', { method: 'POST' })
    if (!ticketResponse.ok) throw new BridgeError(ticketResponse.status, 'Hermes rejected the WebSocket ticket.')
    const { ticket } = await ticketResponse.json()
    if (typeof ticket !== 'string' || !ticket) throw new BridgeError(502, 'Hermes returned an invalid ticket.')
    if (this.sessions.get(sessionOwner(cookie(request, this.sessionCookie) || '')) !== session) throw new BridgeError(401, 'This Agora login was cancelled.')
    const url = upstreamURL(this.endpoint, '/api/ws')
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const upstream = new WebSocket(url, ['hermes-gateway-v1', `hermes-gateway-ticket.${ticket}`], { handshakeTimeout: 15_000, maxPayload: MAX_WEBSOCKET_PAYLOAD, followRedirects: false })
    let browser: WebSocket | undefined
    session.sockets.add(upstream)
    socket.once('close', () => upstream.terminate())
    // Attach the upstream reader before the upgrade completes so gateway.ready
    // cannot disappear between the remote handshake and the browser handshake.
    const observed = new Map<string, { profile?: string }>()
    const owner = sessionOwner(cookie(request, this.sessionCookie) || '')
    upstream.on('message', (data, binary) => {
      if (!binary) this.observeRoutes(owner, session, data.toString(), observed, false)
      if (browser?.readyState === WebSocket.OPEN) browser.send(data, { binary })
    })
    upstream.once('open', () => {
      if (socket.destroyed || !this.sessions.has(sessionOwner(cookie(request, this.sessionCookie) || ''))) { upstream.terminate(); socket.destroy(); return }
      this.socketServer.handleUpgrade(request, socket, head, connected => {
        browser = connected
        session.sockets.add(connected)
        connected.on('message', (data, binary) => {
          if (!binary) this.observeRoutes(owner, session, data.toString(), observed, true)
          if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary })
        })
        connected.on('error', error => { logSocketError('browser', error); upstream.terminate() })
        connected.on('close', () => { session.sockets.delete(connected); upstream.close() })
      })
    })
    upstream.on('error', error => {
      logSocketError('upstream', error)
      if (browser) browser.close(1011, 'Remote connection failed')
      else if (!socket.destroyed) socket.end('HTTP/1.1 502 Connection rejected\r\nConnection: close\r\n\r\n')
    })
    upstream.on('close', code => {
      session.sockets.delete(upstream)
      if (browser?.readyState === WebSocket.OPEN) browser.close((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999) ? code : 1011)
    })
  }

  private startObserver(owner: string, session: BrowserSession) {
    if (!this.pushConfig || !this.store.subscriptions(owner).length || (session.observer && session.observer.status !== 'off')) return
    session.observer = new PushObserver(owner, session.native, this.store, this.pushConfig,
      () => !this.disposed && this.sessions.get(owner) === session && session.lastUsed > Date.now() - this.sessionIdleSeconds * 1000,
      () => this.removeSession(owner))
  }

  private async handlePush(request: IncomingMessage, response: ServerResponse, method: string) {
    if (!['GET', 'POST', 'DELETE'].includes(method)) throw new BridgeError(405, 'Unsupported push operation.')
    const session = this.browserSession(request)
    const id = cookie(request, this.sessionCookie)!
    const owner = sessionOwner(id)
    const identity = await session.native.request('/api/auth/me')
    if (identity.status === 401) { this.removeSession(owner); throw new BridgeError(401, 'Sign in again.') }
    if (!identity.ok) throw new BridgeError(503, 'Hermes authentication is unavailable.')
    if (this.sessions.get(owner) !== session) throw new BridgeError(401, 'This login was cancelled.')
    response.setHeader('Set-Cookie', this.browserCookie(this.sessionCookie, id, this.sessionIdleSeconds))
    if (method === 'GET') return json(response, 200, {
      configured: Boolean(this.pushConfig), publicKey: this.pushConfig?.publicKey,
      devices: this.store.subscriptions(owner).map(subscription => sessionOwner(subscription.endpoint)),
      observer: session.observer?.status || 'off', watched: this.store.watches(owner).length,
    })
    let value: { subscription?: unknown; endpoint?: unknown }
    try { value = JSON.parse(await readBody(request, 8192) || '{}') } catch (error) {
      if (error instanceof BridgeError) throw error
      throw new BridgeError(400, 'Invalid push request.')
    }
    if (!value || typeof value !== 'object') throw new BridgeError(400, 'Invalid push request.')
    if (method === 'DELETE') {
      if (typeof value.endpoint !== 'string' || value.endpoint.length > 2048) throw new BridgeError(400, 'Invalid device endpoint.')
      this.store.deleteSubscription(owner, value.endpoint)
      if (!this.store.subscriptions(owner).length) { session.observer?.stop(); session.observer = undefined }
      return json(response, 200, { enabled: false })
    }
    if (!this.pushConfig) throw new BridgeError(503, 'Web Push is not configured by the operator.')
    const subscription = validateSubscription(value.subscription)
    try { this.store.saveSubscription(owner, subscription) } catch { throw new BridgeError(409, 'Could not link this device. Disable its old subscription or sign in again; eight devices maximum.') }
    for (const watch of session.routes.values()) {
      if (!this.store.watches(owner).some(row => row.runtime === watch.runtime)) this.store.saveWatch(owner, watch)
    }
    this.startObserver(owner, session)
    return json(response, 200, { enabled: true })
  }

  private observeRoutes(owner: string, session: BrowserSession, data: string, pending: Map<string, { profile?: string }>, outbound: boolean) {
    if (!this.pushConfig || this.disposed || this.sessions.get(owner) !== session) return
    try {
      for (const line of data.split('\n').filter(line => line.trim())) {
        const frame = JSON.parse(line)
        if (frame.jsonrpc !== '2.0' || frame.id === undefined) continue
        const id = String(frame.id)
        if (outbound) {
          if (['session.create', 'session.resume'].includes(frame.method) && pending.size < 128) pending.set(id, { profile: typeof frame.params?.profile === 'string' ? frame.params.profile : undefined })
          continue
        }
        const request = pending.get(id)
        pending.delete(id)
        if (!request || frame.error || !frame.result) continue
        const snapshot = frame.result
        const runtime = snapshot.session_id
        const stored = snapshot.stored_session_id || snapshot.session_key || snapshot.info?.stored_session_id
        const profile = snapshot.info?.profile_name || request.profile
        if (![runtime, stored, profile].every(value => typeof value === 'string' && value.length > 0 && value.length <= 256)) continue
        const existing = this.store.watches(owner).find(row => row.runtime === runtime)
        const watch: PushWatch = existing || { runtime, stored, profile, epoch: '', seq: 0, seen: [] }
        if (!session.routes.has(runtime) && session.routes.size >= MAX_PUSH_WATCHES) session.routes.delete(session.routes.keys().next().value!)
        session.routes.set(runtime, watch)
        this.store.saveWatch(owner, watch)
      }
    } catch { /* Observing metadata must never disrupt the browser's transport. */ }
  }

  private removeSession(id: string) {
    this.store.deleteOwner(id)
    const session = this.sessions.get(id)
    if (session) this.closeSession(session)
    this.sessions.delete(id)
  }

  private closeSession(session: BrowserSession) {
    session.observer?.stop()
    session.native.dispose()
    for (const socket of session.sockets) socket.terminate()
  }

  private cleanup() {
    const now = Date.now()
    for (const [id, login] of this.logins) if (login.expires < now) this.logins.delete(id)
    for (const [id, session] of this.sessions) {
      if (session.sockets.size) { session.lastUsed = now; this.store.touchOwner(id, now) }
      else if (session.lastUsed <= now - this.sessionIdleSeconds * 1000) this.removeSession(id)
    }
    this.store.prune(now - this.sessionIdleSeconds * 1000)
  }
}
