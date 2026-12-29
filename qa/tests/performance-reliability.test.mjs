import test from 'node:test';
import assert from 'node:assert/strict';
import { importApp, seeded } from './helpers.mjs';

const { parseYuan, toCents } = await importApp('apps/web/src/reimbursement.ts');
const { usageRate, trial, ledgerPath } = await importApp('apps/web/src/budgets.ts');
const { targets } = await importApp('apps/web/src/announcements.ts');
const { scanPlan, scanConflict, scanPatch } = await importApp('apps/shared/scan-fill.ts');
const repair = await importApp('apps/shared/repair-service.ts');
const random = seeded(42);
const measure = (label, count, fn, budgetMs) => {
  for (let i = 0; i < Math.min(count, 500); i++) fn(i);
  const start = performance.now();
  for (let i = 0; i < count; i++) fn(i);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < budgetMs, `${label}: ${elapsed.toFixed(1)}ms exceeded generous budget ${budgetMs}ms for ${count} iterations`);
  console.log(`# performance ${label}: ${count} ops in ${elapsed.toFixed(1)}ms`);
};

test('金额解析吞吐：20 万次合法金额解析保持在宽松预算内', () => {
  const amounts = Array.from({ length: 1000 }, (_, i) => (1 + (i * 7919) % 99_999_999) + '.' + String((i * 37) % 100).padStart(2, '0'));
  let total = 0;
  measure('parseYuan', 200_000, i => { total += parseYuan(amounts[i % amounts.length]) ?? 0; }, 3000);
  assert.ok(total > 0);
});

test('预算计算吞吐：大额 BigInt 百分比与预警试算', () => {
  const balances = Array.from({ length: 200 }, (_, i) => {
    const limitCents = 999_000_000_000 + i * 12345;
    const spentCents = Math.floor(random() * limitCents);
    const heldCents = Math.floor(random() * (limitCents - spentCents));
    return { limitCents, spentCents, heldCents, availableCents: limitCents - spentCents - heldCents, status: 'normal' };
  });
  let output = 0;
  measure('usageRate', 50_000, i => { output += usageRate(balances[i % balances.length]).length; }, 3000);
  measure('trial', 100_000, i => { output += trial(balances[i % balances.length], 12345, 80).after; }, 3000);
  measure('ledgerPath', 20_000, i => { output += ledgerPath(2026, { unitId: i % 30, projectCode: 'OA-' + (i % 100), kind: 'hold', q: '办公' }, i % 500).length; }, 3000);
  assert.ok(output > 0);
});

test('通知收件人筛选：5000 人 × 100 轮部门/人员合并', () => {
  const users = Array.from({ length: 5000 }, (_, i) => ({ id: i + 1, username: 'u' + i, name: '用户' + i, unitId: i % 60, unitName: '单位', roles: [], enabled: true }));
  let count = 0;
  measure('targets', 100, i => {
    count += targets(users, { unitIds: [i % 60, (i + 7) % 60], userIds: [i * 13 + 1, i * 17 + 2] }).length;
  }, 3000);
  assert.ok(count > 1000);
});

test('扫描计划生成：100 张票据 × 3 条候选 × 30 轮', () => {
  const items = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1, name: '发票' + index, code: 'invoice', taskId: index + 1, version: 1, pages: 5, state: 'ready',
    voucher: { kind: 'invoice', totalCents: 1250 + index }, contract: null,
    scan: [
      { field: 'amountCents', value: String(1250 + index), page: 1, text: '金额' },
      { field: 'title', value: '项目' + index, page: 1, text: '标题' },
      { field: 'description', value: '事由' + index, page: 2, text: '事由' },
    ],
  }));
  const report = { ruleVersion: 1, riskVersion: 1, items };
  const form = { title: '', description: '', amount: '' };
  let rows = 0;
  measure('scanPlan', 30, () => { rows += scanPlan(report, form).rows.length; }, 4000);
  assert.ok(rows >= 30 * 250);
});

// ---- Stability / resilience cases merged into the canonical domain ----
const emptyForm = () => ({ title: '', description: '', amount: '' });
const ready = () => ({ enabled: true, eligible: true, bound: false, boundAt: null });
const future = () => new Date(Date.now() + 3_600_000).toISOString();
const futureLink = () => ({ url: 'https://open.weixin.qq.com/connect/oauth2/authorize?appid=wx-test', expiresAt: future() });
const item = (overrides = {}) => ({
  id: 1, name: '发票', code: 'invoice', taskId: 11, version: 1, pages: 2, state: 'ready',
  voucher: { kind: 'invoice', totalCents: 1250 }, contract: null,
  scan: [{ field: 'amountCents', value: '1250', page: 1, text: '金额' }, { field: 'title', value: '办公费', page: 1, text: '标题' }],
  ...overrides,
});

test('扫描回填面对空报告、运行中材料、异常候选与畸形条目时安全降级', () => {
  for (const empty of [undefined, null]) {
    assert.deepEqual(scanPlan(empty, emptyForm()), { key: '', rows: [], notices: [] });
  }
  const running = scanPlan({ ruleVersion: 1, riskVersion: 1, items: [item(), item({ id: 2, state: 'running' })] }, emptyForm());
  assert.deepEqual(running, { key: '', rows: [], notices: [] });

  const malformed = scanPlan({ ruleVersion: 1, riskVersion: 1, items: [
    { id: 2, name: '空', code: 'invoice', taskId: 0, version: 1, pages: 2, state: 'ready', voucher: { kind: 'invoice', totalCents: 1 }, contract: null, scan: [{ field: 'title', value: '甲', page: 1, text: 't' }] },
    { id: 3, name: '跑', code: 'invoice', taskId: 1, version: 1, pages: 0, state: 'ready', voucher: { kind: 'invoice', totalCents: 1 }, contract: null, scan: [] },
    { id: 4, name: '坏候选', code: 'invoice', taskId: 4, version: 1, pages: 2, state: 'ready', voucher: { kind: 'invoice', totalCents: 2500 }, contract: null, scan: [null, { field: 'amountCents', value: '2500', page: 2, text: '金额' }, { field: 'unknown', value: 'x', page: 1, text: 'x' }, { field: 'title', value: 42, page: 1, text: '标题' }] },
    { id: 5, state: 'ready' },
  ] }, emptyForm());
  assert.deepEqual(malformed.rows.map(row => row.id), ['4-amountCents']);
  assert.equal(malformed.rows[0].value, '25.00');
  assert.deepEqual(scanPatch(malformed, ['4-amountCents'], true), { amount: '25.00' });

  const empty = scanPlan({ ruleVersion: 1, riskVersion: 1, items: [] }, emptyForm());
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.notices, []);
  assert.equal(typeof empty.key, 'string');
  assert.equal(empty.key, scanPlan({ ruleVersion: 1, riskVersion: 1, items: [] }, emptyForm()).key);
  assert.notEqual(empty.key, scanPlan({ ruleVersion: 2, riskVersion: 1, items: [] }, emptyForm()).key);
});

test('扫描计划只读输入、结果稳定，冲突选择不会抛出异常', () => {
  const report = { ruleVersion: 1, riskVersion: 1, items: [item()] };
  const form = emptyForm();
  const snapshot = JSON.stringify(report);
  const first = scanPlan(report, form);
  const second = scanPlan(report, form);
  assert.equal(JSON.stringify(report), snapshot);
  assert.deepEqual(first, second);
  assert.equal(scanConflict(first, []), '');
  assert.equal(scanConflict(first, ['不存在']), '建议已变化，请重新核对。');
  assert.deepEqual(scanPatch(first, ['不存在'], true), {});
  assert.deepEqual(scanPatch(first, ['1-amountCents'], true), { amount: '12.50' });
  assert.equal(scanPlan(report, { ...form, title: '新标题' }).key === first.key, false);
});

test('微信绑定：已过期链接、非法确认码、非法授权链接均被拒绝且不发起请求', async () => {
  let calls = 0;
  const request = async () => { calls++; throw new Error('不应调用'); };
  const expired = repair.newBinding();
  Object.assign(expired, { status: ready(), link: { url: futureLink().url, expiresAt: new Date(Date.now() - 1000).toISOString() }, code: '12345678', password: 'pw' });
  await repair.bindingRequest(expired, 'confirm', request);
  assert.equal(calls, 0);
  assert.equal(expired.link, undefined);
  assert.equal(expired.code, '');
  assert.equal(expired.error, '授权链接已过期，请重新发起。');

  const wrongCode = repair.newBinding();
  Object.assign(wrongCode, { status: ready(), link: futureLink(), code: '1234', password: 'pw' });
  await repair.bindingRequest(wrongCode, 'confirm', request);
  assert.equal(calls, 0);
  assert.match(wrongCode.error, /8 位确认码/);

  const noPassword = repair.newBinding();
  Object.assign(noPassword, { status: ready(), link: futureLink(), code: '12345678' });
  await repair.bindingRequest(noPassword, 'confirm', request);
  assert.equal(calls, 0);
  assert.match(noPassword.error, /密码/);

  const notEligible = repair.newBinding();
  notEligible.status = { enabled: true, eligible: false, bound: false, boundAt: null };
  await repair.bindingRequest(notEligible, 'start', request);
  assert.equal(calls, 0);
  assert.match(notEligible.error, /刷新绑定状态/);

  for (const candidate of [
    { url: 'http://open.weixin.qq.com/connect/oauth2/authorize?appid=x', expiresAt: future() },
    { url: 'https://open.weixin.qq.com/connect/oauth2/authorize?' + 'a'.repeat(1800), expiresAt: future() },
    { url: futureLink().url, expiresAt: new Date(Date.now() - 1000).toISOString() },
    { url: 'https://open.weixin.qq.com/connect/oauth2/authorize?x=1 y', expiresAt: future() },
  ]) {
    const model = repair.newBinding();
    model.status = ready();
    await repair.bindingRequest(model, 'start', async () => candidate);
    assert.equal(model.busy, false);
    assert.equal(model.link, undefined);
    assert.match(model.error, /授权链接无效/);
  }
});

test('微信绑定：请求进行中阻止重入，成功后清理密码/确认码并按状态释放链接', async () => {
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const model = repair.newBinding();
  model.status = ready();
  const first = repair.bindingRequest(model, 'start', async () => {
    calls++;
    await gate;
    return { url: futureLink().url, expiresAt: future() };
  });
  assert.equal(model.busy, true);
  await repair.bindingRequest(model, 'refresh', async () => { calls++; return ready(); });
  assert.equal(calls, 1);
  assert.equal(model.busy, true);
  release();
  await first;
  assert.equal(model.busy, false);
  assert.equal(model.error, '');
  assert.equal(model.link.url, futureLink().url);

  const confirmModel = repair.newBinding();
  Object.assign(confirmModel, { status: ready(), link: futureLink(), code: '12345678', password: 'pw' });
  const seen = [];
  await repair.bindingRequest(confirmModel, 'confirm', async (path, body) => {
    seen.push([path, body]);
    return { enabled: true, eligible: true, bound: true, boundAt: future() };
  });
  assert.deepEqual(seen, [['repairs/official/confirm', { password: 'pw', verifyCode: '12345678' }]]);
  assert.equal(confirmModel.password, '');
  assert.equal(confirmModel.code, '');
  assert.equal(confirmModel.link, undefined);
  assert.equal(confirmModel.busy, false);
  assert.equal(confirmModel.status.bound, true);
  assert.match(confirmModel.notice, /已绑定/);
  assert.equal(confirmModel.error, '');
});

test('微信绑定：网络异常或非 Error 拒绝后恢复可操作状态，保留可重试上下文', async () => {
  const model = repair.newBinding();
  Object.assign(model, { status: ready(), link: futureLink(), code: '12345678', password: 'pw' });
  await repair.bindingRequest(model, 'confirm', async () => { throw new Error('网络中断'); });
  assert.equal(model.error, '网络中断');
  assert.equal(model.password, '');
  assert.equal(model.busy, false);
  assert.equal(model.code, '12345678');
  assert.ok(model.link);

  // 失败后密码已清空；用户需重新输入密码才能再次提交。恢复可操作状态后重试成功。
  model.password = 'pw';
  await repair.bindingRequest(model, 'confirm', async () => Promise.reject('raw failure'));
  assert.equal(model.error, '操作失败，请稍后重试。');
  assert.equal(model.busy, false);

  const refreshModel = repair.newBinding();
  refreshModel.status = ready();
  refreshModel.link = futureLink();
  await repair.bindingRequest(refreshModel, 'refresh', async () => { throw new Error('服务不可用'); });
  assert.equal(refreshModel.status, undefined);
  assert.equal(refreshModel.link, undefined);
  assert.equal(refreshModel.busy, false);
  assert.equal(refreshModel.error, '服务不可用');

  const busy = repair.newBinding();
  busy.busy = true;
  let invoked = 0;
  await repair.bindingRequest(busy, 'refresh', async () => { invoked++; return ready(); });
  assert.equal(invoked, 0);
  assert.equal(busy.busy, true);
});

test('提醒与投递状态映射覆盖未知/缺失数据时不产生误报', () => {
  assert.equal(repair.deliveryIssue(undefined), false);
  assert.equal(repair.deliveryIssue({}), false);
  for (const status of ['none', 'inbox', 'queued', 'sending', 'retry', 'sent']) assert.equal(repair.deliveryIssue({ delivery: status }), false, status);
  for (const status of ['failed', 'denied', 'skipped', 'unknown']) assert.equal(repair.deliveryIssue({ delivery: status }), true, status);
  assert.equal(repair.inAlert({ state: 'assigned', overdue: true }, 'waiting'), true);
  assert.equal(repair.inAlert({ state: 'completed', overdue: true }, 'waiting'), false);
  assert.equal(repair.inAlert({ followup: { declined: true } }, 'declined'), true);
  assert.equal(repair.inAlert({ followup: { declined: false } }, 'declined'), false);
  assert.equal(repair.inAlert({ followup: { delivery: 'failed' } }, 'delivery'), true);
  assert.equal(repair.inAlert({}, ''), true);
  assert.deepEqual(repair.alertCounts([]), [
    { key: 'waiting', name: repair.alerts.waiting, count: 0 },
    { key: 'declined', name: repair.alerts.declined, count: 0 },
    { key: 'delivery', name: repair.alerts.delivery, count: 0 },
  ]);
});

