import test from 'node:test';
import assert from 'node:assert/strict';
import { read, json } from './helpers.mjs';

const spec = json('contracts/campus-api.openapi.json');
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

function operations() {
  const output = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of methods) {
      if (item[method]) output.push({ path, method, operation: item[method], pathItem: item });
    }
  }
  return output;
}

test('OpenAPI 3.1：结构与版本信息完整，路径与操作数量达到覆盖基线', () => {
  assert.match(spec.openapi, /^3\.1\./);
  assert.match(spec.info.version, /^\d+\.\d+\.\d+$/);
  assert.ok(spec.info.title && spec.info.description);
  assert.equal(spec.servers[0].url, 'http://127.0.0.1:8080');
  const all = operations();
  assert.ok(Object.keys(spec.paths).length >= 115, 'path baseline');
  assert.ok(all.length >= 130, 'operation baseline');
  assert.ok(Object.keys(spec.components.schemas).length >= 250, 'schema baseline');
  assert.equal(spec.components.securitySchemes.bearerAuth.type, 'http');
  assert.equal(spec.components.securitySchemes.bearerAuth.scheme, 'bearer');
  assert.deepEqual(spec.security, [{ bearerAuth: [] }]);
});

test('OpenAPI：operationId 全局唯一，所有操作均声明 2xx 响应与标签', () => {
  const ids = new Map();
  for (const { path, method, operation } of operations()) {
    assert.ok(operation.operationId && operation.operationId.trim(), `${method.toUpperCase()} ${path} missing operationId`);
    assert.ok(!ids.has(operation.operationId), `duplicate operationId ${operation.operationId}: ${ids.get(operation.operationId)} and ${method.toUpperCase()} ${path}`);
    ids.set(operation.operationId, `${method.toUpperCase()} ${path}`);
    const codes = Object.keys(operation.responses || {});
    assert.ok(codes.some(code => /^2(\d\d|XX)$/.test(code)), `${method.toUpperCase()} ${path} missing 2xx response`);
    assert.ok(Array.isArray(operation.tags) && operation.tags.length > 0, `${method.toUpperCase()} ${path} missing tags`);
  }
});

test('OpenAPI：路径参数均有同名定义，路径层与操作层参数合并检查', () => {
  for (const { path, method, operation, pathItem } of operations()) {
    const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map(match => match[1]);
    const params = [...(pathItem.parameters || []), ...(operation.parameters || [])]
      .map(parameter => parameter.$ref ? parameter.$ref.split('/').at(-1) : parameter.name)
      .map(name => spec.components.parameters?.[name]?.name || name);
    for (const placeholder of placeholders) {
      assert.ok(params.includes(placeholder), `${method.toUpperCase()} ${path} missing parameter ${placeholder}`);
    }
  }
});

test('OpenAPI：所有本地 $ref 均可解析，没有悬空引用', () => {
  const refs = new Set();
  const visit = value => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (key === '$ref' && typeof child === 'string') refs.add(child);
        else visit(child);
      }
    }
  };
  visit(spec);
  assert.ok(refs.size > 250, `schema reference coverage too small: ${refs.size}`);
  const resolve = ref => {
    assert.ok(ref.startsWith('#/'), `external ref not allowed: ${ref}`);
    let node = spec;
    for (const token of ref.slice(2).split('/')) {
      node = node[token.replaceAll('~1', '/').replaceAll('~0', '~')];
      assert.ok(node !== undefined, `dangling ref ${ref}`);
    }
    return node;
  };
  for (const ref of refs) resolve(ref);
});

test('契约与服务端白名单：security:[] 恰好对应 OfficeSecurity permitAll 的五个端点', () => {
  const source = read('apps/api/src/main/java/cn/campus/office/platform/OfficeSecurity.java');
  const allowed = new Set();
  for (const match of source.matchAll(/requestMatchers\(\s*HttpMethod\.(GET|POST|PUT|DELETE)\s*,([\s\S]*?)\)\s*\.permitAll\(\)/g)) {
    for (const path of match[2].matchAll(/"([^"]+)"/g)) allowed.add(`${match[1]} ${path[1]}`);
  }
  const declared = new Set();
  for (const { path, method, operation } of operations()) {
    if (Array.isArray(operation.security) && operation.security.length === 0) declared.add(`${method.toUpperCase()} ${path}`);
    else if (operation.security !== undefined) {
      assert.deepEqual(operation.security, [{ bearerAuth: [] }], `${method.toUpperCase()} ${path} has unexpected security requirement`);
    }
  }
  assert.equal(allowed.size, 5, 'public endpoint whitelist should stay explicit');
  assert.deepEqual([...declared].sort(), [...allowed].sort());
  for (const expected of ['GET /api/v1/status', 'POST /api/v1/auth/login', 'POST /api/v1/auth/wechat/login']) {
    assert.ok(declared.has(expected), `public contract missing ${expected}`);
  }
  assert.ok(![...declared].some(entry => entry.includes('/admin/')), 'admin endpoints must not be public');
});
