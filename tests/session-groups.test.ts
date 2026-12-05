import { describe, expect, it } from 'vitest'
import { groupSessions } from '../src/session-groups'

describe('sidebar groups', () => {
  it('keeps every age in one Recents section and preserves upstream recency order', () => {
    const sessions = [
      { id: 'recent', last_active: 1800000000 },
      { id: 'previous-day', last_active: 1799913600 },
      { id: 'previous-week', last_active: 1799395200 },
      { id: 'older', last_active: 1000000000 },
      { id: 'missing' },
      { id: 'invalid', last_active: NaN },
    ]
    const groups = groupSessions(sessions)
    expect(groups.map(group => [group.label, group.sessions.map(session => session.id)])).toEqual([
      ['Recents', ['recent', 'previous-day', 'previous-week', 'older', 'missing', 'invalid']],
    ])
    expect(groups[0]!.sessions).not.toBe(sessions)
    expect(sessions).toHaveLength(6)
  })

  it('omits empty sections', () => {
    expect(groupSessions([])).toEqual([])
  })
})
