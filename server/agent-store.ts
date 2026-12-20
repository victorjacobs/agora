import { boundedAgentAsk } from './agent-summary.ts'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function agentStorageOptions(environment: NodeJS.ProcessEnv = process.env) {
  const agentDb = environment.AGORA_APP_DB ?? join(environment.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'agora', 'application.sqlite')
  if (!agentDb || agentDb === ':memory:') throw new Error('AGORA_APP_DB must be a durable database path.')
  return { agentDb }
}

export function agentPrincipal(value: unknown): string {
  const principal = value as { provider?: unknown; user_id?: unknown; org_id?: unknown } | null
  if (!principal || typeof principal.provider !== 'string' || !principal.provider || typeof principal.user_id !== 'string' || !principal.user_id || (principal.org_id != null && typeof principal.org_id !== 'string')) {
    throw new Error('A verified stable Hermes principal is required for Agent view.')
  }
  return JSON.stringify([principal.provider, principal.user_id, principal.org_id || ''])
}

export function agentOwner(endpoint: string, value: unknown): string {
  return createHash('sha256').update(JSON.stringify([endpoint, agentPrincipal(value)])).digest('hex')
}

export interface AgentModelPreference { model: string; provider: string }
export function validAgentModelToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\s\u0000-\u001f\u007f]/u.test(value) && !value.startsWith('--')
}
export interface AgentReference { id: string; order: number; created: number; title?: string; ask?: string; rootKey?: string; updated?: number; replyCount: number | null; latestReplyId: number; readThrough: number; unread: boolean; unreadKey?: string; cachedAt: number; unavailable: boolean }
export interface AgentSummary { title?: string; ask?: string; rootKey?: string; updated?: number; replyCount: number | null; latestReplyId: number; assistantIds: number[]; cachedAt: number }
function reference(row: Record<string, unknown>): AgentReference {
  const latestReplyId = Number(row.latest_reply_id), readThrough = Number(row.read_through)
  return { id: String(row.stored_id), order: Number(row.sequence), created: Number(row.created),
    ...(typeof row.title === 'string' ? { title: row.title } : {}),
    ...(typeof row.ask === 'string' ? { ask: row.ask } : {}), ...(typeof row.root_key === 'string' ? { rootKey: row.root_key } : {}), ...(row.updated == null ? {} : { updated: Number(row.updated) }),
    replyCount: row.reply_count == null ? null : Number(row.reply_count), latestReplyId, readThrough,
    unread: latestReplyId > readThrough, ...(Number(row.unread_id) > readThrough ? { unreadKey: `row-${row.unread_id}` } : {}),
    cachedAt: Number(row.cached_at), unavailable: Boolean(row.unavailable) }
}
export class AgentStore {
  private database: DatabaseSync
  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      closeSync(openSync(path, 'a', 0o600)); chmodSync(path, 0o600)
    }
    this.database = new DatabaseSync(path)
    this.database.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS agent_references (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, profile TEXT NOT NULL,
        stored_id TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(owner, profile, stored_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_prepared_sessions (
        owner TEXT NOT NULL, profile TEXT NOT NULL, stored_id TEXT NOT NULL,
        PRIMARY KEY(owner, profile, stored_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_model_preferences (
        owner TEXT NOT NULL, profile TEXT NOT NULL, model TEXT NOT NULL, provider TEXT NOT NULL,
        PRIMARY KEY(owner, profile)
      ) STRICT;`)
    const columns = new Set(this.database.prepare('PRAGMA table_info(agent_references)').all().map(row => row.name))
    const additions: Record<string, string> = { title: 'TEXT', ask: 'TEXT', root_key: 'TEXT', updated: 'INTEGER', reply_count: 'INTEGER', latest_reply_id: 'INTEGER NOT NULL DEFAULT 0', read_through: 'INTEGER NOT NULL DEFAULT 0', unread_id: 'INTEGER NOT NULL DEFAULT 0', cached_at: 'INTEGER NOT NULL DEFAULT 0', unavailable: 'INTEGER NOT NULL DEFAULT 0', baseline_pending: 'INTEGER NOT NULL DEFAULT 1' }
    for (const [name, definition] of Object.entries(additions)) if (!columns.has(name)) this.database.exec(`ALTER TABLE agent_references ADD COLUMN ${name} ${definition}`)
  }
  prepare(owner: string, profile: string, id: string) {
    this.database.prepare('INSERT OR IGNORE INTO agent_prepared_sessions (owner, profile, stored_id) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM agent_references WHERE owner = ? AND profile = ? AND stored_id = ?)').run(owner, profile, id, owner, profile, id)
  }
  prepared(owner: string, profile: string, id: string) {
    return Boolean(this.database.prepare('SELECT 1 FROM agent_prepared_sessions WHERE owner = ? AND profile = ? AND stored_id = ?').get(owner, profile, id))
  }
  add(owner: string, profile: string, id: string) {
    this.database.prepare('INSERT OR IGNORE INTO agent_references (owner, profile, stored_id, created, baseline_pending) VALUES (?, ?, ?, ?, 0)').run(owner, profile, id, Date.now())
    this.database.prepare('DELETE FROM agent_prepared_sessions WHERE owner = ? AND profile = ? AND stored_id = ?').run(owner, profile, id)
    return this.get(owner, profile, id)!
  }
  get(owner: string, profile: string, id: string): AgentReference | undefined {
    const row = this.database.prepare('SELECT * FROM agent_references WHERE owner = ? AND profile = ? AND stored_id = ?').get(owner, profile, id)
    return row ? reference(row) : undefined
  }
  list(owner: string, profile: string, before: number) {
    const rows = this.database.prepare('SELECT * FROM agent_references WHERE owner = ? AND profile = ? AND (? = 0 OR sequence < ?) ORDER BY sequence DESC LIMIT 41').all(owner, profile, before, before)
    return { entries: rows.slice(0, 40).reverse().map(reference), hasMore: rows.length > 40 }
  }
  markRead(owner: string, profile: string, id: string, readThrough: number) {
    if (!Number.isSafeInteger(readThrough) || readThrough < 0) throw new Error('Invalid read watermark.')
    this.database.prepare('UPDATE agent_references SET read_through = MAX(read_through, ?) WHERE owner = ? AND profile = ? AND stored_id = ?').run(readThrough, owner, profile, id)
    return this.get(owner, profile, id)
  }
  saveSummary(owner: string, profile: string, id: string, summary: AgentSummary) {
    const row = this.database.prepare('SELECT baseline_pending FROM agent_references WHERE owner = ? AND profile = ? AND stored_id = ?').get(owner, profile, id)
    if (!row) return
    if (row.baseline_pending) this.markRead(owner, profile, id, summary.latestReplyId)
    const entry = this.get(owner, profile, id)!
    const unreadId = Math.min(...summary.assistantIds.filter(value => value > entry.readThrough), ...(entry.unreadKey ? [Number(entry.unreadKey.slice(4))] : []))
    this.database.prepare(`UPDATE agent_references SET ask = COALESCE(ask, ?), root_key = CASE WHEN ask IS NULL THEN ? ELSE root_key END, title = COALESCE(?, title), updated = COALESCE(?, updated), reply_count = ?, latest_reply_id = MAX(latest_reply_id, ?), unread_id = ?, cached_at = ?, unavailable = 0, baseline_pending = 0 WHERE owner = ? AND profile = ? AND stored_id = ?`).run(summary.ask === undefined ? null : boundedAgentAsk(summary.ask), summary.ask !== undefined && /^row-(?:0|[1-9]\d*)$/.test(summary.rootKey || '') && Number.isSafeInteger(Number(summary.rootKey!.slice(4))) ? summary.rootKey! : null, summary.title?.slice(0, 512) ?? null, summary.updated ?? null, summary.replyCount, summary.latestReplyId, Number.isFinite(unreadId) ? unreadId : 0, summary.cachedAt, owner, profile, id)
  }
  unavailable(owner: string, profile: string, id: string) {
    this.database.prepare('UPDATE agent_references SET unavailable = 1 WHERE owner = ? AND profile = ? AND stored_id = ?').run(owner, profile, id)
  }
  modelPreference(owner: string, profile: string): AgentModelPreference | null {
    const row = this.database.prepare('SELECT model, provider FROM agent_model_preferences WHERE owner = ? AND profile = ?').get(owner, profile)
    return row ? { model: String(row.model), provider: String(row.provider) } : null
  }
  saveModelPreference(owner: string, profile: string, choice: AgentModelPreference) {
    if (!validAgentModelToken(choice.model) || !validAgentModelToken(choice.provider)) throw new Error('Invalid model preference.')
    this.database.prepare('INSERT INTO agent_model_preferences(owner, profile, model, provider) VALUES (?, ?, ?, ?) ON CONFLICT(owner, profile) DO UPDATE SET model = excluded.model, provider = excluded.provider').run(owner, profile, choice.model, choice.provider)
    return this.modelPreference(owner, profile)!
  }
  close() { this.database.close() }
}
