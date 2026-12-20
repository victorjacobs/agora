import type { Approval } from './types'

export function isMemoryApproval(approval: Approval): boolean {
  return approval.tool_name === 'memory' || /^Save to memory:/i.test(approval.description || '')
}
