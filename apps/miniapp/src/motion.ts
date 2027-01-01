// WeChat returns a negative benchmark when hardware classification is unavailable.
export function lightweight() {
  try {
    const level=(uni.getDeviceInfo?.() as {benchmarkLevel?:number}|undefined)?.benchmarkLevel
    if(typeof level==='number' && level>0 && level<=10) return true
    // #ifdef H5
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // #endif
  } catch { /* Older clients keep the default controls. */ }
  return false
}
