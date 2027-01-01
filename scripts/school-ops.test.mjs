import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan, OpsRefusal } from './school-ops.mjs'

const dir = mkdtempSync(join(tmpdir(), 'campus-ops-'))
let sequence = 0
const image = 'registry.example/campus/api:1.0.0-rc.2'
const backupId = '20261230T010203Z-' + 'a'.repeat(32)

function writeEnv(name, contents) {
  const path = join(dir, `${sequence++}-${name}.env`)
  writeFileSync(path, contents)
  return path
}

function schoolEnv(extra = '') {
  return writeEnv('school', [
    'CAMPUS_ENV=school',
    'CAMPUS_SCHOOL_CODE=demo_school',
    'CAMPUS_SCHOOL_DB_HOST=mysql.internal',
    'CAMPUS_SCHOOL_DB_USER=campus_runtime',
    'CAMPUS_SCHOOL_DB_PASSWORD=super-secret-runtime',
    'CAMPUS_SCHOOL_DB_CA=/run/secrets/school-db-ca',
    extra,
  ].join('\n'))
}

function demoEnv() {
  return writeEnv('demo', 'CAMPUS_ENV=demo\nCAMPUS_DEMO_DB_HOST=mysql\nCAMPUS_MYSQL_PASSWORD=demo-secret\n')
}

const ca = writeEnv('ca', 'synthetic test certificate placeholder\n')
const caMountOption = (path) => `type=bind,source=${path},target=/run/secrets/school-db-ca,readonly`

test('grants 使用同镜像的 Node 入口，转发动作并挂载 CA，摘要不泄露环境变量', () => {
  const env = schoolEnv()
  const plan = buildPlan(['grants', 'prepare', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school'])
  assert.equal(plan.task, 'grants/prepare')
  assert.equal(plan.dockerArgs[0], 'run')
  assert.ok(plan.dockerArgs.includes('--read-only'))
  assert.deepEqual(plan.dockerArgs.slice(plan.dockerArgs.indexOf('--network'), plan.dockerArgs.indexOf('--network') + 2), ['--network', 'campus-net'])
  const mount = plan.dockerArgs.indexOf('--mount')
  assert.equal(plan.dockerArgs[mount + 1], caMountOption(ca))
  const entry = plan.dockerArgs.indexOf('--entrypoint')
  assert.deepEqual(plan.dockerArgs.slice(entry), ['--entrypoint', '/usr/local/bin/node', image, '/app/scripts/school-grants.mjs', 'prepare'])
  assert.match(plan.summary, /^OPS_PLAN task=grants\/prepare mode=school /)
  assert.match(plan.summary, /confirm=confirmed/)
  assert.ok(!plan.summary.includes('super-secret'))
  assert.ok(plan.dockerArgs.every((arg) => !arg.includes('super-secret')))
})

test('grants harden 自动追加校内库确认，restore 之外的命令拒绝 --network none', () => {
  const env = schoolEnv()
  const plan = buildPlan(['grants', 'harden', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school'])
  assert.deepEqual(plan.dockerArgs.slice(plan.dockerArgs.indexOf('--entrypoint')), ['--entrypoint', '/usr/local/bin/node', image, '/app/scripts/school-grants.mjs', 'harden', '--confirm=campus_demo_school'])
  assert.throws(() => buildPlan(['grants', 'audit', '--image', image, '--env-file', env, '--network', 'none', '--ca-file', ca, '--confirm', 'demo_school']), /--network/)
})

test('grants regrant 转发动作并追加校内库确认', () => {
  const env = schoolEnv()
  const plan = buildPlan(['grants', 'regrant', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school'])
  assert.equal(plan.task, 'grants/regrant')
  assert.deepEqual(plan.dockerArgs.slice(plan.dockerArgs.indexOf('--entrypoint')), ['--entrypoint', '/usr/local/bin/node', image, '/app/scripts/school-grants.mjs', 'regrant', '--confirm=campus_demo_school'])
})

test('migrate 透传动作、旧校基线和只读安全参数', () => {
  const env = schoolEnv()
  const base = ['migrate', 'plan', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']
  const plan = buildPlan([...base, '--baseline=035'])
  assert.deepEqual(plan.dockerArgs.slice(-3), [image, 'plan', '--baseline=035'])
  assert.ok(plan.dockerArgs.includes('--read-only'))
  assert.equal(buildPlan([...base, '--baseline=045']).dockerArgs.at(-1), '--baseline=045')
  assert.equal(buildPlan([...base, '--baseline=048']).dockerArgs.at(-1), '--baseline=048')
  assert.equal(buildPlan([...base, '--baseline=047']).dockerArgs.at(-1), '--baseline=047')
  assert.equal(buildPlan([...base, '--baseline=050']).dockerArgs.at(-1), '--baseline=050')
  assert.throws(() => buildPlan([...base, '--baseline=051']), /--baseline 只接受 032\.\.050/)
  assert.throws(() => buildPlan([...base, '--baseline=020']), /--baseline 只接受 032\.\.050/)
  assert.throws(() => buildPlan(['migrate', 'apply', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school', '--baseline']), /缺少值/)
})

test('init 通过 API 入口执行显式初始化，不添加只读根文件系统', () => {
  const env = schoolEnv()
  const plan = buildPlan(['init', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school'])
  assert.equal(plan.task, 'init')
  assert.deepEqual(plan.dockerArgs.slice(-2), [image, '--initialize-school'])
  assert.ok(!plan.dockerArgs.includes('--read-only'))
  assert.ok(!plan.dockerArgs.includes('--entrypoint'))
  assert.throws(() => buildPlan(['init', 'extra', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']), /不接受位置参数/)
})

test('backup 挂载命名备份卷和 CA，restore 断网且备份卷只读、恢复卷可写', () => {
  const env = schoolEnv()
  const backup = buildPlan(['backup', '--image', image, '--env-file', env, '--network', 'campus-net', '--backup-volume', 'campus-backups', '--ca-file', ca, '--confirm', 'demo_school'])
  assert.equal(backup.task, 'backup')
  assert.deepEqual(backup.dockerArgs.slice(-2), [image, 'backup'])
  const volume = backup.dockerArgs.indexOf(`type=volume,source=campus-backups,target=/backups`)
  assert.ok(volume > 0)
  assert.equal(backup.dockerArgs[volume - 1], '--mount')
  assert.ok(backup.dockerArgs.includes(caMountOption(ca)))

  const restoreEnv = writeEnv('restore', [
    'CAMPUS_ENV=school',
    'CAMPUS_SCHOOL_CODE=demo_school',
    'CAMPUS_SCHOOL_BACKUP_KEY=super-secret-backup-key',
    'CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD=super-secret-restore-password',
  ].join('\n'))
  const restore = buildPlan(['restore', backupId, '--image', image, '--env-file', restoreEnv, '--backup-volume', 'campus-backups', '--recovery-volume', 'campus-recovery', '--confirm', 'demo_school'])
  const at = restore.dockerArgs.indexOf('--network')
  assert.deepEqual(restore.dockerArgs.slice(at, at + 2), ['--network', 'none'])
  assert.ok(restore.dockerArgs.includes('type=volume,source=campus-backups,target=/backups,readonly'))
  assert.ok(restore.dockerArgs.includes('type=volume,source=campus-recovery,target=/recovery'))
  assert.deepEqual(restore.dockerArgs.slice(-3), [image, 'restore', backupId])
  assert.ok(restore.dockerArgs.includes('--read-only'))
  assert.ok(!restore.summary.includes('super-secret'))
  assert.ok(restore.dockerArgs.every((arg) => !arg.includes('super-secret')))
})

test('restore 拒绝 --network、数据库/迁移/备份账号凭据和非法备份编号', () => {
  const env = writeEnv('restore', 'CAMPUS_ENV=school\nCAMPUS_SCHOOL_CODE=demo_school\nCAMPUS_SCHOOL_BACKUP_KEY=key\n')
  const base = ['restore', backupId, '--image', image, '--env-file', env, '--backup-volume', 'campus-backups', '--recovery-volume', 'campus-recovery', '--confirm', 'demo_school']
  assert.throws(() => buildPlan([...base, '--network', 'campus-net']), /restore 固定使用 --network none/)
  assert.throws(() => buildPlan([...base, '--recovery-volume', 'other']), /重复参数/)
  assert.throws(() => buildPlan(['restore', 'not-a-backup-id', ...base.slice(2)]), /合法备份编号/)
  assert.throws(() => buildPlan(['restore', ...base.slice(1), '--recovery-volume', 'campus-recovery2']).dockerArgs, /./)
  for (const line of [
    'CAMPUS_SCHOOL_DB_PASSWORD=x',
    'CAMPUS_SCHOOL_MIGRATION_USER=x',
    'CAMPUS_SCHOOL_BACKUP_USER=x',
    'CAMPUS_SCHOOL_BACKUP_PASSWORD=x',
    'CAMPUS_SCHOOL_DB_ADMIN_USER=x',
    'CAMPUS_MYSQL_PASSWORD=x',
  ]) {
    const bad = writeEnv('bad-restore', `CAMPUS_ENV=school\nCAMPUS_SCHOOL_CODE=demo_school\n${line}\n`)
    assert.throws(() => buildPlan(['restore', backupId, '--image', image, '--env-file', bad, '--backup-volume', 'campus-backups', '--recovery-volume', 'campus-recovery', '--confirm', 'demo_school']), /不能包含数据库连接、迁移或备份账号凭据/)
  }
  assert.throws(() => buildPlan(['restore', backupId, '--image', image, '--env-file', env, '--backup-volume', 'campus-backups', '--confirm', 'demo_school']), /缺少必需参数 --recovery-volume/)
})

test('非 demo 任务必须确认校码，demo 免确认但不允许错误确认', () => {
  const env = schoolEnv()
  const base = ['grants', 'audit', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca]
  assert.throws(() => buildPlan(base), /必须用 --confirm=<校码>/)
  assert.throws(() => buildPlan([...base, '--confirm', 'another_school']), /必须用 --confirm=<校码>/)
  assert.ok(buildPlan([...base, '--confirm', 'demo_school']).task)
  const demo = demoEnv()
  const plan = buildPlan(['grants', 'audit', '--image', image, '--env-file', demo, '--network', 'campus-net'])
  assert.match(plan.summary, /mode=demo .*confirm=demo-not-required/)
  assert.throws(() => buildPlan(['grants', 'audit', '--image', image, '--env-file', demo, '--network', 'campus-net', '--confirm', 'wrong']), /demo 环境若提供 --confirm/)
  const missingMode = writeEnv('missing-mode', 'CAMPUS_SCHOOL_CODE=demo_school\n')
  assert.throws(() => buildPlan(['grants', 'audit', '--image', image, '--env-file', missingMode, '--network', 'campus-net']), /必须设置 CAMPUS_ENV/)
})

test('镜像必须固定 tag 或 digest，不接受 latest、空 tag 或非法名称', () => {
  const env = schoolEnv()
  const base = ['migrate', 'plan', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']
  for (const bad of ['campus-api', 'campus-api:latest', 'registry.example:5000/campus-api', 'campus-api:@bad', '-bad:1.0', 'bad image:1.0']) {
    const args = [...base]
    args[args.indexOf('--image') + 1] = bad
    assert.throws(() => buildPlan(args), /--image/)
  }
  const digest = `ghcr.io/school/campus-api@sha256:${'b'.repeat(64)}`
  const args = [...base]
  args[args.indexOf('--image') + 1] = digest
  assert.equal(buildPlan(args).dockerArgs.at(-2), digest)
  assert.throws(() => buildPlan(['migrate', 'plan', '--image', `ghcr.io/school/campus-api@sha256:${'g'.repeat(64)}`, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']), /--image/)
})

test('CA 挂载与参数边界：缺 CA 文件、缺失 env、未知参数和危险网络都明确拒绝', () => {
  const env = schoolEnv()
  const base = ['migrate', 'check', '--image', image, '--env-file', env, '--network', 'campus-net', '--confirm', 'demo_school']
  assert.throws(() => buildPlan(base), /请使用 --ca-file/)
  assert.throws(() => buildPlan([...base, '--ca-file', join(dir, 'missing.pem')]), /--ca-file 不存在或不可读/)
  const noCa = writeEnv('no-ca', 'CAMPUS_ENV=school\nCAMPUS_SCHOOL_CODE=demo_school\n')
  assert.throws(() => buildPlan(['migrate', 'check', '--image', image, '--env-file', noCa, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']), /只有在环境文件设置 CAMPUS_SCHOOL_DB_CA/)
  assert.throws(() => buildPlan(['migrate', 'check', '--image', image, '--env-file', join(dir, 'no-such.env'), '--network', 'campus-net', '--confirm', 'demo_school']), /--env-file 不存在或不可读/)
  assert.throws(() => buildPlan(['grants', 'audit', '--image', image, '--env-file', env, '--network', 'host', '--ca-file', ca, '--confirm', 'demo_school']), /--network 必须是专用/)
  assert.throws(() => buildPlan(['grants', 'audit', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school', '--unknown=x']), /不支持参数/)
  assert.throws(() => buildPlan(['grants', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']), /需要一个动作/)
  assert.throws(() => buildPlan(['migrate', 'plan', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school', 'extra']), /需要一个动作/)
  assert.throws(() => buildPlan(['backup', '--image', image, '--env-file', env, '--network', 'campus-net', '--ca-file', ca, '--confirm', 'demo_school']), /--backup-volume/)
  assert.equal(buildPlan(['--help']).help, true)
  assert.ok(OpsRefusal.prototype instanceof Error)
})

test('环境文件解析支持注释、export 和引号，但不会把值写入摘要', () => {
  const env = writeEnv('quoted', [
    '# comment',
    'export CAMPUS_ENV="school"',
    "CAMPUS_SCHOOL_CODE='demo_school'",
    'CAMPUS_SCHOOL_DB_HOST=mysql # trailing comment',
    'CAMPUS_SCHOOL_DB_PASSWORD="value with # hash"',
  ].join('\r\n'))
  const plan = buildPlan(['migrate', 'check', '--image', image, '--env-file', env, '--network', 'campus-net', '--confirm', 'demo_school'])
  assert.equal(plan.task, 'migrate/check')
  assert.match(plan.summary, /env_file=.*quoted\.env/)
  assert.ok(!plan.summary.includes('hash'))
})

test('init 只接受 school 环境，避免把 demo 环境文件交给只支持学校建校的入口', () => {
  const env = demoEnv()
  assert.throws(
    () => buildPlan(['init', '--image', image, '--env-file', env, '--network', 'campus-net']),
    /init 只能用于 school 环境/,
  )
})
