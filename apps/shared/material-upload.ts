type FileRef = { id: number; name: string; size: number; code?: string; label?: string }
export type UploadProgress = (sent: number, total: number) => void
export type UploadRow = {
  index: number; name: string; state: '排队中' | '上传中' | '已上传' | '失败'; error?: string; percent?: number
}

// Keep File objects and temporary paths only in memory. Never serialize them to
// the mini-program view layer, device storage, telemetry or the cloud draft.
export function materialUpload<P extends { name?: string }, T extends FileRef>(
  picks: P[], replaceId?: number, type?: { code: string; label?: string },
) {
  const rows: UploadRow[] = picks.map((p, index) => ({ index, name: p.name || '第 ' + (index + 1) + ' 份照片', state: '排队中' }))
  const completed = new Map<number, number>()
  const snapshot = () => rows.map(row => ({ ...row }))
  let running = false
  return {
    discard(index: number) {
      if (!running && rows[index]?.state === '失败') rows[index].error = undefined
      return snapshot().filter(row => row.state !== '失败' || row.error)
    },
    async run(options: {
      active: () => boolean; files: () => T[]; send: (pick: P, progress: UploadProgress) => Promise<T>
      status: (rows: UploadRow[]) => void; message: (error: unknown) => string
      limit: number; retry?: number
    }) {
      if (running || !options.active()) return
      const { active, status, retry } = options
      const pending = rows.filter(row => retry === undefined ? row.state === '排队中'
        : row.index === retry && row.state === '失败' && row.error)
      if (!pending.length) return
      if (replaceId && !options.files().some(f => f.id === replaceId)) throw new Error('原文件已移除，请重新选取材料。')
      if (!replaceId && pending.length + options.files().length > options.limit) throw new Error('材料已达上限，请先移除多余文件。')
      running = true
      const update = () => {
        if (active()) status(snapshot().filter(row => row.state !== '失败' || row.error))
      }
      const uploaded = new Map<number, T>()
      async function worker() {
        while (pending.length && active()) {
          const row = pending.shift()!
          row.state = '上传中'
          row.error = undefined
          delete row.percent
          update()
          // A retry gets its own callback. Ignore late events from an earlier attempt.
          let listening = true
          try {
            const file = await options.send(picks[row.index], (sent, total) => {
              if (!listening || !active() || !Number.isSafeInteger(sent) || !Number.isSafeInteger(total)
                || total <= 0 || sent < 0 || sent > total) return
              const percent = Math.floor(sent * 100 / total)
              if (percent <= (row.percent ?? -1)) return
              row.percent = percent
              update()
            })
            if (!active()) return
            if (!Number.isSafeInteger(file?.id) || file.id <= 0 || !file.name || !file.size)
              throw new Error('无法确认上传结果，请重试。')
            if (options.files().some(f => f.id === file.id) || [...uploaded.values()].some(f => f.id === file.id))
              throw new Error('此材料已上传，请勿重复添加。')
            uploaded.set(row.index, file)
            row.state = '已上传'
          } catch (error) {
            row.state = '失败'
            row.error = options.message(error) || '请重试上传。'
          } finally {
            listening = false
            delete row.percent
          }
          update()
        }
      }
      try {
        // Emit a single ordered list, even when workers finish out of order.
        await Promise.all([worker(), worker()])
        if (!active() || !uploaded.size) return
        const files = [...options.files()]
        for (const [index, file] of [...uploaded].sort(([a], [b]) => a - b)) {
          if (replaceId) {
            const slot = files.findIndex(f => f.id === replaceId)
            if (slot < 0) throw new Error('原材料已变化，请重新选择。')
            files[slot] = { ...file, code: files[slot].code, label: files[slot].label }
          } else {
            const next = files.findIndex(f => (completed.get(f.id) ?? -1) > index)
            files.splice(next < 0 ? files.length : next, 0, type ? { ...file, ...type } : file)
          }
          completed.set(file.id, index)
        }
        return files
      } finally {
        running = false
      }
    },
  }
}
