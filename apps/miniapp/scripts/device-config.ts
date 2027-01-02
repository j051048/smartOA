// Shared by the uni compiler and the offline verification of the exported bundle.
// Never echo supplied values: a misconfigured URL may contain credentials.
export function wechatTarget(appId = '', origin = '', device = false, rehearsal = false) {
  // Only the isolated, offline rehearsal may build the known sample pair.
  // Its flag must not make any other combination of account and host acceptable.
  const sampleId = 'wxRehearsalOnly123'
  if (rehearsal) {
    if (!device || appId !== sampleId || origin !== 'https://campus-rehearsal.example.org') {
      throw new Error('离线演练只能使用配套的示例配置。')
    }
    return { appId, device: true }
  }
  if (!device && !appId && (!origin || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/?$/.test(origin))) {
    return { appId: 'touristappid', device: false }
  }
  if (!/^wx[A-Za-z0-9]{16}$/.test(appId) || appId === 'wx0000000000000000' || appId === sampleId) {
    throw new Error('微信真机包需要有效的 VITE_CAMPUS_WECHAT_APP_ID，不能使用游客或模拟账号。')
  }
  if (!/^https:\/\/[A-Za-z0-9.-]+\/?$/.test(origin)) {
    throw new Error('VITE_CAMPUS_API_BASE_URL 须为 HTTPS 服务根域名，请去掉端口、路径、查询参数和凭据。')
  }
  let host: string
  try { host = new URL(origin).hostname }
  catch { throw new Error('请检查 VITE_CAMPUS_API_BASE_URL 域名。') }
  const parts = host.split('.')
  if (parts.length < 2 || host.length > 253 || /^\d+(?:\.\d+)*$/.test(host)
    || /\.(?:localhost|local|internal|invalid|test|example)$/.test(host)
    || /(?:^|\.)example\.(?:com|org|net)$/.test(host)
    || parts.some(p => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))) {
    throw new Error('请使用手机可访问的 HTTPS 服务域名，不允许 IP、回环地址或本地名称。')
  }
  return { appId, device: true }
}

export function checkPublicSettings(env: Record<string, unknown>) {
  if (Object.keys(env).some(k => /^VITE_.*(?:SECRET|PASSWORD|PRIVATE_KEY|ACCESS_TOKEN|API_?KEY|COMPANY_AI_KEY|DEEPSEEK_KEY|GATEWAY_KEY)/i.test(k))) {
    throw new Error('检测到可能被打包的私密配置，请将密钥、密码和令牌移至服务端。')
  }
}
