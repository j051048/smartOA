# 公司后台生成学校专属离线包

适用于公司运营台及受控发布环境。商务运营在「交付中心」用已签发的正式交付单生成学校专属 tar 文件。生成时只读本机发行库，按校码、版本和清单摘要核验，流式发送到浏览器。下载和签收分别留证。

以下操作需要完整发行环境。个人服务器的 AI 试跑包（见源码 `contracts/company-coolify.md`）只交付后台与网关所需程序，不附带学校镜像、学校安装授权或受信发行库。已有学校仅接入网关时无需重新出包。

## 1　发布人员准备发行库

在受控构建机上准备干净源码、已核准的基础镜像、Docker 本机 Linux x86-64 引擎和独立发行密钥。示例使用校码 `zx01`。发行私钥只保留在签名环境，绝不能交给运营站或学校。商业授权使用另一套密钥。

请从完整源码执行下面的命令。公司运营站 ZIP 仅用于运营与出包，未附带发行构建脚本。发布前用 `node scripts/release-baseline.mjs --clean` 核实目标版本与完整提交，确认工具能识别 `1.0.0-rc.4.1` 这类补丁号。

```sh
node scripts/school-issue.mjs --root /release/library --school zx01 --sequence 1 --private /vault/release.pem --public /vault/release.pub --build --with-mysql
```

**多校交付时复用构建缓存。** 同一受控构建机可保留 Docker 层和依赖缓存。逐校指定校码和递增序号，分别构建、签名、验签并入库，禁止给另一所学校直接复用已签名的 tar。现版 `--build` 生成 API、Web、迁移、备份四个镜像。API 自带 PaddlePaddle、OCR 模型和中文字体，校方安装已签名的离线包时无需重新下载这些依赖。`--with-mysql` 另行准备或验签新校所需的 MySQL 镜像。构建过程不传入学校数据库口令、网关密钥或学校环境文件。

公司侧按摘要复用独立 OCR 基础镜像属于后续计划。当前交付单和清单没有第五个 OCR 镜像，勿手工向包内追加文件。构建排障和后续设计见完整源码中的 `contracts/linux-ocr-image.md`。

按发布脚本输出保留该校的发行核验结果，供商务导入。将已验证的目录按原路径结构交接给公司运营站，目录示例如下。

```text
/srv/smartoa-releases/
  zx01/
    <本校清单摘要 target.id>/
      manifest.json  manifest.sig  version-baseline.json
      compose.school.yml  compose.ca.yml  compose.license.yml
      api.tar  web.tar  migrate.tar  backup.tar
  mysql/
    mysql.json  mysql.sig  mysql.tar
```

目录名是 64 位清单摘要，和交付单摘要分开使用。发行包目录只放清单覆盖的文件。新装必须同时具备独立签名的 MySQL 8.4 镜像。接管和升级不会附带 MySQL 镜像。发行库禁止存放私钥、业务库、CA 私钥、客户环境文件或授权原件。使用普通文件，拒绝链接，单个文件需小于 8 GiB。发布期间不要替换已交付版本的文件。

## 2　运维开启下载能力

在独立运营站上按 `contracts/company-deployment.md` 完成账号、数据库、实名多因素认证和 HTTPS 配置。让服务账号可以只读访问目录及经独立渠道核验的发行公钥。发行库、发行公钥、运营数据目录须相互独立，禁止从运营站向发行库写入。不要把镜像放入网站静态目录。

在 `company-server.mjs serve` 原启动参数末尾补充这两个参数。Linux systemd 使用 `deploy/company/smartoa-company.service` 中的 `ExecStart` 行。Windows 使用本机绝对路径，例如 `D:/smartoa-releases` 和 `D:/smartoa-trust/release.pub`。

```text
--release-root /srv/smartoa-releases --release-public /etc/smartoa-trust/release.pub
```

启用前检查反向代理不会把大包完整缓存到本地临时目录，预检读取超时需能覆盖大镜像验签，参照 `deploy/company/nginx.conf`。用 `node deploy/company/check.mjs --config-dir /受控模板目录` 检查修改后的公司模板，再由获准人员在变更窗口应用配置。若两项都未配置，旧功能继续可用，可单独下载交付单。只配置一项会拒绝启动。演示服务不能连接真实发行库。

## 3　商务下载和学校签收

1. 由商务登记有效合同，当月套餐经独立复核人签发。登录商务运营账号，选择本人负责的学校，进入「交付中心 → 正式交付」，生成对应操作的交付单。导入该校已核验目标版本，检查校码、版本、操作和递增序号。
2. 在当月待回执卡片点击「一键生成学校交付包」。公司服务端完成预检和验签后，浏览器发起下载。核对文件名 `school-校码-序号-交付单号.tar` 和浏览器下载结果。签名无效、文件缺失或实际版本与交付单不符会阻止生成。中途中断须重新点击生成。
3. 通过校方认可的受控渠道交接完整 tar。内含 `handoff.json`、`bundle/` 下 10 个文件，新装另含 `mysql/` 下 3 个文件。交付单内有该校当月套餐授权，禁止公开共享。请单独交付受信学校工具包，并通过独立渠道核对授权公钥、发行公钥指纹和交付单摘要。页面「复制摘要」得到的是 `handoff.json` 的 SHA-256，不能当作整个 tar 的校验值。
4. 学校按安装说明在工具目录运行 Linux 接收程序。校方确认校码、空库、备份计划和变更窗口后才正式执行安装。示例中的路径、姓名、校码均需改为现场值，已有学校须使用接管或升级流程。

```sh
sudo bash scripts/school-linux.sh install --plan /srv/smartoa/zx01/site.json --archive /media/new.tar --name 校方管理员 --apply --confirm zx01
```

5. 学校完成部署后按 `contracts/commercial-delivery.md` 办理交付验收。公司在原单核对学校回执及独立摘要，再确认上线。生成交付包不会扣减积分、重复签发授权、改变交付状态或替代学校验收。

## 4　异常与复验

- 没有按钮时先核对当前岗位、学校范围、当月待回执状态及是否为正式单。演练、已过期、已取消和已验收的单据不能生成新包。
- 提示发行库错误时，核对目标校码、清单摘要目录、公钥及服务账号只读权限。仅新装需要检查 MySQL 目录。遇到文件损坏应向受控发布环境重新取件。
- 页面经同源校验发起 `POST /ops/package`。预检结果只绑定当前会话和该交付单，允许两分钟内发起一次 `GET /ops/package?id=交付单号`。每个会话同时只处理一次请求，单服务最多并行两个操作。预检、下载和传输中复核权限与校方状态。浏览器请保持登录，转交时查阅实名审计记录。「已发出」仅表示服务端发送完成，仍须由接收人确认。
- 在构建好的验证机运行 `node --test scripts/company-school-package.test.mjs scripts/company-deploy.test.mjs`，再运行 `node scripts/company-package-ui.mjs`。后者使用本机无头 Edge、临时运营库、真实签名和模拟镜像验证下载。实际镜像大小、代理超时、校方验收用时及硬件兼容性需在目标环境另验。
