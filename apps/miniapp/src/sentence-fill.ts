import type { Category } from './domain'
import type { AttendanceKind } from '../../shared/leave-attendance'

// Web 和小程序共用。沿用离线 DEMO 的 smartFields / timeHint，输出仅供逐项核对。
export type SentenceMode = 'repair' | 'leave' | 'meeting' | 'booking' | 'claim'
export type SentenceFields = Partial<{
  title: string; place: string; description: string
  category: Category; amount: string
  kind: AttendanceKind; reason: string
  start: string; end: string; opens: string; closes: string
  venueId: number; people: number; purpose: string
}>
export interface SentenceProps {
  mode: SentenceMode
  current: SentenceFields
  venues?: { id: number; name: string; enabled: boolean }[]
  meetingMode?: 'text' | 'venue' | 'booking'
  repairLocked?: boolean
  disabled?: boolean
}
type Field = keyof SentenceFields
type Value = string | number
export interface Suggestion {
  key: Field; label: string; before: string; after: string; value: Value; source: string; selected: boolean
}
export interface Review { rows: Suggestion[]; hint: string }

export function example({ mode, venues, current, repairLocked }: SentenceProps) {
  if (mode === 'claim') return repairLocked ? '教学楼投影仪维修，更换散热风扇' : '采购实验课用品，合计 1260 元'
  if (mode === 'repair') return '教学楼 A302，投影机开机后无画面'
  if (mode === 'leave') return '明天上午九点到十一点请病假，去医院复查'
  if (mode === 'meeting') return '后天 15:00-16:00，线上会议，教学例会'
  const room = venues?.find(v => v.enabled && v.id === current.venueId)
  return '明天 14:00-15:30，' + (room?.name || '图书馆报告厅') + '，教研分享，20人'
}

const pad = (n: number) => String(n).padStart(2, '0')
const shiftDay = (day: string, days: number) =>
  new Date(Date.parse(day + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10)
const weekday = (day: string) => (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7
function numberOf(word: string) {
  if (/^\d+$/.test(word)) return Number(word)
  const digits = word.replace(/两/g, '二').replace(/[零〇一二三四五六七八九]/g, d => String('〇一二三四五六七八九'.indexOf(d === '零' ? '〇' : d)))
  if (/^\d$/.test(digits)) return Number(digits)
  const m = digits.match(/^([1-9]?)十([1-9]?)$/)
  return m ? Number(m[1] || 1) * 10 + Number(m[2]) : NaN
}

const dates = /\d{4}[-/年]\d{1,2}[-/月]\d{1,2}[日号]?|\d{1,2}月\d{1,2}[日号]|大后天|后天|明天|明日|明早|明晚|今天|今日|今晚|今早|(?:下下|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]/g
function dayOf(word: string, today: string) {
  const parts = word.match(/\d+/g)
  if (parts) {
    const [year, month, day] = parts.length === 3 ? parts : [today.slice(0, 4), ...parts]
    const value = year + '-' + pad(Number(month)) + '-' + pad(Number(day))
    return /^20\d\d-/.test(value) && Number.isFinite(Date.parse(value)) && shiftDay(value, 0) === value ? value : ''
  }
  if (/周|星期|礼拜/.test(word)) {
    const distance = '一二三四五六日'.indexOf(word.slice(-1).replace('天', '日')) - weekday(today)
    const weeks = word.startsWith('下下') ? 2 : word.startsWith('下') ? 1 : !/^[本这]/.test(word) && distance < 0 ? 1 : 0
    return shiftDay(today, distance + 7 * weeks)
  }
  return shiftDay(today, word === '大后天' ? 3 : word === '后天' ? 2 : word.startsWith('明') ? 1 : 0)
}

const period = '(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)?'
const numeral = '[0-9零〇一二两三四五六七八九十]+'
const clock = period + '\\s*(' + numeral + ')(?:[:：](\\d+)|[点时](半|' + numeral + '分?)?)?'
const range = new RegExp(clock + '\\s*(?:[-~—–～至到])\\s*' + clock)
const countRange = new RegExp(numeral + '\\s*(?:[-~—–～至到或.]|人至)\\s*' + numeral + '\\s*个?人')
const partialClock = new RegExp(numeral + '(?:[:：]\\d+|[点时](?:半|' + numeral + '分?)?)', 'g')
function hourOf(period: string, word: string, minute: string) {
  let h = numberOf(word)
  const m = minute === '半' ? 30 : minute ? numberOf(minute.replace(/分$/, '')) : 0
  if (/下午|傍晚|晚上/.test(period) && h === 12) return ''
  if (/下午|傍晚|晚上/.test(period) && h < 12) h += 12
  if (period === '中午' && (h === 1 || h === 2)) h += 12
  if (period === '凌晨' && h === 12) h = 0
  if (!Number.isInteger(h) || h > 23 || !Number.isInteger(m) || m > 59 ||
    (/上午|早上|早晨/.test(period) && h > 12)) return ''
  return pad(h) + ':' + pad(m)
}

// 与会议表单手填开始时间时的建议一致。智能填单时两项签到时间分别由用户选择。
export function meetingTimes(start: string) {
  const shift = (minutes: number) => new Date(Date.parse(start + 'Z') + minutes * 60000).toISOString().slice(0,16)
  return { end: shift(60), opens: shift(-15), closes: shift(15) }
}

function timeHint(text: string, props: SentenceProps, today: string) {
  const words = text.match(dates) ?? []
  const [day, last] = words
  const body = text.replace(dates, ' ').replace(countRange, ' ')
  const times = body.match(range)
  const leave = props.mode === 'leave'
  const days = leave && body.match(new RegExp('(' + numeral + ')\\s*天'))
  const duration = days ? numberOf(days[1]) : 1
  const rest = (times ? body.replace(times[0], ' ') : body).replace(days ? days[0] : '', '').trim()
  const issue = { rest, hint: '请手动核对日期和起止时间（北京时间）。' }
  if (!day || words.length > 2 || !Number.isInteger(duration) || duration < 1 || duration > 365 ||
    /(?:\d[.．]\d+|半)\s*天|天半|小时/.test(body) ||
    (days && range.test(body)) || (times && range.test(rest)) ||
    (last && (days || !/[到至~～—–-]\s*$/.test(text.slice(0, text.lastIndexOf(last))))) ||
    /半天|[：:]\d|(?:\d|[一二两三四五六七八九十])[点时]|上午|下午|早上|晚上|中午|傍晚|凌晨/.test(rest)) return issue
  const from = dayOf(day, today)
  if (!from) return issue
  const to = last ? dayOf(last, /^(周|星期|礼拜)/.test(last) ? from : today) : shiftDay(from, duration - 1)
  if (!to || to < from || from < '2000-01-01' || to > '2099-12-31') return issue
  let start = '', end = ''
  let source = [day, last, times?.[0]?.trim(), days && days[0]].filter(Boolean).join(' · ')
  if (times) {
    const [, first, hour, minute, han, second, finish, min, chinese] = times
    const early = first || (day.endsWith('早') ? '早上' : day.endsWith('晚') ? '晚上' : '')
    start = hourOf(early, hour, minute || han)
    const late = second || (last?.endsWith('早') ? '早上' : last?.endsWith('晚') ? '晚上' : to === from ? early : '')
    end = hourOf(late, finish, min || chinese)
  } else if (leave && !/[早晚]$/.test(day) && !/[早晚]$/.test(last ?? '')) {
    start = props.current.start?.slice(11,16) || ''
    end = props.current.end?.slice(11,16) || ''
    source += ' · 沿用表内时刻'
  }
  if (!start || !end || from + start >= to + end) return issue
  return { rest, start: from + 'T' + start, end: to + 'T' + end, source, hint: '' }
}

const split = (s: string) => s.split(/[，,；;。\n]/).map(p => p.trim()).filter(Boolean)
const compact = (s: string) => s.replace(/\s/g, '').toLowerCase()

const categoryNames: Record<Category, string> = {
  procurement:'采购', repair:'维修', rental:'设备租赁', service:'服务', travel:'差旅',
}
const claimKinds: [Category, RegExp][] = [
  ['procurement', /采购|购买(?!服务)|购置|购入|购书|办公用品|教学用品/],
  ['repair', /维修|修理|检修|修缮/],
  ['rental', /(?:设备|投影仪|电脑|音响)租赁|租[赁用].{0,6}(?:设备|投影仪|电脑|音响)/],
  ['service', /服务费|购买服务|技术服务|印刷服务|印制服务|劳务费|服务报[销账]/],
  ['travel', /出差|差旅/],
]

// 只解析有人民币标记或明确金额前缀的数字。逐个核对，避免拿票号、单价或第二项金额填合计。
function claimMoney(text: string) {
  const candidates = []
  let rest = '', cursor = 0
  const amounts = /\d+(?:[,，.．]\d+)*/g
  for (let match = amounts.exec(text); match; match = amounts.exec(text)) {
    const start = match.index!, end = start + match[0].length
    const before = text.slice(0, start), after = text.slice(end)
    const prefix = before.match(/(?:(?:价税合计|合计|总计|共计|总额|总价|金额|实付|共花费|花费|共)(?:为|是)?\s*[:：]?\s*)?(?:人民币\s*)?[¥￥]?\s*$/)![0]
    const suffix = after.match(/^\s*(?:元整|元|块钱|人民币)/)?.[0] || ''
    if ((!prefix.trim() || prefix.trim() === '共') && !suffix) continue
    const left = before.slice(0, start - prefix.length), right = after.slice(suffix.length)
    const source = text.slice(left.length, end + suffix.length).trim()
    const number = match[0].replace(/，/g, ',').replace(/．/g, '.')
    const context = left.trim().replace(/[：:为是]$/, '').trim()
    const partial = /[.．\-/×*－−+＋～~至到或负约近超]$|(?:单价|预算|上限|预计|大概|退款|折扣|税额|优惠|不超过|每[^，,；;。\n]{0,3})$/.test(context)
      || !prefix.trim() && /(?:\d|\d[、/eE]|[万千百十])$/.test(context)
      || /^\s*(?:[./×*．\d~～至到或每]|左右|以上|以下|多|余|起|元|角|分|一[份件张台])/.test(right)
    const valid = /^(?:\d{1,9}|[1-9]\d{0,2}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(number)
      && !partial && (suffix || /^\s*(?:$|[，,；;。\n])/.test(right))
    const [whole, fraction = ''] = number.replace(/,/g, '').split('.')
    const amount = valid && /[1-9]/.test(number) ? String(Number(whole)) + '.' + fraction.padEnd(2,'0') : ''
    candidates.push({ amount, source })
    rest += text.slice(cursor, left.length) + ' '
    cursor = end + suffix.length
  }
  return { candidates, rest: (rest + text.slice(cursor)).trim() }
}

function repairFields(text: string) {
  const [first = '', ...parts] = split(text.replace(/^(?:我要|请帮我|帮我)?报修[：:\s]*/, ''))
  const match = first.match(/^(.*?[A-Za-z]?\d{3,4}\s*(?:教室|办公室|会议室|实验室|室|房)?)的?\s*(.+)$/)
    || first.match(/^(.*(?:教室|办公室|实验室|宿舍|厕所|卫生间|[一二三四五六七八九十\d]楼))的?\s*(.+)$/)
  const fault = /故障|损坏|异常|无法|没电|漏水|松动|坏了|不亮|不出|没声音|打不开|[无没]画面|黑屏|不工作|漏电|断电|堵塞|破裂|失灵|不通|不制冷|不运行|不显示|连不上|不启动|没反应/
  if (match && fault.test(match[2])) return { place: match[1].trim(), description: [match[2], ...parts].join('，') }
  if (parts.length && !fault.test(first)) return { place: first, description: parts.join('，') }
  return { place: '', description: fault.test(first) ? [first, ...parts].join('，') : '' }
}

export function smartFields(props: SentenceProps, sentence: string, now = Date.now()): Review {
  const { mode, venues, current, meetingMode } = props
  const text = sentence.trim().replace(/[０-９]/g, n => String(n.charCodeAt(0) - 65296))
  const rows: Suggestion[] = [], tips: string[] = []
  const display = (key: Field, value?: Value) => key === 'category' && value ? categoryNames[value as Category]
    : key === 'venueId' ? venues?.find(v => v.id === value)?.name || current.place || ''
    : String(value ?? '').replace(/^(\d{4}-\d\d-\d\d)T/, '$1 ')
  function offer<K extends Field>(key: K, label: string, value: SentenceFields[K], source: string, max?: number) {
    if (!value || !source) return
    if (max && String(value).length > max) { tips.push(label + '过长，请手填。'); return }
    const before = display(key, current[key]), after = display(key, value)
    rows.push({ key, label, before, after, value, source, selected: !before })
  }
  if (mode === 'claim') {
    const { candidates: amounts, rest } = claimMoney(text)
    const money = amounts.length === 1 ? amounts[0] : undefined
    const kinds = claimKinds.filter(([, rule]) => rule.test(text))
    if (props.repairLocked) tips.push('维修工单已锁定类别和金额，仅建议标题和事由。')
    else {
      if (money?.amount) offer('amount', '报账金额（元）', money.amount, money.source)
      else tips.push(amounts.length > 1 ? '发现多个金额，请手动核对报账合计。' : '未识别到明确的报账总额，请手填或写明“合计 1260 元”。')
      if (kinds.length === 1) {
        const [code, rule] = kinds[0]
        if (current.category !== code) offer('category', '报账类别', code, text.match(rule)![0])
      } else tips.push('请手动核对报账类别。')
    }
    const parts = split(rest.replace(/^(?:请帮我|帮我|我想|我要|申请)?(?:报账|报销)[：:\s]*/, ''))
      .map(p => p.replace(/^(?:事由|用途|标题)[：:\s]*/, ''))
      .filter(p => /[\u4e00-\u9fffA-Za-z]/.test(p) && !/^(?:报销|报账|合计|共计|金额|发票号|单号|预算|数量|日期|单价|每|预计|大约|[¥￥])/.test(p))
    if (kinds.length || amounts.length || /报账|报销|事由|用途|标题/.test(text)) {
      const title = parts[0] || ''
      offer('title', '报账标题', title, title, 100)
      const detail = parts.join('，')
      offer('description', '报账事由', detail, detail, 1000)
    }
  } else if (mode === 'repair') {
    const { place, description } = repairFields(text)
    const title = Array.from(split(description)[0] || '').slice(0, 28).join('')
    offer('place', '报修地点', place, place, 120)
    offer('title', '报修事项', title, title)
    offer('description', '故障描述', description, description, 1000)
  } else {
    const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10)
    const time = timeHint(text, props, today)
    const linked = meetingMode === 'booking'
    if (linked) tips.push('保留已关联预约的地点和时段。')
    else if ('start' in time && time.start) {
      offer('start', '开始时间', time.start, time.source)
      offer('end', '结束时间', time.end, time.source)
      if (mode === 'meeting') {
        const defaults = meetingTimes(time.start)
        offer('opens', '开放签到', defaults.opens, '按会议开始前 15 分钟建议')
        offer('closes', '签到截止', defaults.closes > time.end ? time.end : defaults.closes, '按开始后 15 分钟建议，最晚到会议结束')
      }
    } else tips.push(time.hint)
    if (mode === 'leave') {
      const kinds = (['事假','病假','其他','年假','调休'] as AttendanceKind[]).filter(k => k === '其他'
        ? /其他假|(?:^|[，,；;。\s])其他(?:$|[，,；;。\s])/.test(text) : text.includes(k))
      if (kinds.length === 1) offer('kind', '请假类型', kinds[0], kinds[0])
      const reason = split(time.rest.replace(/(?:我要|申请|需要)?请?(?:事假|病假|年假|调休|其他假)|请假/g,'')
        .replace(partialClock, '').replace(/(?:全天|半天|上午|下午|早上|晚上)/g, ''))
        .map(p => p.replace(/^(?:因为?|事由|原因)[：:\s]*/, '').trim())
        .filter(p => p && !/^(?:从|到|至|我|我要|开始|结束|共|申请|请|休|其他|[0-9:.． ]+)$/.test(p)).join('，')
      if (kinds.length === 1 || /(?:请假|事由|原因)/.test(text)) offer('reason', '请假事由', reason, reason, 500)
    } else {
      const count = new RegExp('(' + numeral + ')\\s*(?:个)?人', 'g')
      const people = count.exec(text)
      if (mode === 'booking' && people && !count.exec(text) && !countRange.test(text)) {
        const n = numberOf(people[1])
        if (n > 0 && n <= 99999) offer('people', '使用人数', n, people[0])
      }
      const parts = split(time.rest.replace(count,'').replace(/(?:预计|共计|共)\s*(?=[，,；;。]|$)/g,''))
      const purpose = /(?:^(?:会议主题|主题|用途|事由)(?:为|是)?|召开|举办|开展|举行|用于|进行|开(?!学|题|幕|班|放)(?=.{1,24}会$))[：:\s]*(.+)$/
      let title = '', place = ''
      for (const part of parts) {
        const cleaned = part.replace(/^(?:请帮我|帮我|我要|我想)?(?:预约|预订|预定|地点|在|到)?[：:\s]*的?/, '').trim()
        const match = cleaned.match(purpose)
        if (match && !/^(?:会议|会)$/.test(match[1])) title = match[1].trim()
        const chunk = (match ? cleaned.slice(0, match.index) : cleaned).trim().replace(/开会$/, '')
        if (!chunk) continue
        if (venues?.some(v => compact(v.name) === compact(chunk)) || /(?:会议室|教室|报告厅|体育馆|礼堂|活动室|大厅|线上|视频会议|腾讯会议|校外|酒店|宾馆|会场)/.test(chunk)) {
          place = place && place !== chunk ? '多个地点' : chunk
        } else if (!title && !/^(?:上午|下午|晚间|[0-9: ]+)$/.test(chunk) && (parts.length >= 2 || /(?:会议|例会|培训|研讨|分享|备课|交流会|联欢会|座谈会)$/.test(chunk))) title = chunk
      }
      if (!linked) {
        const matches = venues?.filter(v => compact(v.name) === compact(place)) || []
        if (matches.length === 1 && matches[0].enabled) offer('venueId', mode === 'meeting' ? '直接占用场馆' : '预约场馆', matches[0].id, place)
        else if (!matches.length && meetingMode === 'text' && /线上|视频会议|腾讯会议|校外|酒店|宾馆/.test(place))
          offer('place', '自定义地点（不占用场馆）', place, place, 120)
        else tips.push('未匹配唯一开放场馆，请核对地点。')
      }
      if (mode === 'booking') offer('purpose', '预约用途', title, title, 300)
      else offer('title', '会议主题', title, title, 100)
    }
  }
  return { rows, hint: rows.length || (mode === 'claim' && tips.length) ? tips.join('') : '没有识别到可填写的字段，请参照示例补充信息或手动填写。' }
}

export function selectedFields(rows: Suggestion[]): SentenceFields {
  const values: Record<string, string | number> = {}
  for (const row of rows) if (row.selected) values[row.key] = row.value
  return values
}
