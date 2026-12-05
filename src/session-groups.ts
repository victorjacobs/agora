import type { SessionRow } from './hermes/types'

export function groupSessions(sessions: SessionRow[]) {
  return sessions.length ? [{ label: 'Recents', sessions: [...sessions] }] : []
}
