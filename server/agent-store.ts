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

export interface AgentReference { id: string; order: number; created: number }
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
      ) STRICT;`)
  }
  add(owner: string, profile: string, id: string) {
    this.database.prepare('INSERT OR IGNORE INTO agent_references (owner, profile, stored_id, created) VALUES (?, ?, ?, ?)').run(owner, profile, id, Date.now())
    const row = this.database.prepare('SELECT sequence, stored_id, created FROM agent_references WHERE owner = ? AND profile = ? AND stored_id = ?').get(owner, profile, id)!
    return { id: String(row.stored_id), order: Number(row.sequence), created: Number(row.created) }
  }
  get(owner: string, profile: string, id: string): AgentReference | undefined {
    const row = this.database.prepare('SELECT sequence, stored_id, created FROM agent_references WHERE owner = ? AND profile = ? AND stored_id = ?').get(owner, profile, id)
    return row ? { id: String(row.stored_id), order: Number(row.sequence), created: Number(row.created) } : undefined
  }
  list(owner: string, profile: string, before: number) {
    const rows = this.database.prepare('SELECT sequence, stored_id, created FROM agent_references WHERE owner = ? AND profile = ? AND (? = 0 OR sequence < ?) ORDER BY sequence DESC LIMIT 41').all(owner, profile, before, before)
    return { entries: rows.slice(0, 40).reverse().map(row => ({ id: String(row.stored_id), order: Number(row.sequence), created: Number(row.created) })), hasMore: rows.length > 40 }
  }
  close() { this.database.close() }
}
