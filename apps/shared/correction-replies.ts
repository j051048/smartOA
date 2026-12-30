import type { CorrectionItem } from './correction-items'

// Store plain, editable lines in the same cloud note used by Web. Free-form replies stay intact.
function prefix(index: number) { return '【回复' + index + '】' }

export function correctionAnswer(note: string, index: number) {
  const head = prefix(index)
  const lines = note.split('\n').filter(line => line.startsWith(head))
  return lines.length === 1 ? lines[0].slice(head.length).trim() : ''
}

export function updateAnswer(note: string, index: number, text: string) {
  const head = prefix(index)
  const lines = note.split('\n')
  const at = lines.findIndex(line => line.startsWith(head))
  if (at !== -1 && lines.slice(at + 1).some(line => line.startsWith(head)))
    throw new Error('本项有多条回复，请在补正说明中合并后再修改。')
  const value = text.replace(/[\r\n]+/g, ' ').trim()
  if (at !== -1) {
    if (value) lines[at] = head + value
    else lines.splice(at, 1)
  } else if (value) {
    if (!note) lines.pop()
    lines.push(head + value)
  }
  const result = lines.join('\n')
  if (result.length > 1000) throw new Error('补正说明合计最多 1000 字，请精简后再保存。')
  return result
}

export function correctionProgress<T extends {id:number; name:string}>(items: CorrectionItem[], note: string, originals: T[], files: {id:number}[], expandLegacy = false) {
  // A comment after explicit requests stays a comment. A legacy text-only opinion can use optional replies.
  const legacy = !!items.length && !items.some(item => item.explicit)
  const split = legacy && (expandLegacy || items.some(item => !!correctionAnswer(note, item.index)))
  const rows = items.filter(item => item.explicit || split).map(item => {
    // Never bind a reference to a replacement by array position or file name.
    const original = originals.find(file => file.id === item.attachmentId)
    const kept = !!original && files.some(file => file.id === original.id)
    const page = item.page ? ' · 第 ' + item.page + ' 页' + (item.line ? '第 ' + item.line + ' 行' : '') : ''
    return { ...item, original, kept, pageLabel: page, reply: correctionAnswer(note, item.index) }
  })
  return { rows, answered: rows.filter(row => row.reply).length, legacy }
}

export function suggestedTitle(description: string) {
  const first = description.trim().split(/[\r\n。！？]/, 1)[0].trim()
  return Array.from(first).slice(0, 32).join('')
}
