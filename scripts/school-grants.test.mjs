import test from 'node:test'
import assert from 'node:assert/strict'
import { accountHost } from './school-grants.mjs'
import { Refusal } from './school-migrate.mjs'

test('账号来源接受显式通配、主机名、IPv4、IPv6 与网络地址并规范化', () => {
  assert.equal(accountHost('%'), '%')
  assert.equal(accountHost('db.internal.example'), 'db.internal.example')
  assert.equal(accountHost('db'), 'db')
  assert.equal(accountHost('10.0.1.5'), '10.0.1.5')
  assert.equal(accountHost('::1'), '::1')
  assert.equal(accountHost('10.0.1.0/24'), '10.0.1.0/255.255.255.0')
  assert.equal(accountHost('10.0.1.0/255.255.255.0'), '10.0.1.0/255.255.255.0')
  assert.equal(accountHost('172.16.0.0/16'), '172.16.0.0/255.255.0.0')
  assert.equal(accountHost('10.0.1.128/25'), '10.0.1.128/255.255.255.128')
  assert.equal(accountHost('10.0.1.5/32'), '10.0.1.5')
  assert.equal(accountHost('10.0.1.5/255.255.255.255'), '10.0.1.5')
  assert.equal(accountHost('192.168.1.16/28'), '192.168.1.16/255.255.255.240')
})

test('账号来源拒绝非法网络、主机位非零、通配片段和危险字符', () => {
  const invalid = [
    '', ' ', ' 10.0.1.5', '10.0.1.5 ',
    "' OR 1=1", '%x', 'x%', '10.0.1.%', '%.example.com',
    '-bad.example', 'bad-.example', 'bad_name.example', 'a..b',
    '999.1.1.1', '010.0.0.1', '10.0.1', '10.0.1.5.', '1.2.3.4.5',
    '10.0.1.5/24', '10.0.1.0/33', '10.0.1.0/0', '10.0.1.0/00', '10.0.1.0/024',
    '10.0.1.0/255.0.255.0', '10.0.1.0/255.255.255.1', '10.0.1.0/255.255.255.256',
    '10.0.1.0/255.255.255', '10.0.1.0/255.255.255.0/24', '10.0.1.0/abc', '10.0.1.0/',
    '/24', 'host/path', 'host:3306', '[::1]', 'fe80::1/64',
  ]
  for (const value of invalid) {
    assert.throws(() => accountHost(value), (error) => {
      assert.ok(error instanceof Refusal, `${JSON.stringify(value)} 应抛出 Refusal`)
      assert.match(error.message, /^CAMPUS_SCHOOL_DB_ACCOUNT_HOST: /)
      return true
    }, `应拒绝 ${JSON.stringify(value)}`)
  }
})

test('默认来源保持 127.0.0.1，非法值不被静默改写', () => {
  const previous = process.env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST
  process.env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST = '127.0.0.1'
  try {
    assert.equal(accountHost(undefined), '127.0.0.1')
  } finally {
    if (previous === undefined) delete process.env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST
    else process.env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST = previous
  }
  assert.equal(accountHost('0.0.0.0'), '0.0.0.0')
  assert.equal(accountHost('255.255.255.255'), '255.255.255.255')
  assert.throws(() => accountHost(null), Refusal)
})
