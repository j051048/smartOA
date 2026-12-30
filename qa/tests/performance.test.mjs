import test from 'node:test';
import assert from 'node:assert/strict';
import { importApp, seeded } from './helpers.mjs';

const { parseYuan } = await importApp('apps/web/src/reimbursement.ts');
const { usageRate, trial, ledgerPath } = await importApp('apps/web/src/budgets.ts');
const { targets } = await importApp('apps/web/src/announcements.ts');
const { scanPlan } = await importApp('apps/shared/scan-fill.ts');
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
    voucher: { kind: 'invoice', number:String(12345678 + index), totalCents: 1250 + index }, contract: null,
    scan: [
      { field: 'amountCents', value: String(1250 + index), page: 1, text: '金额' },
      { field: 'title', value: '项目' + index, page: 1, text: '标题' },
      { field: 'description', value: '事由' + index, page: 2, text: '事由' },
    ],
  }));
  const report = { ruleVersion: 1, riskVersion: 1, items, invoiceTotalCents:129950 };
  const form = { title: '', description: '', amount: '' };
  measure('scanPlan', 30, () => {
    const plan = scanPlan(report, form);
    assert.equal(plan.batch.tickets.length, 100);
    assert.equal(plan.batch.patch.amount, '1299.50');
  }, 4000);
});
