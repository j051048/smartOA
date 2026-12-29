import uni from '@dcloudio/vite-plugin-uni'
import type { Plugin } from 'vite' with { 'resolution-mode': 'import' }

// 仅修改微信开发者工具的构建配置，保留空配置时的游客模式。
let appId = ''
const wechatProject: Plugin = {
  name: 'campus-wechat-project',
  enforce: 'post',
  configResolved(config) {
    appId = config.env.VITE_CAMPUS_WECHAT_APP_ID?.trim() || ''
  },
  generateBundle(_, bundle) {
    const file = bundle['project.config.json']
    if (!appId || file?.type !== 'asset') return
    if (!/^wx[a-zA-Z0-9]{16}$/.test(appId)) this.error('请检查 VITE_CAMPUS_WECHAT_APP_ID 的格式。')
    const project = JSON.parse(String(file.source))
    project.appid = appId
    file.source = JSON.stringify(project, null, 2)
  },
}

export default {
  plugins: [uni(), wechatProject],
}
