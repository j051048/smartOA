export const RELEASE_VERSION_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-rc\.\d{1,6}(?:\.\d{1,6})?)?$/
export const BUILD_REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Public build metadata emitted as /version.json; it must never contain deployment secrets. */
export function buildInfo(version: string, revision: string | undefined | null = null) {
  const release = String(version || '').trim()
  if (!RELEASE_VERSION_PATTERN.test(release)) throw new Error('Web package version is invalid')
  const source = String(revision ?? '').trim()
  if (source && !BUILD_REVISION_PATTERN.test(source)) {
    throw new Error('CAMPUS_BUILD_REVISION must be empty or a commit SHA/immutable release tag')
  }
  return source ? { version: release, revision: source } : { version: release }
}
