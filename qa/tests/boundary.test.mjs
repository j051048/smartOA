import test from 'node:test';
import assert from 'node:assert/strict';
import { importApp, seeded } from './helpers.mjs';

const reimbursement = await importApp('apps/web/src/reimbursement.ts');
const budgets = await importApp('apps/web/src/budgets.ts');
const scan = await importApp('apps/shared/scan-fill.ts');
const random = seeded(20261229);

test('金额解析：随机分金额往返一致，非法格式一律返回 null', () => {
  for (let i = 0; i < 2000; i++) {
    const cents = 1 + Math.floor(random() * 99_999_999_999);
    const text = Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
    assert.equal(reimbursement.parseYuan(text), cents, text);
    assert.equal(reimbursement.toCents(text), cents, text);
  }
  assert.equal(reimbursement.parseYuan('0.00'), 0);
  assert.equal(reimbursement.toCents('0.00'), null);
  const tenYuan = '4294967295.99';
  assert.equal(reimbursement.parseYuan(tenYuan), 429_496_729_599);
  assert.equal(reimbursement.parseYuan(tenYuan, 9), null);
  assert.equal(reimbursement.parseYuan('9999999999.99'), 999_999_999_999);
  for (const value of ['', ' ', '-1', '+1', '1.', '.5', '1.234', '1,000', '1e3', '１２', '99999999999.99']) {
    assert.equal(reimbursement.parseYuan(value), null, value);
  }
});

test('预算预警：随机余额下占用/可用/预警线公式一致，展示百分比向下截断', () => {
  for (let i = 0; i < 1500; i++) {
    const limitCents = 1 + Math.floor(random() * 999_999_999_999);
    const spentCents = Math.floor(random() * (limitCents + 1));
    const heldCents = Math.floor(random() * (limitCents - spentCents + 1));
    const availableCents = limitCents - spentCents - heldCents;
    const balance = { limitCents, spentCents, heldCents, availableCents, status: 'normal' };
    const amount = Math.floor(random() * (availableCents + 20));
    const warningPercent = 1 + Math.floor(random() * 100);
    const outcome = budgets.trial(balance, amount, warningPercent);
    assert.equal(outcome.after, availableCents - amount);
    assert.equal(outcome.warn, outcome.after >= 0 && (spentCents + heldCents + amount) * 100 >= limitCents * warningPercent);
    if (amount > availableCents) assert.equal(outcome.warn, false);

    const used = spentCents + heldCents;
    const value = Number(BigInt(used) * 10000n / BigInt(limitCents)) / 100;
    assert.equal(budgets.usageRate(balance), used && !value ? '<0.01%' : value + '%');
  }
  assert.equal(budgets.usageRate({ limitCents: 0, spentCents: 0, heldCents: 0, availableCents: 0, status: 'normal' }), '—');
  assert.equal(budgets.usageRate({ limitCents: 1_000_000_000_000, spentCents: 0, heldCents: 1, availableCents: 999_999_999_999, status: 'normal' }), '<0.01%');
  assert.equal(budgets.usageRate({ limitCents: 100, spentCents: 100, heldCents: 0, availableCents: 0, status: 'normal' }), '100%');
  assert.equal(budgets.usageRate({ limitCents: 3, spentCents: 1, heldCents: 0, availableCents: 2, status: 'normal' }), '33.33%');
});

const invoice = (id, overrides = {}) => ({
  id, name: `发票${id}`, code: 'invoice', taskId: 10 + id, version: 1, pages: 3, state: 'ready',
  voucher: { kind: 'invoice', totalCents: 1250 }, contract: null,
  scan: [
    { field: 'amountCents', value: '1250', page: 1, text: '金额 12.50' },
    { field: 'title', value: '办公用品', page: 1, text: '项目 办公用品' },
    { field: 'description', value: '采购办公用品', page: 2, text: '事由' },
  ],
  ...overrides,
});
const contract = (id, overrides = {}) => ({
  id, name: `合同${id}`, code: 'invoice', taskId: 20 + id, version: 2, pages: 2, state: 'ready',
  voucher: { kind: 'invoice', totalCents: null }, contract: { partyA: '甲大学', partyB: '乙公司' },
  scan: [
    { field: 'project', value: '实验室建设', page: 1, text: '项目' },
    { field: 'partyA', value: '甲大学', page: 1, text: '甲方' },
    { field: 'partyB', value: '乙公司', page: 2, text: '乙方' },
  ],
  ...overrides,
});
const report = items => ({ ruleVersion: 1, riskVersion: 1, items });
const form = (overrides = {}) => ({ title: '', description: '', amount: '', ...overrides });
const rowOf = (plan, id, field) => plan.rows.find(row => row.id === `${id}-${field}`);

test('扫描回填：随机合法金额精确格式化，重复字段/非法页码/不匹配票据被过滤', () => {
  for (let i = 0; i < 500; i++) {
    const cents = 1 + Math.floor(random() * 99_999_999_999);
    const item = invoice(1, { voucher: { kind: 'invoice', totalCents: cents }, scan: [{ field: 'amountCents', value: String(cents), page: 1, text: '金额' }] });
    const plan = scan.scanPlan(report([item]), form());
    const row = rowOf(plan, 1, 'amountCents');
    assert.ok(row);
    assert.equal(row.value, (cents / 100).toFixed(2));
    assert.equal(row.disabled, '');
    assert.deepEqual(scan.scanPatch(plan, [row.id], true), { amount: (cents / 100).toFixed(2) });
  }
  for (const bad of ['0', '01250', '12.50', '1250.0', '999999999999', '1251']) {
    const item = invoice(1, { scan: [{ field: 'amountCents', value: bad, page: 1, text: '金额' }] });
    assert.equal(rowOf(scan.scanPlan(report([item]), form()), 1, 'amountCents'), undefined, bad);
  }
  assert.equal(scan.scanPlan(report([invoice(1, { state: 'running' })]), form()).rows.length, 0);
  assert.equal(scan.scanPlan(report([invoice(1, { state: 'failed' })]), form()).rows.length, 0);
  assert.equal(rowOf(scan.scanPlan(report([invoice(1, { scan: [{ field: 'amountCents', value: '1250', page: 4, text: '金额' }] })]), form()), 1, 'amountCents'), undefined);
  assert.equal(rowOf(scan.scanPlan(report([invoice(1, { scan: [{ field: 'amountCents', value: '1250', page: 0, text: '金额' }] })]), form()), 1, 'amountCents'), undefined);
  const pageLessInvoice = rowOf(scan.scanPlan(report([invoice(1, { scan: [{ field: 'amountCents', value: '1250', page: null, text: '金额' }] })]), form()), 1, 'amountCents');
  assert.ok(pageLessInvoice);
  assert.equal(pageLessInvoice.sources[0].page, null);
  assert.equal(rowOf(scan.scanPlan(report([invoice(1, { scan: [{ field: 'amountCents', value: '1250', page: 1, text: '金额' }, { field: 'amountCents', value: '1250', page: 1, text: '金额' }] })]), form()), 1, 'amountCents'), undefined);
  assert.equal(rowOf(scan.scanPlan(report([contract(2, { scan: [{ field: 'project', value: '实验室', page: null, text: '项目' }] })]), form()), 2, 'project'), undefined);
  assert.equal(rowOf(scan.scanPlan(report([contract(2, { scan: [{ field: 'partyA', value: '丙大学', page: 1, text: '甲方' }] })]), form()), 2, 'partyA'), undefined);
  assert.equal(rowOf(scan.scanPlan(report([contract(2, { scan: [{ field: 'buyer', value: '甲大学', page: 1, text: '采购方' }] })]), form()), 2, 'buyer'), undefined);
});

test('扫描回填：当前值、报修锁价、长文本与事由合并边界', () => {
  const same = scan.scanPlan(report([invoice(1)]), form({ amount: '12.5', title: '办公用品', description: '采购办公用品' }));
  assert.equal(rowOf(same, 1, 'amountCents').disabled, '与当前金额相同');
  assert.equal(rowOf(same, 1, 'title').disabled, '与当前内容相同');
  assert.equal(scan.scanConflict(same, ['1-amountCents']), '建议已变化，请重新核对。');
  assert.deepEqual(scan.scanPatch(same, ['1-amountCents'], true), {});

  const locked = scan.scanPlan(report([invoice(1)]), form({ repairId: 9 }));
  assert.equal(rowOf(locked, 1, 'amountCents').disabled, '已按报修批复锁定金额');
  assert.deepEqual(scan.scanPatch(locked, ['1-amountCents'], true), {});

  const longTitle = 'x'.repeat(101);
  const tooLong = scan.scanPlan(report([invoice(1, { scan: [{ field: 'title', value: longTitle, page: 1, text: '标题' }] })]), form());
  assert.equal(rowOf(tooLong, 1, 'title').disabled, '内容过长，请手工填写');

  const special = scan.scanPlan(report([invoice(1, { scan: [{ field: 'title', value: '=SUM(A1)+<script>', page: 1, text: '标题' }] })]), form());
  assert.deepEqual(scan.scanPatch(special, ['1-title'], true), { title: '=SUM(A1)+<script>' });
  assert.deepEqual(scan.scanPatch(special, ['1-title'], false), {});
  assert.deepEqual(scan.scanPatch(special, [], true), {});
});

test('扫描回填：多材料冲突、标题互斥、主体追加与 1000 字上限', () => {
  const twoInvoices = report([invoice(1), invoice(2)]);
  const plan = scan.scanPlan(twoInvoices, form());
  assert.equal(plan.batch.tickets.length, 2);
  assert.ok(plan.batch.warning, '无票号的多张发票不得合并');
  assert.match(scan.scanConflict(plan, ['1-amountCents', '2-amountCents']), /重新核对/);
  assert.match(scan.scanConflict(plan, ['1-title', '2-title']), /重新核对/);
  assert.deepEqual(scan.scanPatch(plan, ['1-amountCents'], true), {}, '不得用单张金额替代多票合计');

  const twoContracts = report([contract(2), contract(3, { taskId: 23 })]);
  const contractPlan = scan.scanPlan(twoContracts, form());
  assert.match(contractPlan.notices.join(' '), /多份合同/);
  assert.match(scan.scanConflict(contractPlan, ['2-partyA', '3-partyA']), /同一份合同/);
  assert.match(scan.scanConflict(contractPlan, ['2-project', '3-partyA']), /同一份合同/);

  const mixed = scan.scanPlan(report([invoice(1), contract(2)]), form());
  const both = scan.scanConflict(mixed, ['1-title', '2-project']);
  assert.match(both, /只能选一项/);

  const merged = scan.scanPlan(report([invoice(1), contract(2)]), form({ description: '原事由' }));
  assert.deepEqual(scan.scanPatch(merged, ['1-description', '2-partyA', '2-partyB'], true), {
    description: '采购办公用品\n甲方：甲大学\n乙方：乙公司',
  });
  assert.match(scan.scanConflict(merged, ['2-partyA', '2-partyA']), /重新核对/);

  const existing = scan.scanPlan(report([contract(2)]), form({ description: '原事由\n甲方：甲大学' }));
  assert.match(rowOf(existing, 2, 'partyA').disabled, /事由已包含/);

  const almost = scan.scanPlan(report([contract(2)]), form({ description: 'x'.repeat(995) }));
  assert.match(scan.scanConflict(almost, ['2-partyA']), /超过 1000 字/);
});

test('预算筛选查询串：可选值去空白、空值省略、中文正确编码', () => {
  assert.equal(budgets.ledgerPath(2026, { unitId: '', projectCode: ' OA-01 ', kind: '', q: ' 办公 ' }, 2),
    'budgets/ledger?year=2026&page=2&size=15&projectCode=OA-01&q=%E5%8A%9E%E5%85%AC');
  assert.equal(budgets.ledgerPath(2027, { unitId: 0, projectCode: '', kind: 'hold', q: '' }, 1),
    'budgets/ledger?year=2027&page=1&size=15&unitId=0&kind=hold');
});
