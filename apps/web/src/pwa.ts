export interface InstallPromptEvent extends Event {
  readonly platforms: string[]
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
  prompt(): Promise<void>
}

export interface RegisterPwaOptions {
  enabled: boolean
  container?: Pick<ServiceWorkerContainer, 'register'>
  onError?: (error: unknown) => void
}

export async function registerPwa({ enabled, container, onError }: RegisterPwaOptions): Promise<boolean> {
  if (!enabled) return false
  const target = container ?? (typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : undefined)
  if (!target) return false
  try {
    await target.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    return true
  } catch (error) {
    onError?.(error)
    return false
  }
}
