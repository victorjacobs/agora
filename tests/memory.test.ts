import { describe, expect, it } from 'vitest'
import { isMemoryApproval } from '../src/hermes/memory'

describe('inline memory approval classification', () => {
  it('recognizes the memory tool and the legacy description prefix', () => {
    expect(isMemoryApproval({ tool_name: 'memory' })).toBe(true)
    expect(isMemoryApproval({ description: 'Save to memory: add to user profile' })).toBe(true)
    expect(isMemoryApproval({ description: 'SAVE TO MEMORY: update a preference' })).toBe(true)
  })

  it('keeps ordinary command approvals out of the memory card', () => {
    expect(isMemoryApproval({ description: 'Run command', command: 'memory cleanup' })).toBe(false)
    expect(isMemoryApproval({ tool_name: 'terminal', description: 'Review Save to memory: instructions' })).toBe(false)
    expect(isMemoryApproval({})).toBe(false)
  })
})
