// Both clients ask only when the user chooses the assistant. Never pass form text, OCR or review notes.
export type AdviceRequest =
  | { scene: 'guide'; category: string; amountCents: number; materials: string[] }
  | { scene: 'voucher' | 'supplement'; claimId: number; revision: number }
  | { scene: 'contract'; claimId: number; revision: number; attachmentId: number }
export const adviceNames = {
  guide: '报账智能引导', contract: '合同风险语义分析', voucher: '票据异常解释', supplement: '材料补正建议',
}
export const ratings = [
  { code: 'accurate', label: '准确' }, { code: 'partial', label: '部分准确' }, { code: 'wrong', label: '不准确' },
] as const
export const reasons = [
  { code: 'amount', label: '金额' }, { code: 'material', label: '材料' },
  { code: 'logic', label: '判断逻辑' }, { code: 'other', label: '其他' },
] as const
type Rating = typeof ratings[number]['code']
type Reason = typeof reasons[number]['code']
type Feedback = { adviceId: number; rating: Rating; reason: Reason | null }
type Draft = { rating: Rating | null; reason: Reason | null; changed: boolean; saving: boolean; error?: string }
export type Advice = {
  scene: AdviceRequest['scene']; source: 'rule' | 'llm'; state: 'pending' | 'ready' | 'fallback'
  message: string; manualReview: true
  adviceId?: number | null; rating?: Rating | null; reason?: Reason | null
  items: { title: string; detail: string; action: string; level: 'info' | 'warning'; page: number | null }[]
}
export type AdviceView = { busy: boolean; result?: Advice; error?: string; feedback?: Draft }

export function guideInput(category: string, amountCents: number, files: { code?: string }[]): AdviceRequest {
  const materials: string[] = []
  for (const { code } of files) {
    if (code && /^[a-z][a-z0-9_]{1,31}$/.test(code)) materials.push(code)
  }
  return { scene: 'guide', category, amountCents, materials }
}

export function adviceId(input: AdviceRequest) {
  return input.scene === 'contract' ? 'ai-contract-' + input.attachmentId : 'ai-' + input.scene
}

function text(value: unknown): value is string { return typeof value === 'string' && value.length <= 2000 }
function validFeedback(a: Advice) {
  // Older deployments return read-only reports without feedback metadata.
  if (a.adviceId == null) return a.rating == null && a.reason == null
  return a.source === 'llm' && a.state === 'ready' && Number.isSafeInteger(a.adviceId) && a.adviceId > 0 &&
    (a.rating == null ? a.reason == null : ratings.some(r => r.code === a.rating) &&
      (a.reason == null || reasons.some(r => r.code === a.reason)))
}
export function validAdvice(value: unknown, scene: Advice['scene']): value is Advice {
  const a = value as Advice | null
  return a?.scene === scene && a.manualReview === true && text(a.message) && validFeedback(a) &&
    ((a.source === 'rule' && (a.state === 'pending' || a.state === 'fallback')) || (a.source === 'llm' && a.state === 'ready')) &&
    Array.isArray(a.items) && a.items.length > 0 && a.items.length <= 64 &&
    a.items.every(i => !!i && text(i.title) && text(i.detail) && text(i.action) &&
      (i.level === 'info' || i.level === 'warning') &&
      (i.page === null || (Number.isSafeInteger(i.page) && i.page > 0 && i.page <= 30)))
}

type Read = (body: AdviceRequest, registerAbort: (fn: () => void) => void) => Promise<unknown>
export function readAdvice(input: AdviceRequest, read: Read, current: () => boolean, publish: (view: AdviceView) => void) {
  let stopped = false
  let local: Advice | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  const deadline = setTimeout(() => finish('等待超时，请按现有规则核对或稍后重试。'), 125_000)
  function stop() {
    stopped = true
    clearTimeout(timer)
    clearTimeout(deadline)
    abort?.()
    abort = undefined
  }
  function finish(error: string, keep = true) {
    if (active()) {
      // Never keep a result when access was lost or a different revision is now current.
      const result = local && keep ? { ...local, state: 'fallback' as const, message: '' } : undefined
      publish({ busy: false, result, error })
    }
    stop()
  }
  function active() { return !stopped && current() }
  async function load() {
    if (!active()) return stop()
    try {
      const result = await read(input, fn => { abort = fn })
      abort = undefined
      if (!active()) return stop()
      if (!validAdvice(result, input.scene)) return finish('建议内容无法核验，请对照原件人工核对。', false)
      const busy = result.state === 'pending'
      publish({ busy, result })
      if (!busy) return stop()
      local = result
      timer = setTimeout(load, 3000)
    } catch (failure) {
      const status = (failure as { status?: number } | null)?.status
      if (status && [401, 403, 404, 409].includes(status)) return finish('单据或访问权限已变化，请刷新后核对。', false)
      finish('暂未获取最新建议，请按现有规则核对或稍后重试。')
    }
  }
  publish({ busy: true })
  void load()
  return stop
}

type Send = (path: 'ai/advice' | 'ai/advice/feedback', body: AdviceRequest | (Feedback & { input: AdviceRequest }),
             onAbort: (fn: () => void) => void) => Promise<unknown>

// One controller per open card. Editing a rating never starts another model request.
export function openAdvice(input: AdviceRequest, send: Send, current: () => boolean, publish: (v: AdviceView) => void) {
  let view: AdviceView = { busy: true }
  let closed = false
  let abort: (() => void) | undefined
  function show(next: AdviceView) {
    view = next
    publish(next)
  }
  function display(next: AdviceView) {
    const a = next.result
    if (!a?.adviceId) return show(next)
    show({ ...next, feedback: { rating: a.rating ?? null, reason: a.reason ?? null, changed: false, saving: false } })
  }
  const cancelRead = readAdvice(input, (body, cancel) => send('ai/advice', body, cancel), current, display)
  function stop() {
    closed = true
    cancelRead()
    abort?.()
  }
  function edit(rating: Rating, reason: Reason | null) {
    if (closed || !current() || !view.feedback || view.feedback.saving) return
    const changed = rating !== view.result?.rating || reason !== (view.result?.reason ?? null)
    show({ ...view, feedback: { rating, reason, changed, saving: false } })
  }
  async function save() {
    const a = view.result, draft = view.feedback
    if (closed || !current() || !a?.adviceId || !draft?.rating || draft.saving || !draft.changed) return
    const { rating, reason } = draft
    show({ ...view, feedback: { ...draft, saving: true, error: undefined } })
    try {
      const answer = await send('ai/advice/feedback', { input, adviceId: a.adviceId, rating, reason },
        cancel => { abort = cancel }) as Feedback | null
      if (closed || !current()) return
      if (answer?.adviceId !== a.adviceId || answer.rating !== rating || answer.reason !== reason) throw new Error()
      display({ busy: false, result: { ...a, rating, reason } })
    } catch (failure) {
      if (closed || !current()) return
      const status = (failure as { status?: number } | null)?.status
      if (status && [401, 403, 404, 409].includes(status))
        return show({ busy: false, error: '建议已过期或权限已变化，请重新核对。' })
      show({ ...view, feedback: { ...draft, saving: false, error: '未能确认评价已保存，请重试。' } })
    } finally {
      abort = undefined
    }
  }
  return { stop, save,
    rate(rating: Rating) { edit(rating, view.feedback?.reason ?? null) },
    reason(code: Reason) {
      if (view.feedback?.rating) edit(view.feedback.rating, view.feedback.reason === code ? null : code)
    },
  }
}
