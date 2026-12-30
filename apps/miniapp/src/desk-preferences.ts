import { selectServices, validView, type DeskCatalog } from './desk-services.ts'
import type { User } from './office'

// H5 storage is origin-local; WeChat builds may use different campus endpoints.
// Persist only a view id and ordered service keys. No names, session or business data.
export function deskPreferences(endpoint: string, user: User) {
  const prefix = 'campus.desk.v1/' + endpoint + '/' + user.id + '/'
  const read = (key: string): unknown => {
    try { return uni.getStorageSync(prefix + key) } catch { return undefined }
  }
  return {
    view: () => validView(user, read('view')),
    choose(view: string) {
      const next = validView(user, view)
      uni.setStorageSync(prefix + 'view', next)
      return next
    },
    favorites: (view: string) => read('favorites/' + validView(user, view)),
    save(view: string, catalog: DeskCatalog, keys: string[], reset: boolean) {
      const id = prefix + 'favorites/' + validView(user, view)
      if (reset) return uni.removeStorageSync(id)
      const allowed = selectServices(catalog.sections, keys).map(item => item.key)
      if (!allowed.length) throw new Error('请至少选择一项服务')
      uni.setStorageSync(id, allowed)
    },
  }
}
