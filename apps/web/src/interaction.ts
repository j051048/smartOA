/** Read the live preference at the point of use. CSS alone cannot cancel an explicit JS smooth scroll. */
export function revealSection(target?: Element | null) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  target?.scrollIntoView({ block:'start', behavior:reduce ? 'instant' : 'smooth' })
}

export function canOpenSearch(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.shiftKey) return false
  const slash = event.key === '/' && !event.ctrlKey && !event.metaKey
  const command = event.key.toLowerCase() === 'k' && event.ctrlKey !== event.metaKey
  if (!slash && !command) return false
  const source = event.target
  if (source instanceof Element && source.closest('input, textarea, select, [contenteditable], [role=textbox], [role=combobox], [role=searchbox]')) return false
  return true
}

/** Includes teleported previews and native dialogs as well as Element Plus overlays. */
export function modalVisible() {
  return Array.from(document.querySelectorAll('.el-overlay, dialog[open], [aria-modal=true]'))
    .some(el => el.getClientRects().length > 0)
}
