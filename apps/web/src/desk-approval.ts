import type { DeskClaim } from './desk'
import { approvers, notificationScope, type Claim, type User } from './office.ts'

// A workbench row is only a pointer. Always use the fresh, server-authorized
// detail for the opinion, current signer and flow version.
export function currentApproval(row: DeskClaim, claim: Claim, user: User) {
  return user.enabled && row.canDecide && row.state === 'in_review'
    && claim.id === row.id && claim.claimNo === row.claimNo && claim.revision === row.revision
    && claim.stage === row.stage && claim.amountCents === row.amountCents
    && user.roles.includes(approvers[claim.stage - 1]) && notificationScope(user, claim) === 'pending'
    && !!claim.flow && Number.isSafeInteger(claim.flow.version) && claim.flow.version >= 0
    && claim.flow.steps.some(step => step.stage === claim.stage && step.state === 'pending')
}
