// Compare the build metadata served by the API and the Web container.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-rc\.\d{1,6}(?:\.\d{1,6})?)?$/
const REVISION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const USAGE = `用法：node scripts/version-check.mjs --api <站点根地址> --web <站点根地址>

两个地址通常填写同一个已发布站点，例如 https://office.school.example 。
脚本读取 <api>/api/v1/status 与 <web>/version.json，要求版本一致且构建标识（CAMPUS_BUILD_REVISION）一致。
缺少构建标识时请用同一提交和该构建参数重新构建 API、Web 镜像；不要用运行时替换文件来绕过。`

export function normalizeRevision(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new Error('构建标识格式无效')
  const revision = value.trim()
  if (!revision) return null
  if (!REVISION.test(revision)) throw new Error('构建标识格式无效')
  return revision
}

export function compareVersions(apiStatus, webVersion) {
  if (!apiStatus || typeof apiStatus !== 'object' || apiStatus.service !== 'campus-office') {
    throw new Error('API 状态不是校园服务响应')
  }
  if (typeof apiStatus.version !== 'string' || !VERSION.test(apiStatus.version)) {
    throw new Error('API 未返回有效的 version；请先部署包含构建版本信息的新 API 镜像')
  }
  if (!webVersion || typeof webVersion !== 'object' || typeof webVersion.version !== 'string' || !VERSION.test(webVersion.version)) {
    throw new Error('Web 未返回有效的 version；请确认新 Web 镜像的 /version.json 可访问')
  }
  if (apiStatus.version !== webVersion.version) {
    throw new Error(`版本不一致：API=${apiStatus.version}，Web=${webVersion.version}`)
  }
  const apiRevision = normalizeRevision(apiStatus.revision)
  const webRevision = normalizeRevision(webVersion.revision)
  if (!apiRevision || !webRevision) {
    throw new Error(`缺少构建标识：API=${apiRevision || 'unknown'}，Web=${webRevision || 'unknown'}；请用 CAMPUS_BUILD_REVISION 重新构建同一提交的 API、Web 镜像`)
  }
  if (apiRevision !== webRevision) {
    throw new Error(`构建标识不一致：API=${apiRevision}，Web=${webRevision}`)
  }
  return { version: apiStatus.version, revision: apiRevision }
}

export function endpoint(base, path) {
  let url
  try {
    url = new URL(base)
  } catch {
    throw new Error('站点地址无效，请填写 https:// 开头的根地址')
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('请使用 HTTPS 站点地址（本机 localhost/127.0.0.1 可用 HTTP）')
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('站点地址必须只包含协议、主机和端口，不要带路径、参数或凭据')
  }
  return new URL(path, url.origin).href
}

async function fetchJson(url, fetchImpl, timeoutMs) {
  let response
  try {
    response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error(`${url} 请求超时`)
    throw new Error(`${url} 无法访问：${error?.message || error}`)
  }
  if (!response.ok) throw new Error(`${url} 返回 HTTP ${response.status}`)
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  if (!contentType.includes('application/json')) {
    throw new Error(`${url} 未返回 JSON；请确认站点已部署对应容器，且 /version.json 未被回退成 index.html`)
  }
  try {
    return await response.json()
  } catch {
    throw new Error(`${url} 返回的 JSON 无法解析`)
  }
}

export async function fetchVersions(apiBase, webBase, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const apiUrl = endpoint(apiBase, '/api/v1/status')
  const webUrl = endpoint(webBase, '/version.json')
  const [apiStatus, webVersion] = await Promise.all([
    fetchJson(apiUrl, fetchImpl, timeoutMs),
    fetchJson(webUrl, fetchImpl, timeoutMs),
  ])
  return { ...compareVersions(apiStatus, webVersion), apiUrl, webUrl }
}

function parseArguments(argv) {
  let api, web
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') return { help: true }
    const match = /^--(api|web)(?:=(.*))?$/.exec(arg)
    if (!match) throw new Error(`未知参数：${arg}`)
    if (match[1] === 'api' && api !== undefined || match[1] === 'web' && web !== undefined) throw new Error(`重复参数：--${match[1]}`)
    const value = match[2] !== undefined ? match[2] : argv[++index]
    if (!value) throw new Error(`--${match[1]} 缺少站点地址`)
    if (match[1] === 'api') api = value
    else web = value
  }
  if (!api || !web) throw new Error('必须同时提供 --api 和 --web')
  return { api, web }
}

async function main() {
  let options
  try {
    options = parseArguments(process.argv.slice(2))
  } catch (error) {
    console.error(`版本核对失败：${error.message}\n\n${USAGE}`)
    process.exitCode = 1
    return
  }
  if (options.help) {
    console.log(USAGE)
    return
  }
  try {
    const result = await fetchVersions(options.api, options.web)
    console.log(JSON.stringify({ ok: true, version: result.version, revision: result.revision, api: result.apiUrl, web: result.webUrl }))
  } catch (error) {
    console.error(`版本核对失败：${error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
