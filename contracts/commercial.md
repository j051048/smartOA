# 学校授权与积分充值

正式学校的模型增强另需[公司网关授权](company-ai-gateway.md)。单独在命令行签发的套餐或追加若未登记在公司运营库，网关无法确认该额度。学校可离线办理授权和月结文件交接，模型调用需要由学校 API 向公司发起 HTTPS 请求。

随安装或升级交付的当月套餐，可直接在「授权与充值 → 学校交付验收」核对、导入及下载回执。参见[商业交付与学校验收](commercial-delivery.md)。

已启用[公司运营中心](company-operations.md)的签发人员请统一通过公司台账办理。下文的命令行签发用于独立操作，结果不会自动同步至公司库。校方使用同一份受信公钥和同一套导入流程。

这份手册供公司签发人员、学校超级管理员和校领导使用。一个实例服务一所学校，授权绑定校码和北京时间的自然月，控制四类智能体与模型增强的学校积分。原有学校业务模块仍由开校配置决定。离线安装、签发及月结均无须访问公司服务器。

## 启用前

1. 先按[交付手册](school-release.md)部署，通过[数据库 048 和账号检查](schema-migrations.md)。校方在 Web 管理控制台进入「AI 用量与账单 → 授权与充值」，将系统显示的校码、合同和拟开通月份交签发方核对。
2. 尚未导入授权时，可继续[试算](admin-console.md)。试算月份不能转换成正式月份。已做本月试算的学校请选择下一个未配置的月份。导入首个套餐后，学校端停止手工调整试算额度及费率。
3. 自首个授权月起，未续期或余额不足时暂停相应智能体和模型增强的新请求，保留教师手工填单、本地规则及常规办公。教师个人额度仍单独检查。正式学校的模型增强须当月已授权，由公司统一计价。预装未来月份时请核对生效日，避免中间漏月。

**区分两组计价项目。** 四类智能体使用套餐中的单次积分价。报账智能引导、合同风险语义分析、票据异常解释和材料补正建议对应的模型增强使用输入与输出 Token 计价。可选场景由学校常驻 API 和学校管理员发布状态共同决定。核对公司网关返回的请求号和校方调用记录，同一笔模型消费只计一次。

## 公司签发月度套餐

使用 Node.js 22 或 24，在公司受控设备运行[签发工具](../scripts/school-license.mjs)。示例路径均需替换。首次生成授权密钥前，在仓库外创建独立的随机口令文件，去除末尾空白后至少 16 个字符。私钥和口令文件分开保管，禁止提交至版本库或复制到学校。Linux 设置文件权限 0600，Windows 限制目录 ACL。授权签名与[安装包签名](school-release.md)使用独立密钥。

```sh
node scripts/school-license.mjs keygen --key /vault/license.pem --public /vault/license.pub --pass-file /secure/pass
node scripts/school-license.mjs sign-plan --key /vault/license.pem --pass-file /secure/pass --input /orders/plan.json --out /orders/plan.license.json
node scripts/school-license.mjs verify --public /vault/license.pub --input /orders/plan.license.json
```

- 第二步前复制[套餐样例](../deploy/license-plan.example.json)为 `/orders/plan.json`，按合同填写校码、月份、合同号、套餐名称和计价版本。示例价格仅用于演练。基础额度 `amount` 为 1 至 1 亿整数积分。单价均为 0 至 100 万整数积分，0 表示只记用量。
- `guide`、`invoice`、`receipt`、`contractPrice` 分别是引导、发票、签收单和合同的成功单次价。`inputPrice`、`outputPrice` 分别是每百万输入、输出 Token 的积分价。调用先预留，成功按实际结果结算，失败释放。月末仍在途的调用计回首次受理月。
- 输出文件不覆盖已有文件。请留存签发原件、授权码、合同和收款记录。验签会在本机显示业务字段，请勿把内容写进公共日志。校方经独立可信渠道取得 Ed25519 公钥。交付工具使用 `runtime.env` 的 `CAMPUS_LICENSE_PUBLIC_KEY_FILE` 只读挂载公钥，直接运行 API 时填写该进程能读取的绝对路径。历史月结也需要原公钥，换钥前须另行安排历史复核。
- 校方选择签发的 JSON 文件（上限 16 KiB），预览并核对学校、账期、套餐、价目和授权码，再确认导入。可导入本月及未来十二个月，每月一份基础套餐。重复导入相同授权只返回原记录。已发放额度不能由校方手工改价、撤回或删除。

## 追加积分

1. 超级管理员在当月已授权套餐中填写追加积分、合同金额和原因。积分和金额（分）各为 1 至 1 亿整数，每月累计追加上限 10 亿积分。提交超时先刷新核对订单状态。
2. 由另一名校领导在 Web「经费管理 → 积分追加审批」核实后通过或驳回并注明理由。兼任超级管理员者不能审批。审批通过后余额不变，管理员下载通过的订单 JSON。
3. 公司独立核对合同、订单、校方审批及实际到账。订单 JSON 仅用于传递字段，不能单独证明付款或审批。使用该月原始套餐授权文件和唯一收款流水号签发充值文件。流水号区分大小写，使用 3 至 64 位字母、数字、下划线或连字符。避免填入银行账号及个人信息。

```sh
node scripts/school-license.mjs sign-credit --key /vault/license.pem --pass-file /secure/pass --plan /orders/plan.license.json --order /orders/order.json --payment BANK-001 --out /orders/credit.license.json
node scripts/school-license.mjs verify --public /vault/license.pub --input /orders/credit.license.json
```

4. 管理员在原页面预览并导入。系统在同一事务核对签名、校码、套餐、订单、审批、金额及收款流水，再发放并登记。相同授权重试只发放一次，另签文件复用订单或收款流水会被拒绝。充值和审批均限当月，跨月未办结请与签发方重新核实。

## 月结及恢复

进入「AI 用量与账单 → 月度对账」冻结已结束账期，按[独立对账手册](statement.md)保存 JSON 原件和独立摘要。恢复后先重算，再与校外保存的授权、审批、收款凭据及账单逐笔核对。旧备份无法感知恢复点之后的业务，核清差异前暂停发放。勿用手改余额或重签订单处理差额。

本版由公司人工确认收款，不接银行、在线支付、自动续费或退款。离线签发不提供远程撤销，也不能单靠校内数据库发现整库回拨或复制。跨校收款流水核查由公司在签发台账完成。
