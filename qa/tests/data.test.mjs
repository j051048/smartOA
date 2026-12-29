import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { ROOT, join, read } from './helpers.mjs';

const sqlDir = join(ROOT, 'infra/mysql/init');
const files = readdirSync(sqlDir).filter(name => name.endsWith('.sql')).sort();
const migrations = files.map(name => ({
  name,
  text: readFileSync(join(sqlDir, name), 'utf8'),
}));
const allSql = migrations.map(item => item.text).join('\n');
const tablePattern = /CREATE TABLE(?: IF NOT EXISTS)?\s+`?([A-Za-z0-9_]+)`?\s*\(([\s\S]*?)\)\s*ENGINE=InnoDB([^;]*);/g;
const tables = [...allSql.matchAll(tablePattern)].map(match => ({
  name: match[1],
  body: match[2],
  options: match[3],
}));
const tableNames = new Set(tables.map(table => table.name));

test('数据迁移 001..N 命名连续、严格 UTF-8，并与 schema-locations 逐项一致', () => {
  assert.ok(files.length >= 28, `migration baseline too small: ${files.length}`);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  files.forEach((name, index) => {
    assert.match(name, /^\d{3}_[a-z0-9_]+\.sql$/, `bad migration filename ${name}`);
    assert.equal(Number(name.slice(0, 3)), index + 1, `migration numbering gap at ${name}`);
    const bytes = readFileSync(join(sqlDir, name));
    const text = decoder.decode(bytes);
    assert.ok(text.trim().length > 0, `${name} is empty`);
    assert.ok(!text.includes('\u0000'), `${name} contains NUL bytes`);
  });
  const yml = read('apps/api/src/main/resources/application-local.yml');
  const configured = [...yml.matchAll(/classpath:db\/([^,\s"']+\.sql)/g)].map(match => match[1]).sort();
  assert.ok(configured.length >= 28, 'schema-locations must configure every migration');
  assert.deepEqual(configured, files, 'schema-locations drifted from migration files');
  assert.equal(new Set(configured).size, configured.length, 'schema-locations contains duplicates');
});

test('数据表结构完整：表名唯一、全部使用 InnoDB，且每张表显式定义主键', () => {
  assert.ok(tables.length >= 70, `table baseline too small: ${tables.length}`);
  assert.equal(tableNames.size, tables.length, 'duplicate table definitions across migrations');
  const createCount = [...allSql.matchAll(/^\s*CREATE TABLE(?: IF NOT EXISTS)?\s+/gim)].length;
  assert.equal(tables.length, createCount, 'some CREATE TABLE statements could not be audited');
  for (const table of tables) {
    assert.match(table.name, /^[a-z][a-z0-9_]*$/, `unexpected table name ${table.name}`);
    assert.match(table.body, /\bPRIMARY KEY\b/i, `${table.name} has no primary key`);
    assert.ok(!/\bPRIMARY KEY\b/i.test(table.options), `${table.name} mixes DDL options into table body`);
    assert.ok(!/ENGINE\s*=\s*(?!InnoDB)/i.test(allSql), `${table.name} relies on a non-InnoDB engine`);
  }
});

test('数据引用完整性：全部 FOREIGN KEY 指向已定义数据表，无跨库悬空引用', () => {
  // A full-line migration comment may discuss references without declaring any.
  const ddl = allSql.replace(/^[ \t]*--[^\r\n]*/gm, '');
  const references = [...ddl.matchAll(/\bREFERENCES\s+`?([A-Za-z0-9_]+)`?/gi)].map(match => match[1]);
  assert.ok(references.length >= 100, `foreign key baseline too small: ${references.length}`);
  const unresolved = [...new Set(references)].filter(name => !tableNames.has(name));
  assert.deepEqual(unresolved, [], `foreign keys reference unknown tables: ${unresolved.join(', ')}`);
  const declaredForeignKeys = [...ddl.matchAll(/\bFOREIGN KEY\b/gi)].length;
  assert.equal(declaredForeignKeys, references.length, 'each foreign key must declare one reference target');
});

test('数据迁移安全：无破坏性 DDL/外部文件导入，回填语句必须带查询与条件', () => {
  const forbidden = [
    ['DROP DATABASE', /\bDROP\s+DATABASE\b/i],
    ['DROP TABLE', /\bDROP\s+TABLE\b/i],
    ['TRUNCATE TABLE', /\bTRUNCATE\s+TABLE\b/i],
    ['LOAD DATA', /\bLOAD\s+DATA\b/i],
    ['LOAD_FILE', /\bLOAD_FILE\s*\(/i],
    ['INTO OUTFILE', /\bINTO\s+OUTFILE\b/i],
    ['INTO DUMPFILE', /\bINTO\s+DUMPFILE\b/i],
  ];
  for (const [label, pattern] of forbidden) {
    assert.ok(!pattern.test(allSql), `migration contains forbidden statement: ${label}`);
  }
  const inserts = [...allSql.matchAll(/\bINSERT\s+INTO\b([^;]*);/gi)];
  for (const insert of inserts) {
    const body = insert[1];
    assert.match(body, /\bSELECT\b/i, 'migration INSERT must backfill from existing data, not literal seed rows');
    assert.match(body, /\bWHERE\b/i, 'migration INSERT must be conditional and idempotent');
    assert.ok(!/\bVALUES\b/i.test(body), 'literal seed rows are not allowed in schema migrations');
  }
});
