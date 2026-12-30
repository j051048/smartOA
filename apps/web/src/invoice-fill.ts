import { ref } from 'vue'
import { autoInvoicePatch, undoInvoicePatch, type ScanForm, type ScanPatch } from '../../shared/scan-fill.ts'
import type { Material } from './claim-drafts'
import type { Report } from './material-previews'

// Track only writes made in this drawer. A restored cloud draft never grants
// permission to clear or replace a field, even if it matches a new OCR result.
export function createInvoiceFill() {
  const uploaded = new Set<number>()
  const manual = new Set<keyof ScanPatch>()
  const applied = ref<{ id: number; patch: ScanPatch }>()
  function reset() {
    uploaded.clear()
    manual.clear()
    applied.value = undefined
  }
  function touch(key: keyof ScanPatch) {
    manual.add(key)
    if (applied.value) {
      delete applied.value.patch[key]
      if (!Object.keys(applied.value.patch).length) applied.value = undefined
    }
  }
  function undo(form: ScanForm) {
    const prior = applied.value
    if (!prior) return {}
    applied.value = undefined
    return undoInvoicePatch(form, prior.patch)
  }
  function update(form: ScanForm, files: Material[], report?: Report): ScanPatch {
    const current = report?.items.length === files.length && report.items.every((row,i) =>
      row.id === files[i].id && row.code === files[i].code) ? report : undefined
    const prior = applied.value
    if (prior) {
      const source = files.find(f => f.id === prior.id)
      if (!source || !['', 'voucher', 'invoice'].includes(source.code) ||
        current?.items.some(row => row.id !== prior.id && row.voucher?.kind === 'invoice'))
        return undo(form)
      // A correction on the original is shown for explicit comparison and
      // adoption. Do not silently overwrite a field the teacher has reviewed.
      return {}
    }
    const invoice = current?.items.find(row => !row.contract && row.voucher?.kind === 'invoice')
    if (!invoice || !uploaded.has(invoice.id)) return {}
    const patch = autoInvoicePatch(current, form)
    for (const key of manual) delete patch[key]
    if (Object.keys(patch).length) {
      uploaded.delete(invoice.id)
      applied.value = { id: invoice.id, patch }
    }
    return patch
  }
  return { applied, reset, touch, touched: (key: keyof ScanPatch) => manual.has(key), undo, update, uploaded: (id: number) => uploaded.add(id) }
}
