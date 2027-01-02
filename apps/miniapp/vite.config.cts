import uni from '@dcloudio/vite-plugin-uni'
import type { Plugin } from 'vite' with { 'resolution-mode': 'import' }
import { checkPublicSettings, wechatTarget } from './scripts/device-config'

// The compiler sees this flag, but the miniapp has no Node globals or secrets.
declare const process: { env: { CAMPUS_DEVICE_REHEARSAL?: string } }

// 仅修改微信开发者工具的构建配置，保留空配置时的游客模式。
let env: Record<string, string>
let device = false
const wechatProject: Plugin = {
  name: 'campus-wechat-project',
  enforce: 'post',
  configResolved(config) {
    checkPublicSettings(config.env)
    env = config.env
    device = config.mode === 'device'
  },
  generateBundle(_, bundle) {
    const file = bundle['project.config.json']
    if (file?.type !== 'asset') {
      if (device) this.error('未生成微信工程配置，请检查构建目标。')
      return
    }
    const target = wechatTarget(env.VITE_CAMPUS_WECHAT_APP_ID, env.VITE_CAMPUS_API_BASE_URL, device,
      process.env.CAMPUS_DEVICE_REHEARSAL === '1')
    const project = JSON.parse(String(file.source))
    project.appid = target.appId
    project.setting.urlCheck = target.device
    file.source = JSON.stringify(project, null, 2)
  },
}

export default {
  // Keep nullish coalescing out of builds consumed directly by older WebViews.
  build: { target: 'es2018' },
  plugins: [uni(), wechatProject],
}
