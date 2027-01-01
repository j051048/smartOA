// One-shot Docker tasks for school delivery. It only plans and runs containers; DB logic stays in the job scripts.
import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BACKUP_ID = /^\d{8}T\d{6}Z-[a-f0-9]{32}$/
const SCHOOL_CODE = /^[a-z][a-z0-9_]{2,31}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/
const DIGEST = /@sha256:[a-f0-9]{64}$/
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
const COMMANDS = {
  grants: ['prepare', 'activate', 'regrant', 'audit', 'harden'],
  migrate: ['plan', 'apply', 'check'],
  init: [],
  backup: [],
  restore: [],
}
export const USAGE = `用法：node scripts/school-ops.mjs <grants|migrate|init|backup|restore> ... --image <固定 tag 或 digest> --env-file <环境文件>

一次性任务：不要复用常驻 API 容器，也不要 docker exec 注入凭据。以下镜像都由同一提交构建，但角色不同：
  grants / migrate  --image <project>-migrate:<tag>    （MySQL 8.4 + Node，默认入口为迁移脚本）
  init              --image <project>-api:<tag>        （API 镜像，入口为容器配置/建校程序）
  backup / restore  --image <project>-backup:<tag>     （MySQL 8.4 + Node，默认入口为备份脚本）

子命令：
  grants  <prepare|activate|regrant|audit|harden> --network <网络> [--ca-file <CA 宿主机文件>] --confirm <校码>
  migrate <plan|apply|check> [--baseline=032..050] --network <网络> [--ca-file <CA 宿主机文件>] --confirm <校码>
  init    --network <网络> [--ca-file <CA 宿主机文件>] --confirm <校码>
  backup  --network <网络> --backup-volume <备份卷> [--ca-file <CA 宿主机文件>] --confirm <校码>
  restore <备份编号> --backup-volume <备份卷> --recovery-volume <新恢复卷> --confirm <校码>   # 固定 --network none

--image 不接受 :latest 或无 tag 的镜像；请填本次任务对应镜像的同一提交不可变 tag 或 @sha256 digest。
非 demo 环境（CAMPUS_ENV=school）必须在 --confirm 填写环境文件中的校码；demo 不需要。
init 只接受 school 环境；--env-file 会整份传入临时容器，必须按任务拆分环境文件，不能传入常驻 API 的环境文件。
restore 不接收 --network，也不允许环境文件包含数据库连接或迁移/备份/管理员凭据。
环境文件含 CAMPUS_SCHOOL_DB_CA 时必须额外用 --ca-file 挂载宿主机上的 CA 文件；脚本只打印路径和摘要，不打印密钥。`

export class OpsRefusal extends Error {}

function refuse(message) {
  throw new OpsRefusal(message)
}

function validateImage(image) {
  if (typeof image !== 'string' || !image || /\s/.test(image) || image.startsWith('-')) refuse('--image 需要镜像引用，不能为空或以 - 开头')
  if (DIGEST.test(image)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*@sha256:[a-f0-9]{64}$/.test(image)) refuse('--image 镜像名称无效')
    return image
  }
  const colon = image.lastIndexOf(':')
  const slash = image.lastIndexOf('/')
  if (colon <= slash || colon === image.length - 1) refuse('--image 必须带明确的发布 tag，例如 campus-api:1.0.0-rc.2；不能依赖 latest')
  const tag = image.slice(colon + 1)
  if (tag.toLowerCase() === 'latest' || !TAG.test(tag)) refuse('--image 不接受 :latest 或非法 tag；请使用固定发布 tag 或 @sha256 digest')
  const repository = image.slice(0, colon)
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(repository) || repository.includes('//') || repository.endsWith('/')) {
    refuse('--image 镜像名称无效')
  }
  return image
}

function validateName(value, label) {
  if (typeof value !== 'string' || !NAME.test(value)) refuse(`${label} 名称无效：只允许字母、数字、点、下划线、连字符`)
  return value
}

function validateNetwork(value) {
  if (typeof value !== 'string' || !NAME.test(value) || ['bridge', 'host', 'none', 'default'].includes(value.toLowerCase())) {
    refuse('--network 必须是专用、自定义的 Docker 网络名（不能是 host、none、bridge 或 default）')
  }
  return value
}

function parseEnvFile(path) {
  let info
  try {
    info = statSync(path)
  } catch {
    refuse(`--env-file 不存在或不可读：${path}`)
  }
  if (!info.isFile()) refuse(`--env-file 不是普通文件：${path}`)
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    refuse(`--env-file 无法读取：${path}`)
  }
  const values = new Map()
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice(7).trim()
    const equals = line.indexOf('=')
    if (equals <= 0) continue
    const key = line.slice(0, equals).trim()
    if (!ENV_KEY.test(key)) continue
    let value = line.slice(equals + 1).trim()
    if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '').trim()
    }
    values.set(key, value)
  }
  return values
}

function parseCli(argv) {
  if (argv.length === 0 || argv[0] === 'help' || argv.includes('--help') || argv.includes('-h')) return { help: true }
  const command = argv[0]
  if (!(command in COMMANDS)) refuse(`未知任务：${command}`)
  const options = {}
  const positional = []
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') return { help: true }
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const equals = arg.indexOf('=')
    const name = equals >= 0 ? arg.slice(2, equals) : arg.slice(2)
    const allowed = new Set(['image', 'env-file', 'confirm'])
    if (['grants', 'migrate', 'init', 'backup'].includes(command)) allowed.add('network')
    if (['grants', 'migrate', 'init', 'backup'].includes(command)) allowed.add('ca-file')
    if (command === 'migrate') allowed.add('baseline')
    if (command === 'backup' || command === 'restore') allowed.add('backup-volume')
    if (command === 'restore') allowed.add('recovery-volume')
    if (!allowed.has(name)) {
      if (name === 'network' && command === 'restore') refuse('restore 固定使用 --network none，禁止传入 --network')
      refuse(`${command} 不支持参数 --${name}`)
    }
    if (Object.hasOwn(options, name)) refuse(`重复参数：--${name}`)
    let value
    if (equals >= 0) value = arg.slice(equals + 1)
    else {
      value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) refuse(`--${name} 缺少值`)
      index += 1
    }
    if (!value) refuse(`--${name} 不能为空`)
    options[name] = value
  }
  return { help: false, command, options, positional }
}

function safeMountTarget(target) {
  return /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(target)
}

function caMount(env, caFile) {
  const target = env.get('CAMPUS_SCHOOL_DB_CA')
  if (!target && !caFile) return []
  if (!target) refuse('--ca-file 只有在环境文件设置 CAMPUS_SCHOOL_DB_CA（容器内 CA 路径）时才能使用')
  if (!caFile) refuse('环境文件设置了 CAMPUS_SCHOOL_DB_CA；请使用 --ca-file 挂载宿主机上的 CA 文件')
  if (!safeMountTarget(target)) refuse('CAMPUS_SCHOOL_DB_CA 必须是安全的容器内绝对路径')
  const host = resolve(caFile)
  if (host.includes(',')) refuse('--ca-file 路径不能包含逗号')
  let info
  try {
    info = statSync(host)
  } catch {
    refuse(`--ca-file 不存在或不可读：${host}`)
  }
  if (!info.isFile()) refuse(`--ca-file 不是普通文件：${host}`)
  return ['--mount', `type=bind,source=${host},target=${target},readonly`]
}

function assertRestoreEnv(env) {
  for (const key of env.keys()) {
    if (/^CAMPUS_SCHOOL_(?:DB_|MIGRATION_|BACKUP_(?:USER|PASSWORD)$|DB_ADMIN_)/.test(key) || key.startsWith('CAMPUS_MYSQL_')) {
      refuse(`restore 环境文件不能包含数据库连接、迁移或备份账号凭据：${key}`)
    }
  }
}

export function buildPlan(argv) {
  const parsed = parseCli(argv)
  if (parsed.help) return { help: true }
  const { command, options, positional } = parsed
  const expected = COMMANDS[command]
  if (command === 'grants' || command === 'migrate') {
    if (positional.length !== 1 || !expected.includes(positional[0])) {
      refuse(`${command} 需要一个动作：${expected.join('|')}`)
    }
  } else if (command === 'restore') {
    if (positional.length !== 1 || !BACKUP_ID.test(positional[0])) refuse('restore 需要一个合法备份编号（例如 20261230T010203Z-<32位小写十六进制>）')
  } else if (positional.length !== 0) {
    refuse(`${command} 不接受位置参数`)
  }
  for (const required of ['image', 'env-file']) {
    if (!options[required]) refuse(`缺少必需参数 --${required}`)
  }
  const image = validateImage(options.image)
  const envPath = resolve(options['env-file'])
  const env = parseEnvFile(envPath)
  const mode = env.get('CAMPUS_ENV')
  if (mode !== 'school' && mode !== 'demo') refuse('环境文件必须设置 CAMPUS_ENV=school 或 CAMPUS_ENV=demo')
  if (command === 'init' && mode !== 'school') refuse('init 只能用于 school 环境；demo 不支持 --initialize-school')
  const schoolCode = env.get('CAMPUS_SCHOOL_CODE') || ''
  if (command === 'restore') {
    if (!options['backup-volume']) refuse('restore 缺少必需参数 --backup-volume')
    if (!options['recovery-volume']) refuse('restore 缺少必需参数 --recovery-volume')
    assertRestoreEnv(env)
  } else if (!options.network) {
    refuse(`${command} 缺少必需参数 --network`)
  }
  if (mode === 'school') {
    if (!SCHOOL_CODE.test(schoolCode)) refuse('环境文件缺少合法 CAMPUS_SCHOOL_CODE；非 demo 任务必须确认校码')
    if (options.confirm !== schoolCode) refuse(`非 demo 任务必须用 --confirm=<校码> 明确确认（环境文件中的 CAMPUS_SCHOOL_CODE）`)
  } else if (options.confirm && options.confirm !== schoolCode) {
    refuse('demo 环境若提供 --confirm，必须与环境文件中的 CAMPUS_SCHOOL_CODE 一致')
  }
  let network
  if (command !== 'restore') network = validateNetwork(options.network)
  const backupVolume = options['backup-volume'] ? validateName(options['backup-volume'], '--backup-volume') : null
  const recoveryVolume = options['recovery-volume'] ? validateName(options['recovery-volume'], '--recovery-volume') : null
  if ((command === 'backup' || command === 'restore') && !backupVolume) refuse(`${command} 缺少必需参数 --backup-volume`)
  if (command === 'restore' && !recoveryVolume) refuse('restore 缺少必需参数 --recovery-volume')
  if (command === 'migrate' && options.baseline && !/^0(?:3[2-9]|4[0-9]|50)$/.test(options.baseline)) {
    refuse('--baseline 只接受 032..050（旧校升级的已记录基线）')
  }

  const dockerArgs = ['run', '--rm', '--init', '--env-file', envPath]
  if (command === 'restore') {
    dockerArgs.push('--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--network', 'none')
    dockerArgs.push('--mount', `type=volume,source=${backupVolume},target=/backups,readonly`)
    dockerArgs.push('--mount', `type=volume,source=${recoveryVolume},target=/recovery`)
    dockerArgs.push(image, 'restore', positional[0])
  } else {
    dockerArgs.push('--cap-drop', 'ALL', '--network', network)
    if (command !== 'init') dockerArgs.push('--read-only', '--tmpfs', '/tmp')
    dockerArgs.push(...caMount(env, options['ca-file']))
    if (command === 'grants') {
      const action = positional[0]
      dockerArgs.push('--entrypoint', '/usr/local/bin/node', image, '/app/scripts/school-grants.mjs', action)
      if (action === 'harden' || action === 'regrant') {
        if (!SCHOOL_CODE.test(schoolCode)) refuse(`grants ${action} 需要环境文件中的合法 CAMPUS_SCHOOL_CODE`)
        dockerArgs.push(`--confirm=campus_${schoolCode}`)
      }
    } else if (command === 'migrate') {
      dockerArgs.push(image, positional[0])
      if (options.baseline) dockerArgs.push(`--baseline=${options.baseline}`)
    } else if (command === 'init') {
      dockerArgs.push(image, '--initialize-school')
    } else if (command === 'backup') {
      dockerArgs.push('--mount', `type=volume,source=${backupVolume},target=/backups`)
      dockerArgs.push(image, 'backup')
    }
  }

  const task = command === 'grants' || command === 'migrate' ? `${command}/${positional[0]}` : command
  const summaryParts = [
    'OPS_PLAN', `task=${task}`, `mode=${mode}`, `image=${image}`,
    `network=${command === 'restore' ? 'none' : network}`, `env_file=${envPath}`,
    `confirm=${mode === 'school' ? 'confirmed' : 'demo-not-required'}`,
  ]
  if (backupVolume) summaryParts.push(`backup_volume=${backupVolume}`)
  if (recoveryVolume) summaryParts.push(`recovery_volume=${recoveryVolume}`)
  if (options['ca-file']) summaryParts.push(`ca_file=${resolve(options['ca-file'])}`)
  return { help: false, task, schoolCode, summary: summaryParts.join(' '), dockerArgs }
}

async function main() {
  let plan
  try {
    plan = buildPlan(process.argv.slice(2))
  } catch (error) {
    if (error instanceof OpsRefusal) {
      console.error(`School ops refused: ${error.message}`)
      process.exitCode = 1
      return
    }
    throw error
  }
  if (plan.help) {
    console.log(USAGE)
    return
  }
  console.log(plan.summary)
  const result = spawnSync('docker', plan.dockerArgs, { stdio: 'inherit' })
  if (result.error) {
    console.error(`School ops failed: 无法执行 Docker CLI（${result.error.code || result.error.message}）`)
    process.exitCode = 1
  } else if (result.status !== 0) {
    console.error(`School ops failed: Docker 退出码 ${result.status ?? 'unknown'}`)
    process.exitCode = result.status || 1
  } else {
    if (plan.task === 'restore' && process.env.CAMPUS_DELIVERY_DIRECTORY) {
      try {
        const { privateDirectory, save, school } = await import('./school-backup-plan.mjs')
        if (!isAbsolute(process.env.CAMPUS_DELIVERY_DIRECTORY)) throw Error('Invalid directory')
        const code=school(plan.schoolCode)
        save(privateDirectory(process.env.CAMPUS_DELIVERY_DIRECTORY),code+'.restore.json',{code,at:Date.now()})
      } catch {
        console.error('隔离恢复成功，但未能写入交付记录。请检查专用目录，无需重复恢复。')
      }
    }
    console.log(`OPS_DONE task=${plan.task}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
