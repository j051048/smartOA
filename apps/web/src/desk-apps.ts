import { mayReview, permissions, type User } from './office.ts'

// 展示顺序只决定首页的八个位置。全部应用和搜索使用同一份已授权目录。
export function shortcutOrder(user: User, _hasAgents = true) {
  const { root, admin, technician, teacher, reviewer } = permissions(user)
  if (technician) return ['repairs', 'todo', 'messages', 'calendar', 'create']
  if (root) return ['onboarding','users','approvals','agents','policies','billing','models','maintenance','meals','risk','announcements','meetings','venues','repairs']
  if (admin) return ['announcements','meetings','venues','repairs','food','units','todo','calendar','create']
  if (teacher) return ['claim','leaves','repairs','venues',reviewer?'pending':'announcements','meetings','food','mine','calendar','todo']
  if (mayReview(user)) return ['pending','processed','budgets','payments','risk','archive','announcements','meetings','venues']
  if (reviewer && user.roles.includes('school_leader')) return ['pending','processed','payments','archive','announcements','meetings','venues','calendar']
  if (reviewer) return ['pending','processed','leaves','repairs','food','archive','announcements','meetings','venues','calendar','create']
  return ['todo','calendar','create','messages']
}

export function shortcutsFor<T extends {key: string}>(user: User, apps: T[]) {
  const granted = new Map(apps.map(app => [app.key, app]))
  return shortcutOrder(user,granted.has('agents')).flatMap(key => {
    const entry = granted.get(key)
    return entry ? [entry] : []
  }).slice(0, 8)
}

const aliases: Record<string,string> = {
  console:'管理控制台 管理首页', billing:'学校统一积分池 模拟计费 用量统计 对账单 额度追加 授权码 套餐 充值 账单冻结',
  creditApprovals:'学校积分充值 追加审批 充值订单',
  maintenance:'后台维护 运行健康 备份 恢复 清理 交付 版本',
  service:'客户服务 售后工单 进度跟踪 满意度评价 远程运维授权 升级时间 续费提醒 积分不足',
  meetings: '会议材料 会议纪要 出勤 会议签到 会议管理', meetingTasks:'会议督办 会议待办 纪要事项 落实反馈 改派 催办 验收',
  claim: '经费报销 发起报账 新建报账 一句话填单 智能填单',
  scan: '发票识别 扫票 扫描填单 OCR',
  agents: 'AI 智能体中心 积分 额度 计费 用量统计 调用记录 退还 智能填单 合同扫描',
  models: 'AI 大模型 模型配置 供应商 路由 费用预算 用量统计 调用日志 准确率 反馈',
  food: '食安 食品安全 餐厅 食堂自查 问题反馈 整改派单 验收 复核 超时催办 统计公示 众小合',
  meals: '食堂安全 陪餐 排班 调班 陪餐记录 食安 督办 众小合',
  travels: '出差 差旅申请 差旅报销 差旅报账 标准配置 行程核验 预借款 借款支付 抵扣 冲销 补付 还款 余款归还 凭证',
  purchases: '采购 事前申请 预算预占 合同审核 食堂采购 批次对账 到货验收 发票核销 转报账 合票 拆票 分次开票 红字发票 红冲 物资库存台账 入库 领用出库 盘点',
  payments: '财务支付 待付款 批量付款 付款审批 出纳 银行回单 付款登记 会计凭证 冲正 四方对账',
  paymentPolicy: '出纳 默认出纳 自动派单 付款二次审批 简易模式 严格模式',
  drafts: '草稿箱 续填 补件', progress: '申请进度 在途', notices: '收件箱', announcements: '通知回执',
  calendar: '日历', repairs: '维修', venues: '场地', leaves: '销假 证明',
  attendance: '请假 销假 年假 额度 统计 节假日 调休 校历',
}
export function appGroups<T extends {key: string; label: string; group: string}>(apps: T[], query: string) {
  const term = query.trim().toLowerCase()
  const groups = new Map<string, T[]>()
  for (const app of apps) {
    if (term && ![app.label,app.group,aliases[app.key]].join(' ').toLowerCase().includes(term)) continue
    if (!groups.has(app.group)) groups.set(app.group, [])
    groups.get(app.group)!.push(app)
  }
  return Array.from(groups, ([title, entries]) => ({ title, entries }))
}
