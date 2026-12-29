// Canonical nine QA domains, aligned with the project's standard QA scope.
// Keep this order in the runner, CI matrix, README and QA meta-tests.
export const DOMAINS = Object.freeze([
  {
    id: 'functional',
    title: '功能测试',
    files: ['qa/tests/functional.test.mjs', 'qa/tests/boundary.test.mjs'],
    coverage: '核心业务功能、冒烟、边界与回归',
  },
  {
    id: 'api',
    title: 'API接口测试',
    files: ['qa/tests/api.test.mjs'],
    coverage: 'OpenAPI 3.1 契约、服务白名单、OCR → 风控跨服务接口交互',
  },
  {
    id: 'performance',
    title: '性能测试',
    files: ['qa/tests/performance.test.mjs'],
    coverage: '金额解析、预算计算、通知筛选、扫描计划吞吐基准与时间预算',
  },
  {
    id: 'reliability',
    title: '可靠性测试',
    files: ['qa/tests/reliability.test.mjs'],
    coverage: '降级与失败关闭、输入只读、幂等、防重入、网络异常恢复、状态映射',
  },
  {
    id: 'security',
    title: '安全测试',
    files: ['qa/tests/security.test.mjs'],
    coverage: '本机监听、默认拒绝、最小权限、凭据扫描、数据库 TLS',
  },
  {
    id: 'test-automation',
    title: '测试自动化',
    files: ['qa/tests/test-automation.test.mjs', 'qa/tests/ci-automation.test.mjs'],
    coverage: '统一测试编排器、九域映射自检、持续集成矩阵、质量门禁与测试左移',
  },
  {
    id: 'compatibility',
    title: '兼容性测试',
    files: ['qa/tests/compatibility.test.mjs'],
    coverage: 'Node/Java/Python 版本兼容、锁文件、移动端入口、UTF-8 编码',
  },
  {
    id: 'specialized',
    title: '专项测试',
    files: ['qa/tests/specialized.test.mjs', 'qa/tests/ai-specialized.test.mjs'],
    coverage: '无障碍静态专项、OCR 与本地合同规则 Agent 黄金集、AI 边界声明',
  },
  {
    id: 'data',
    title: '数据测试',
    files: ['qa/tests/data.test.mjs'],
    coverage: '迁移连续性、表结构完整性、主键/外键/引擎约束、数据规则',
  },
]);

export function domainById(id) {
  return DOMAINS.find(domain => domain.id === id);
}
