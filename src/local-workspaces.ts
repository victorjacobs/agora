import type { ChatReference } from './hermes/last-chat'

export function workspaceMetadata() { return { bookmarks: [] as ChatReference[], available: false, error: '' } }
export type WorkspaceMetadata = ReturnType<typeof workspaceMetadata>
const same = (a: ChatReference, b: ChatReference) => a.id === b.id && a.profile === b.profile
const token = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f]/u.test(value)
const warning = 'Browser storage is unavailable or invalid. For later bookmarks last only in this tab.'
const browserStorage = { getItem: (key: string) => window.localStorage.getItem(key), setItem: (key: string, value: string) => window.localStorage.setItem(key, value) }

// Deliberately allowlist reference fields: never serialize SessionRow or a controller.
export class LocalWorkspaces {
  private key = ''
  private profile = ''
  constructor(public state: WorkspaceMetadata, private storage: Pick<Storage, 'getItem' | 'setItem'> = browserStorage) {}
  scope(endpoint: string, principal: string, profile: string) {
    const key = endpoint && principal && principal !== 'dashboard' && profile ? `agora.workspaces:${JSON.stringify([endpoint, principal, profile])}` : ''
    if (key === this.key) return
    this.key = key; this.profile = profile
    this.state.available = Boolean(key)
    this.reload()
  }
  private reference(value: unknown): ChatReference | undefined {
    if (!value || typeof value !== 'object') return
    const row = value as ChatReference
    if (token(row.id) && row.profile === this.profile) return { id: row.id, profile: row.profile }
  }
  reload() {
    this.state.bookmarks = []; this.state.error = ''
    if (!this.key) return
    try {
      const value = JSON.parse(this.storage.getItem(this.key) || '{"version":1,"bookmarks":[]}')
      if (value.version !== 1 || !Array.isArray(value.bookmarks)) throw new Error()
      const references = (values: unknown[]): ChatReference[] => values.flatMap(value => this.reference(value) || []).filter((row, index, rows) => rows.findIndex(other => same(row, other)) === index)

      this.state.bookmarks = references(value.bookmarks)
    } catch { this.state.error = warning }
  }
  private save() {
    if (!this.key) return
    const ref = ({ id, profile }: ChatReference) => ({ id, profile })
    try {
      this.storage.setItem(this.key, JSON.stringify({ version: 1, bookmarks: this.state.bookmarks.map(ref) }))
      this.state.error = ''
    } catch { this.state.error = warning }
  }

  saved(value: ChatReference) { return this.state.bookmarks.some(row => same(row, value)) }
  bookmark(value: ChatReference) {
    const reference = this.reference(value)
    if (!this.key || !reference) return
    this.state.bookmarks = this.saved(reference) ? this.state.bookmarks.filter(row => !same(row, reference)) : [...this.state.bookmarks, reference]
    this.save()
  }
}
