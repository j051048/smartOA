import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, read, walk } from './helpers.mjs';
import { DOMAINS } from '../domains.mjs';

const runner = join(ROOT, 'qa/run-all.mjs');
const run = args => spawnSync(
  process.execPath,
  ['--experimental-strip-types', runner, ...args],
  { cwd: ROOT, encoding: 'utf8', timeout: 60_000 },
);

test('测试自动化编排器：标准九域映射唯一、文件齐备、无遗留测试域', () => {
  assert.equal(DOMAINS.length, 9);
  assert.deepEqual(DOMAINS.map(domain => domain.title), [
    '功能测试',
    '接口与集成测试',
    '性能与稳定性测试',
    '安全测试',
    '自动化测试',
    '兼容性与专项测试',
    '数据与数据库测试',
    'DevOps 与持续测试',
    'AI 与智能化测试',
  ]);
  assert.equal(new Set(DOMAINS.map(domain => domain.id)).size, 9);
  const mappedFiles = [];
  for (const domain of DOMAINS) {
    assert.match(domain.id, /^[a-z][a-z-]*$/);
    assert.ok(domain.coverage.length > 0);
    assert.ok(domain.files.length > 0);
    for (const file of domain.files) {
      assert.ok(existsSync(join(ROOT, file)), `${domain.id} missing ${file}`);
      assert.ok(file.endsWith('.test.mjs'));
    }
    mappedFiles.push(...domain.files);
  }
  assert.equal(new Set(mappedFiles).size, mappedFiles.length, 'a test file is mapped to more than one domain');
  const discovered = walk('qa/tests', { extensions: ['.mjs'] })
    .map(file => file.replaceAll('\\', '/').split('/qa/tests/')[1])
    .filter(file => file.endsWith('.test.mjs'))
    .map(file => `qa/tests/${file}`)
    .sort();
  assert.deepEqual([...mappedFiles].sort(), discovered, 'untracked or unmapped QA test file');
  assert.ok(read('qa/run-all.mjs').includes('spawnSync'));
  assert.ok(read('qa/run-all.mjs').includes('--experimental-strip-types'));
});

test('测试自动化命令行：--list 输出九个领域且与矩阵映射完全一致', () => {
  const result = run(['--list']);
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.trim().split(/\r?\n/).map(line => line.split('\t'));
  assert.equal(rows.length, 9);
  assert.deepEqual(rows.map(row => row[0]), DOMAINS.map(domain => domain.id));
  assert.deepEqual(rows.map(row => row[1]), DOMAINS.map(domain => domain.title));
  rows.forEach((row, index) => assert.equal(row[2], DOMAINS[index].files.join(',')));
  assert.ok(result.stdout.includes('ai-testing\tAI 与智能化测试'));
});

test('测试自动化命令行：--domain 真实执行测试、错误域拒绝并传播非零退出码', () => {
  const ok = run(['--domain', 'data-database']);
  assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`);
  assert.match(`${ok.stdout}\n${ok.stderr}`, /tests\s+\d+/);

  const unknown = run(['--domain', 'not-a-domain']);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown QA domain/);
  assert.match(unknown.stderr, /functional/);

  const missing = run([]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing --domain/);
});

test('自动化测试资产自检：Node 测试均使用 node:test/node:assert，无 only/skip 残留', () => {
  const testFiles = walk('qa/tests', { extensions: ['.mjs'] })
    .filter(file => file.endsWith('.test.mjs'));
  assert.ok(testFiles.length >= 10);
  for (const file of testFiles) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /from 'node:test'/, `${file} missing node:test import`);
    assert.match(source, /from 'node:assert\/strict'/, `${file} missing strict assert import`);
    assert.ok(!/\b(?:test|describe)\.(?:only|skip|todo)\s*\(/.test(source), `${file} contains focused/skipped test`);
    assert.ok(!/\b(?:it|test)\.only\s*\(/.test(source), `${file} contains focused test`);
  }
});

test('自动化测试左移：既有 JUnit / Node / Python 测试资产均被 CI 命令覆盖', () => {
  const workflow = read('.github/workflows/ci.yml');
  for (const app of ['apps/web', 'apps/miniapp']) {
    const tests = walk(`${app}/tests`, { extensions: ['.mjs'] }).filter(file => file.endsWith('.test.mjs'));
    assert.ok(tests.length >= 15, `${app} unit test baseline too small: ${tests.length}`);
  }
  assert.ok(walk('apps/api/src/test', { extensions: ['.java'] }).length >= 30, 'backend JUnit baseline');
  for (const file of ['qa/python/test_api_integration.py', 'qa/python/test_ai_evaluation.py', 'qa/python/test_risk_quality.py']) {
    const source = read(file);
    assert.match(source, /^def test_/m, `${file} has no pytest test functions`);
  }
  assert.match(workflow, /mvn -B -ntp test/);
  assert.match(workflow, /pytest -q services\/risk\/tests services\/paddle_ocr\/tests qa\/python/);
});
