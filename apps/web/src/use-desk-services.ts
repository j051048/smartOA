import { computed, ref, watch, type ComputedRef } from 'vue'
import { selectShortcuts, shortcutsFor } from './desk-apps.ts'
import type { User } from './office'

import { hasSession, request } from './api.ts'
import { loadServices, syncServices } from '../../shared/desk-sync.ts'
export function useDeskServices<T extends { key: string }>(user: () => User, catalog: ComputedRef<T[]>) {
  const editing = ref(false)
  const saved = ref<unknown>()
  const storageKey = computed(() => 'campus-office.v1.favorites/' + user().id)
  let revision:number|undefined, epoch=0
  async function refresh() {
    if(!hasSession())return
    const id=++epoch
    try {
      const remote=await loadServices(request)
      if(epoch!==id || editing.value)return
      revision=remote.revision
      if(!revision)return
      saved.value=remote.keys
      try { localStorage.setItem(storageKey.value,JSON.stringify(remote.keys)) } catch { /* session only */ }
    } catch { /* keep previously authorized shortcuts on weak networks */ }
  }
  watch(storageKey, key => {
    epoch++
    revision=undefined
    void refresh()
    editing.value = false
    try { saved.value = JSON.parse(localStorage.getItem(key) ?? 'null') }
    catch { saved.value = undefined }
  }, { immediate: true, flush: 'sync' })

  const shortcuts = computed(() => shortcutsFor(user(), catalog.value, saved.value))
  function save(keys: string[] | null) {
    // Commit only after the browser accepts the write. A reset restores live role defaults.
    const next = keys && selectShortcuts(catalog.value, keys).map(app => app.key)
    if (next && (!next.length || next.length !== keys?.length)) return '可用服务已变化，请重新选择。'
    try {
      if (next) localStorage.setItem(storageKey.value, JSON.stringify(next))
      else localStorage.removeItem(storageKey.value)
    } catch { return '未能保存，请检查浏览器的本地存储权限和空间后重试。' }
    saved.value = next
    return ''
  }
  async function saveSynced(keys:string[]|null) {
    const key=storageKey.value
    const selected=keys && selectShortcuts(catalog.value,keys).map(item=>item.key)
    if(selected && (!selected.length || selected.length!==keys?.length))return '可用服务已变化，请重新选择。'
    try {
      if(revision===undefined) {
        const current=await loadServices(request)
        if(storageKey.value!==key)return '当前账号已切换。'
        revision=current.revision
        if(revision && JSON.stringify(current.keys)!==JSON.stringify(saved.value)) {
          saved.value=current.keys
          return '其他设备已修改，请关闭编辑并重新打开。'
        }
      }
      const remote=await syncServices(request,revision,selected??[])
      if(storageKey.value!==key)return '当前账号已切换。'
      revision=remote.revision
      saved.value=selected
      save(selected)
      return ''
    } catch (e) {
      if(key===storageKey.value)revision=undefined
      return e instanceof Error?e.message:'同步失败，请检查网络并重试。'
    }
  }
  watch(editing, open=>{ if(!open)void refresh() })
  return { shortcuts, editing, save, saveSynced, refresh }
}
