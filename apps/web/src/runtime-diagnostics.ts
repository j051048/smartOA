export const queues = { preview: '上传预审', finance: '票据核验', contract: '合同风控', joint: '材料联审' }
type Queue = { code: keyof typeof queues; queued: number; running: number; failed: number; oldestSeconds: number }
type Performance = { requests: number; serverErrors: number; meanMs: number | null; cpuPercent: number | null; memoryPercent: number | null }
type Experience = { archived: number; meanSeconds: number | null; decided: number; returned: number; vouchers: number; corrected: number }
export type Report = {
  checkedAt: string; status: 'ok' | 'degraded'; database: boolean; risk: boolean
  ocr: boolean; alerts: string[]; queues: Queue[]
  performance?: Performance | null; forms?: { attempts: number; invalid: number } | null
  experience?: Experience | null
}

export const ratio = (n: number, total: number) => total > 0
  ? (n * 100 / total).toFixed(1) + '% · ' + n + '/' + total
  : '暂无样本'
export function actions(r: Report) {
  const hints = []
  if (!r.database) hints.push('检查数据库连通性、证书有效期和应用账号权限。')
  if (!r.risk) hints.push('检查风控服务进程和本机健康检查结果。')
  if (!r.ocr) hints.push('检查 OCR 模型文件和 Python 依赖，必要时先按原件人工复核。')
  if (r.alerts.some(k => k.endsWith('_slow'))) hints.push('比对排队时长、CPU 和内存使用情况，核对识别并发参数。')
  if (r.alerts.some(k => k.endsWith('_failures'))) hints.push('抽查失败的原件格式与清晰度，排除问题后单件重试。')
  if (r.performance?.serverErrors) hints.push('近 5 分钟发生服务错误，请在校内按时间核对日志。')
  return hints
}

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
// Project only known counters and enums. Never export identifiers, business ratios, arbitrary fields or text.
export function diagnostic(r: Report) {
  const p = r.performance
  return {
    checkedAt: new Date(r.checkedAt).toISOString(),
    services: { database: r.database === true, risk: r.risk === true, ocr: r.ocr === true },
    alerts: r.alerts.filter(k => typeof k === 'string' && /^(database|risk|ocr|(preview|finance|contract|joint)_(slow|failures))$/.test(k)),
    queues: r.queues.filter(q => typeof q.code === 'string' && Object.hasOwn(queues,q.code)).map(q => ({
      code: q.code, queued: count(q.queued), running: count(q.running), failed: count(q.failed), oldestSeconds: count(q.oldestSeconds),
    })),
    performance: p ? { requests: count(p.requests), serverErrors: count(p.serverErrors), meanMs: count(p.meanMs),
      cpuPercent: count(p.cpuPercent), memoryPercent: count(p.memoryPercent) } : null,
    suggestions: actions(r)
  }
}
