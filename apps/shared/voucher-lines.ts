// 教师与财务共用同一份明细编辑和核算逻辑。行号始终指向本次打开时的版本。
const names = { name: '品名', quantity: '数量', unitPrice: '单价（元）', amountCents: '行金额（元）',
  taxRate: '税率（%）', taxCents: '税额（元）' }
type Key = keyof typeof names
type SourceLine = { name: string; quantity: string | null; unitPrice: string | null; unitPriceCents: number | null
  amountCents: number | null; taxRate: string | null; taxCents: number | null; page: number }
export type Editable = { id: string; label: string; field: string; lineIndex: number | null; initial: string; text: string
  added?: boolean; deleted?: boolean; manual?: boolean; derived?: boolean; overridden?: boolean }
type Change = { field: Key | 'addLine' | 'deleteLine'; lineIndex: number; value: string | null }
const money = /^\d{1,10}(?:\.\d{1,2})?$/
const quantity = /^\d{1,16}(?:\.\d{1,12})?$/
const price = /^\d{1,10}(?:\.\d{1,16})?$/
const rate = /^\d{1,3}(?:\.\d{1,8})?$/
const cents = (s: string) => {
  const [integer, fraction = ''] = s.split('.')
  return Number(integer + fraction.padEnd(2, '0'))
}
const yuan = (n: number) => (n / 100).toFixed(2)

// 旧微信运行环境可能没有 BigInt。用十进制逐位相乘，最后只在分位做一次四舍五入。
function product(a: string, b: string, percent = false) {
  const x = a.replace('.', ''), y = b.replace('.', '')
  const places = (a.split('.')[1]?.length ?? 0) + (b.split('.')[1]?.length ?? 0) + (percent ? 2 : 0)
  const digits = new Array<number>(x.length + y.length).fill(0)
  for (let i = 0; i < x.length; i++)
    for (let j = 0; j < y.length; j++) digits[i + j + 1] += Number(x[i]) * Number(y[j])
  for (let i = digits.length - 1; i > 0; i--) {
    digits[i - 1] += Math.floor(digits[i] / 10)
    digits[i] %= 10
  }
  const s = digits.join('') + '000'
  const point = digits.length - places + 2
  const n = Number(s.slice(0, point)) + (s[point] >= '5' ? 1 : 0)
  return n <= 999999999999 ? yuan(n) : ''
}

function cells(index: number, invoice: boolean, line?: SourceLine): Editable[] {
  const keys: Key[] = ['name', 'quantity', 'unitPrice', 'amountCents']
  if (invoice) keys.push('taxRate', 'taxCents')
  return keys.map(field => {
    const raw = line?.[field] ?? (field === 'unitPrice' ? line?.unitPriceCents : null)
    const text = raw == null ? '' : typeof raw === 'number' ? yuan(raw) : raw
    return { field, lineIndex: index, id: field + '-' + index, label: names[field], text, initial: text,
      manual: !line || line.page === 0, added: !line }
  })
}
export function lineFields(doc: { kind: string; lines: SourceLine[] }) {
  const result: Editable[] = []
  doc.lines.forEach((row, i) => result.push(...cells(i, doc.kind === 'invoice', row)))
  return result
}
export function lineGroups(fields: Editable[]) {
  const groups: Editable[][] = []
  for (const f of fields) if (f.lineIndex != null) (groups[f.lineIndex] ??= []).push(f)
  return groups
}
export function appendLine(fields: Editable[], invoice: boolean) {
  const i = lineGroups(fields).length
  return i >= 500 ? fields : fields.concat(cells(i, invoice))
}
export function toggleLine(fields: Editable[], index: number) {
  const added = fields.find(f => f.lineIndex === index)?.added
  // 原票上的行可恢复，已录入的新行移除后只重排其他新行。
  if (!added) return fields.map(f => f.lineIndex === index ? { ...f, deleted: !f.deleted } : f)
  return fields.filter(f => f.lineIndex !== index).map(f => f.lineIndex != null && f.lineIndex > index
    ? { ...f, lineIndex: f.lineIndex - 1, id: f.field + '-' + (f.lineIndex - 1) } : f)
}

// 修改数量、单价或税率时即时刷新行金额和税额，随后仍可按票面修正舍入差异。
export function editCell(fields: Editable[], cell: Editable, text: string) {
  const result = fields.map(f => f.lineIndex === cell.lineIndex ? { ...f } : f)
  const row = lineGroups(result)[cell.lineIndex!]
  const get = (key: string) => row.find(f => f.field === key)!
  const current = get(cell.field)
  current.text = text
  current.derived = false
  if (['amountCents', 'taxCents'].includes(cell.field)) current.overridden = true
  const amount = get('amountCents'), tax = get('taxCents')
  if (cell.field === 'quantity' || cell.field === 'unitPrice') {
    const q = get('quantity').text.trim(), p = get('unitPrice').text.trim()
    const complete = quantity.test(q) && /[1-9]/.test(q) && price.test(p)
    // 只录入数量而无单价时，不可清除用户先前手工填写的行金额。
    if (!complete && !amount.derived) return result
    amount.derived = complete
    amount.overridden = false
    amount.text = complete ? product(q, p) : amount.initial
  }
  if (tax && !['name', 'taxCents'].includes(cell.field)) {
    const a = amount.text.trim(), r = get('taxRate').text.trim()
    const complete = money.test(a) && rate.test(r) && Number(r) <= 100
    if (!complete && !tax.derived) return result
    tax.derived = complete
    tax.overridden = false
    tax.text = tax.derived ? product(a, r, true) : tax.initial
  }
  return result
}
export const lineEdited = (f: Editable) => !!f.added || !!f.deleted || f.initial !== f.text.trim()

export function lineChanges(fields: Editable[]) {
  const changes: Change[] = []
  lineGroups(fields).forEach((row, lineIndex) => {
    const first = row[0]
    if (first.deleted) {
      changes.push({ field: 'deleteLine', lineIndex, value: null })
      return
    }
    const fail = (message: string) => { throw new Error('第 ' + (lineIndex + 1) + ' 项' + message) }
    if (!row.some(lineEdited)) return
    for (const f of row) {
      const s = f.text.trim()
      if (f.field === 'name' && !s) fail('请填写品名。')
      if (f.field === 'amountCents' && !s && (first.added || f.derived)) fail('请填写有效的金额，或补齐数量和单价。')
      // 输入被改回初值或清空，仍须显式告诉服务端保留票面值，不要再用公式覆盖。
      if (!(lineEdited(f) || f.overridden) || (first.added && !s && !f.overridden)) continue
      if (s) {
        if (f.field.endsWith('Cents') && !money.test(s)) fail(f.label + '需填写非负数，最多两位小数。')
        if (f.field === 'quantity' && (!quantity.test(s) || !/[1-9]/.test(s))) fail('数量应为正数，最多 12 位小数。')
        if (f.field === 'unitPrice' && !price.test(s)) fail('单价应为非负数，最多 16 位小数。')
        if (f.field === 'taxRate' && (!rate.test(s) || Number(s) > 100)) fail('税率应为 0 到 100，最多 8 位小数。')
      }
      const field = first.added && f.field === 'name' ? 'addLine' : f.field as Key
      changes.push({ field, lineIndex, value: s && field.endsWith('Cents') ? String(cents(s)) : s || null })
    }
  })
  return changes
}

export function lineSummary(fields: Editable[], invoice: boolean, expected: string, tax: string) {
  const entries = fields.filter(f => !f.deleted && f.field === 'amountCents')
  if (!entries.length) return { label: '暂无明细，可按原件补录。', warning: false }
  let warning = false
  function total(rows: Editable[], head: string) {
    if (!rows.every(f => money.test(f.text.trim()))) return '待补齐'
    const sum = rows.reduce((n, f) => n + cents(f.text.trim()), 0)
    const diff = money.test(head.trim()) ? sum - cents(head.trim()) : 0
    if (diff) warning = true
    return '¥' + yuan(sum) + (diff ? '（比票面' + (diff > 0 ? '多' : '少') + ' ¥' + yuan(Math.abs(diff)) + '）' : '')
  }
  const label = entries.length + ' 项 · ' + (invoice ? '未税' : '') + '合计 ' + total(entries, expected)
    + (invoice ? ' · 税额 ' + total(fields.filter(f => !f.deleted && f.field === 'taxCents'), tax) : '')
  return { label, warning }
}
