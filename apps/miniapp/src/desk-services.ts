import { enabled, preset, type Modules } from '../../shared/school-modules.ts'
import { canReview, repairRole, roleNames, type User } from './office.ts'
import { leaveReviewer } from './leaves.ts'
import type { Filter } from './routing'

export type Destination = { url: string } | { filter: Filter } | { action: 'today' | 'schedule' | 'user' }
interface Service {
  key: string
  name: string
  icon: string
  tone: string
  target: Destination
  keywords: string
}
interface Section { name: string; entries: Service[] }
export const favoriteLimit = 8
const service = (key: string, name: string, icon: string, tone: string, target: Destination, keywords = ''): Service =>
  ({ key, name, icon: '/static/' + (icon === 'repair' ? icon : 'desk-' + icon) + '.png', tone, target, keywords })

// 入口只对校内职工展示。自查、核实和验收等操作另按接口返回的食堂辖区和当前权限开放。
export function foodAccess(user: User) {
  return user.roles.length > 0 && !user.roles.some(role => ['super_admin', 'vendor', 'repairer'].includes(role))
}

export function agentAccess(user: User) {
  return user.roles.length > 0 && !user.roles.some(role => role === 'vendor' || role === 'repairer')
}

// 先根据岗位生成可用入口，再从同一份目录中取首页快捷方式和搜索结果。
export function serviceCatalog(user: User, reviewer: boolean, repair: ReturnType<typeof repairRole>, modules:Modules=preset(1,true)) {
  const teacher = user.roles.includes('teacher')
  const business = teacher || reviewer
  const food = foodAccess(user)
  const claims: Service[] = []
  const office: Service[] = []
  const work: Service[] = []
  if (teacher) {
    claims.push(
      service('submit', '我要报账', 'bill', 'mint', { url: '/pages/precheck/index' }, '报销 发起报账 智能填单 一句话 合同'),
      service('scan', '发票扫描', 'scan', 'scan', { url: '/pages/precheck/index?scan=invoice' }, '拍照 识别 扫票 OCR'),
      service('drafts', '报账草稿', 'doc', 'orange', { url: '/pages/drafts/index' }, '报销 云草稿箱 续填 补件'),
      service('returns', '退回补件', 'reset', 'orange', { filter: 'rejected' }, '补正 重新提交'),
    )
  }
  if (reviewer) {
    claims.push(
      service('pending', '待我审批', 'todo', 'mint', { filter: 'pending' }, '报账 报销 审核'),
      service('processed', '我的已办', 'mine', 'blue', { filter: 'processed' }, '审批 已处理'),
    )
  }
  if (business) claims.push(service('archive', '归档查询', 'leave', 'purple', { filter: 'archive' }, '台账 报账 报销'))
  if (business && food && modules.budgets) claims.push(service('travels', '差旅与借款', 'calendar', 'cyan',
    { url: '/pages/travels/index' }, '出差申请 行程核验 预借款 抵扣 冲销 余款归还 差旅报销'))
  if (teacher || leaveReviewer(user.roles)) {
    office.push(service('leaves', teacher ? '请假申请' : '请假审批', 'clock', 'purple', { url: '/pages/leaves/index' },
      teacher ? '销假 考勤 假期额度 年假 调休' : '销假 分级审批'))
  }
  if (repair) {
    const name = { dispatcher: '报修派单', worker: '维修工单', reviewer: '维修费用', reporter: '校园报修' }[repair]
    office.push(service('repairs', name, 'repair', 'mint', { url: '/pages/repairs/index' },
      '维修 报修 ' + (user.roles.includes('vendor') ? '服务号 绑定' : '')))
  }
  if (food) office.push(service('food', '校园食安', 'he', 'food', { url: '/pages/food/index' }, '食堂安全 食安 食品安全 餐厅 就餐 食堂自查 问题反馈 整改派单 验收 复核 超时催办 统计公示 众小合'))
  if (food) office.push(service('meals', '陪餐管理', 'calendar', 'mint', { url: '/pages/meals/index' }, '我的陪餐 排班 轮值 换班 记录 履职 督办 月度台账 缺岗 补排'))
  if (food) office.push(service('purchases', teacher ? '采购申请' : '采购对账', 'todo', 'blue',
    { url: '/pages/purchases/index' }, '事前采购 采购审批 食堂采购 批次对账 预算预占 合同审核 到货验收 发票核销 合票 拆票 红冲'))
  if (food && modules.purchases) office.push(service('stock', '物资库存', 'doc', 'mint',
    { url: '/pages/stock/index' }, '物资台账 库存盘点 领用出库 入库 批次流水'))
  if (business || repair === 'dispatcher') {
    office.push(service('venues', repair === 'dispatcher' ? '场馆审批' : '场馆预约', 'calendar', 'cyan',
      { url: '/pages/venues/index' }, '会议室 场地'))
  }
  if (repair === 'dispatcher') {
    office.push(
      service('publish', '通知发布', 'notice', 'red', { url: '/pages/published/index?kind=notice' }, '行政通知 公告 发布 回执 催办'),
      service('host', '会议管理', 'meet', 'purple', { url: '/pages/published/index?kind=meeting' }, '发起会议 创建会议 动态签到码 出勤 会议材料 会议纪要 纪要任务 督办 验收'),
    )
  }
  if (business) {
    office.push(
      service('announcements', '行政通知', 'notice', 'red', { url: '/pages/notifications/index?tab=admin' }, '回执 公告'),
      service('meetings', '会议签到', 'meet', 'purple', { url: '/pages/meetings/index' }, '参会 会议材料 会议纪要 纪要任务 落实反馈'),
    )
  }
  work.push(service('tasks', '待办中心', 'todo', 'mint', { filter: 'todo' }, '待我处理'))
  if (business || food) {
    work.push(
      service('applications', '我的申请', 'mine', 'blue', { filter: 'mine' }, '已提交 历史'),
      service('progress', '申请进行中', 'clock', 'purple', { filter: 'progress' }, '进度 跟踪'),
    )
  }
  work.push(
    service('schedule', '我的日程', 'calendar', 'cyan', { action: 'today' }, '日历'),
    service('create', '新增日程', 'plus', 'mint', { action: 'schedule' }, '添加'),
  )
  const account: Service[] = []
  if (agentAccess(user)) {
    office.push(service('agents', '智能体中心', 'ke', 'agent', { url: '/pages/agents/index' }, 'AI 积分 众小科 运行记录'))
    account.push(service('usage', '用量统计', 'doc', 'purple', { url: '/pages/agent-usage/index' }, '智能体 积分 消耗 退还 运行记录'))
  }
  if (business) account.push(service('notices', '站内通知', 'bell', 'mint', { url: '/pages/notifications/index' }))
  account.push(
    service('messages', '业务消息', 'bell', 'mint', { url: '/pages/messages/index' }, '微信 消息提醒'),
    service('wechat', '微信订阅', 'notice', 'red', { url: '/pages/wechat/index' }, '绑定 解绑 授权'),
    service('account', '个人中心', 'user', 'blue', { action: 'user' }, '账号 密码 我的'),
  )
  const sections = [
    { name: '经费与审批', entries: claims }, { name: '校园服务', entries: office },
    { name: '我的工作', entries: work }, { name: '账号与消息', entries: account },
  ].map(group=>({...group, entries:group.entries.filter(e=>enabled(modules,e.key))})).filter(group => group.entries.length)
  const order = teacher
    ? ['submit', 'leaves', 'repairs', 'venues', reviewer?'pending':'announcements', 'meetings', 'food', 'applications', 'schedule']
    : reviewer
      ? ['pending', 'processed', 'leaves', 'repairs', 'food', 'venues', 'announcements', 'meetings', 'archive', 'applications']
      : ['publish', 'host', 'repairs', 'venues', 'food', 'schedule', 'create', 'messages', 'wechat', 'account']
  const byKey = new Map<string, Service>()
  for (const group of sections) for (const entry of group.entries) byKey.set(entry.key, entry)
  const favorites = order.map(key => byKey.get(key)).filter((s): s is Service => !!s).slice(0, favoriteLimit)
  return { favorites, sections }
}

export function deskRoles(user: User) {
  return [...new Set(user.roles.filter(role => Object.prototype.hasOwnProperty.call(roleNames, role)))]
}

export function validView(user: User, value: unknown) {
  const roles = deskRoles(user)
  return roles.length > 1 && typeof value === 'string' && roles.includes(value) ? value : 'all'
}

// A view only narrows the server-authorized catalog. Never substitute a role on API calls.
export function deskCatalog(user: User, modules: Modules, view = 'all') {
  const full = serviceCatalog(user, canReview(user), repairRole(user), modules)
  if (validView(user, view) === 'all') return full
  const scoped = { ...user, roles: [view] }
  const recommended = serviceCatalog(scoped, canReview(scoped), repairRole(scoped), modules)
  const allowed = new Set<string>()
  for (const group of recommended.sections) for (const entry of group.entries) allowed.add(entry.key)
  const sections = full.sections.map(group => ({
    ...group, entries: group.entries.filter(entry => allowed.has(entry.key)),
  })).filter(group => group.entries.length)
  return { sections, favorites: selectServices(sections, recommended.favorites.map(entry => entry.key)) }
}

export function selectServices(sections: Section[], keys: string[]) {
  const available = new Map<string, Service>()
  for (const group of sections) for (const entry of group.entries) available.set(entry.key, entry)
  return [...new Set(keys)].map(key => available.get(key)).filter((entry): entry is Service => !!entry).slice(0, favoriteLimit)
}

export type DeskCatalog = ReturnType<typeof serviceCatalog>
export function withFavorites(catalog: DeskCatalog, keys: unknown): DeskCatalog {
  if (!Array.isArray(keys)) return catalog
  const favorites = selectServices(catalog.sections, keys)
  return favorites.length ? { ...catalog, favorites } : catalog
}

export function searchServices(sections: Section[], query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return sections
  const words = term.split(/\s+/)
  return sections.map(group => ({
    name: group.name,
    entries: group.entries.filter(item =>
      words.every(word => [group.name, item.name, item.keywords].some(field => field.toLowerCase().includes(word)))),
  })).filter(group => group.entries.length)
}

// Use the authorized catalog. In the task tab we route filters locally to avoid switching
// to an already visible tab. An exact service name wins if a broad group matched too.
export function quickServices(catalog: DeskCatalog, query: string) {
  const phrase = query.trim()
  if (!phrase) return []
  const matches: Service[] = []
  for (const group of searchServices(catalog.sections, phrase)) {
    for (const entry of group.entries) {
      if ('filter' in entry.target && entry.target.filter === 'search') continue
      if (entry.name === phrase) matches.unshift(entry)
      else matches.push(entry)
    }
  }
  return matches.slice(0,4)
}
