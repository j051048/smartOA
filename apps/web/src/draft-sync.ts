import { ApiError } from './api.ts'
import { createDraftRequest, sameContent, type CloudDraft, type DraftFields, type Material } from './claim-drafts.ts'
import type { Options } from './budgets'
import type { Report } from './material-previews'
import type { Precheck } from './reimbursement'

type Save = { fields: DraftFields; stamp: string }
type Write = Save & { path: string; payload: ReturnType<ReturnType<typeof createDraftRequest>> }

// One writer per open drawer. Enqueue immutable snapshots, never replace the live form with a response.
export function createDraftWriter(options: {
  active: () => boolean
  current: () => CloudDraft | undefined
  write: (path: string, body: Write['payload']) => Promise<CloudDraft>
  adopt: (draft: CloudDraft, stamp: string) => void
}) {
  const payload = createDraftRequest()
  let running: Promise<void> | undefined
  let uncertain: Write | undefined
  let stopped = false
  let conflict = false

  function guard() {
    if (stopped || !options.active()) throw new Error('登录状态已变化，请重新打开报账。')
    if (conflict) throw new ApiError('草稿已有变化，请先重新载入。', false, 409)
  }
  async function transfer(op: Write) {
    guard()
    const current = options.current()
    uncertain = op
    try {
      const draft = await options.write(op.path, op.payload)
      guard()
      if (!Number.isSafeInteger(draft.id) || draft.id < 1 || (current && draft.id !== current.id) ||
        draft.version !== (current?.version ?? 0) + 1 || !Array.isArray(draft.attachments) || !sameContent(op.fields, draft))
        throw new ApiError('保存结果与当前报账不符，请先重新载入。', false, 409)
      uncertain = undefined
      options.adopt(draft, op.stamp)
    } catch (error) {
      if (error instanceof ApiError && !error.disconnected) {
        uncertain = undefined
        if (error.status === 409 || error.status === 403) conflict = true
      }
      throw error
    }
  }
  async function sync(next: Save) {
    guard()
    // A lost create response may already have produced a draft. Recover its id with the
    // exact original request before sending subsequent edits, even if all fields changed.
    if (uncertain) await transfer(uncertain)
    guard()
    const current = options.current()
    if (current && sameContent(current, next.fields)) {
      options.adopt(current, next.stamp)
      return
    }
    await transfer({ ...next, path: current ? 'claim-drafts/' + current.id : 'claim-drafts',
      payload: payload(next.fields, current?.version) })
  }
  function save(fields: DraftFields, stamp: string) {
    const item = { fields: { ...fields, attachments: fields.attachments.map(f => ({ ...f })) }, stamp }
    const job = (running ?? Promise.resolve()).then(() => sync(item))
    running = job
    function release() { if (running === job) running = undefined }
    job.then(release, release)
    return job
  }
  return { save, idle: () => running, uncertain: () => !!uncertain, stop: () => { stopped = true } }
}

export function defaultProject(data: Options | undefined, item: DraftFields, selected: string) {
  if (!selected && !item.previousId && !item.projectCode && data?.required && data.projects.length === 1)
    return data.projects[0].code
}

export function inferredType(file: Material, report?: Report, rule?: Precheck) {
  if (file.code) return
  const row = report?.items.find(i => i.id === file.id && i.code === file.code)
  if (!row || row.state !== 'ready' || row.history.length) return
  const kind = row.contract ? 'contract' : row.voucher?.kind
  if (kind !== 'contract' && kind !== 'receipt' && kind !== 'invoice') return
  const allowed = (type: string) => rule?.requirements.some(r => r.code === type)
  if (!rule || allowed(kind)) return kind
  if (kind === 'receipt' && allowed('acceptance')) return 'acceptance'
  if (kind !== 'contract' && allowed('voucher')) return 'voucher'
}

export function canStart(item: DraftFields) {
  return !!(item.title.trim() || item.description.trim() || item.amountCents || item.attachments.length ||
    item.resubmissionNote?.trim() || item.previousId || item.repairId)
}
