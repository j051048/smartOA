import { shallowRef } from 'vue'
import { request } from './api'
import { invalidPhotos, type RepairFile } from './repairs'

// 对报修与食堂工单复用照片校验和上传。仅重试同一份文件时复用已上传的编号。
export function useCasePhotos() {
  const photos = shallowRef<File[]>([])
  const ids = new WeakMap<File, RepairFile>()
  function addPhotos(event: Event) {
    const input = event.target as HTMLInputElement
    const files = [...photos.value, ...Array.from(input.files ?? [])]
    input.value = ''
    if (files.length === photos.value.length) return ''
    const error = invalidPhotos(files)
    if (!error) photos.value = files
    return error
  }
  async function uploadPhotos(progress: (text: string) => void) {
    const out: RepairFile[] = []
    for (const file of photos.value) {
      progress('正在上传 ' + (out.length + 1) + '/' + photos.value.length)
      let uploaded = ids.get(file)
      if (!uploaded) {
        const form = new FormData()
        form.append('file', file)
        uploaded = await request<RepairFile>('attachments', form)
        ids.set(file, uploaded)
      }
      out.push(uploaded)
    }
    return out
  }
  return { photos, addPhotos, uploadPhotos }
}
