# 复用资源清单

这里保存可核对版本的上游代码。应用入口位于 [apps](../apps/)，校园规则写在应用层。默认构建会检查这里的文件完整性，改造时请在应用层做修改。

| 来源 | 固定版本 | 本地范围 | 运行时使用方式 |
| --- | --- | --- | --- |
| [ruoyi-vue-pro](https://github.com/YunaiV/ruoyi-vue-pro/tree/c74c888a255c08a0ba0a38ae0901ea58ea216a92) | `c74c888` | [2,748 个文件](ruoyi-vue-pro/)，含框架、系统、基础设施和 OA 示例 | 后续对接组织、权限、文件和日志的基线。当前 Java 服务独立编译 |
| [yudao-ui-admin-vue3](https://github.com/yudaocode/yudao-ui-admin-vue3/tree/a243115bd9aecf0154d7ef3cd6263b99e9f00d33) | `a243115` | [711 个文件](yudao-ui-admin-vue3/)，含页面、路由、组件和 API | Web 单独运行。待接权限后再按需迁移系统管理页 |
| [yudao-ui-admin-uniapp](https://github.com/yudaocode/yudao-ui-admin-uniapp/tree/8ba82b3615d7f0cc05ba04d527c9b4bc613d4418) | `8ba82b3` | [647 个文件](yudao-ui-admin-uniapp/)，含移动表单、待办和工具 | 已在[小程序](../apps/miniapp/README.md)改编入口、金额显示及待办引导 |
| [WxJava](https://github.com/Wechat-Group/WxJava) | `4.8.6-20261108.214338` | [小程序、公众号、公共模块源码 JAR 和 POM](wxjava/sources.json)，含父 POM | 版本取自芋道依赖清单，仅作接入准备，未启用微信登录或消息 |
| [Nexus](nexus/README.md) | [按文件锁定](nexus/manifest.json) | 13 个 OCR 服务文件和 11 个参考文件 | OCR 独立部署。模型调用、Agent 规划器和证据处理代码尚待校园化适配 |
| [PaddleOCR](../services/paddle_ocr/校园模型准备.md) | PP-OCRv6 small | 两个模型、六个文件，保存在 `.local/ocr-models/official_models/` | 已核对权重，尚未进行实机推理 |

## 取用边界

- 芋道三套代码合计 4,106 个文件。只选取[清单](sources.json)列出的路径，未形成三套独立可运行的上游工程。副本保留原始 [后端 MIT](ruoyi-vue-pro/LICENSE)、[Web MIT](yudao-ui-admin-vue3/LICENSE) 和 [uni-app MIT](yudao-ui-admin-uniapp/LICENSE)。
- 未取用另行提供的 OA 或 BPM 专用安装 SQL。上游通用 SQL 仅用于结构比对。初始化校园库时只执行[校园建表脚本](../infra/mysql/init/001_campus_core.sql)。
- WxJava 源码包按 Maven Central 发布物校验，保留[上游许可证](wxjava/LICENSE)。接入时按 Maven 坐标引用依赖，源码包供查阅。
- Nexus 自有代码按内部资料管理。原项目的配置和凭据不随副本迁移。公开分发或交付前请确认自有代码与依赖、模型的许可范围。
- `.local/` 是本机缓存，含原始下载包、版本比对用的 Git 数据、构建工具和依赖。不要将该目录或整个开发目录当成交付包。

## 完整性检查

在项目根目录执行。前三条仅需本地 Python 和对应资源，最后一条还需本机的 Git 缓存。

```powershell
.local/venv/Scripts/python.exe -B scripts/check-sources.py
.local/venv/Scripts/python.exe -B vendor/nexus/verify.py
.local/venv/Scripts/python.exe -B scripts/prepare-ocr.py --verify
.local/venv/Scripts/python.exe -B scripts/check-sources.py --git
```

上游源码检查先按相对路径排序，再汇总路径和文件 SHA-256。加 `--git` 时另将每个选取文件与固定提交的 Git 对象比对。完整性检查用于发现文件缺失或被改写，不能证明组件适用于生产。
