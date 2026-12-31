# 公司运营中心登录保护与设备恢复

所有使用持久公司库的员工都需要密码和独立的身份验证器，包括员工管理员、商务运营、财务、签发复核和交付售后。首次绑定还需要单独交付的激活码。没有配置保护密钥时正式管理服务拒绝启动。临时演示程序使用独立内存库，关闭即清空，不能用于接管正式库。

## 第一次启用

1. 从 V6 升级前先备份。使用保留原签发身份的[公司库迁移和恢复步骤](company-deployment.md)，目标必须为空的新目录。核实名单与各员工负责的学校。公司库结构为 7，管理、运维、网关和企业微信任务同时更新。学校数据库不需要新增迁移。
2. 单独保管动态码保护密钥。新建权限为 0700 的受限目录，所有文件都在仓库外。Windows 按操作账号设置独立 ACL。保护密钥是 32 字节的随机文件，仅管理服务需要。首次生成一次，既有 V7 环境重启沿用原文件。不要和签发私钥、签发口令、灾备密钥、激活码或数据库一起交付。
3. 在受控运维终端核验员工身份。使用与管理库匹配的原授权签发身份，为每位员工分别签发激活文件。先在「员工与权限」建账号，再按员工登录名运行。激活码文件放到新的受限路径，和初始密码使用不同渠道交接。命令只返回办理状态，激活码不打印到控制台。

```sh
node scripts/company-server.mjs mfa-key --out /etc/smartoa-secrets/mfa-key
node scripts/company-server.mjs enroll --data /srv/smartoa-company/data --key /etc/smartoa-signing/issuer.pem --pass-file /etc/smartoa-secrets/sign-pass --user ops.jia --out /secure/handover/ops-jia.txt
```

4. 正式管理服务在受限的 HTTPS 入口后运行。若使用[生产部署指南](../正式生产环境部署说明指南.md)中的私网方案，`--origin` 填完整私网 HTTPS 根地址及 8443 端口。登录设备网络不能代替员工验证器。首次[SSH 试跑](company-coolify.md)省略 `--origin`，保留 MFA，后台仍只监听回环。下方示例仅供独立标准 443 代理部署，使用随包的 `deploy/company/smartoa-company.service` 时核对 `LoadCredential=mfa-key` 路径和服务账号权限。

```sh
node scripts/company-server.mjs serve --data /srv/smartoa-company/data --key /etc/smartoa-signing/issuer.pem --pass-file /etc/smartoa-secrets/sign-pass --mfa-key /etc/smartoa-secrets/mfa-key --origin https://ops.example.edu --port 17809
```

## 员工操作

输入个人账号和密码后按提示填写激活码，使用身份验证器扫描页面二维码或手动输入密钥。输入当前六位数字确认绑定，再按提示修改初始密码。验证器使用 30 秒时间步。不要保存二维码截图，不要把激活码、绑定密钥或动态码写入工单。绑定后再次登录只需密码和当前动态码。

- 激活文件有效期 24 小时，绑定完成后作废。验证页面每阶段三分钟，超时或重启后需从账号登录重新开始。未完成绑定时重新签发会撤销旧激活码和先前验证请求。
- 验证时允许前后一个时间步的时钟偏差，拒绝已使用及更早的时间步。刚退出后再次登录应等待新动态码。五分钟内五次验证失败会限流，即使切换挑战或重启服务也不会重置这段限流。
- 在「员工与权限」可查看待发激活码、待绑定或已绑定。管理员修改账号密码不能清除已绑定的验证器。成功、失败、绑定和重置在操作记录中可查。验证器密钥加密保存，激活码仅保存摘要，页面二维码由浏览器本地生成。

## 丢失设备或发生灾备切换

员工丢失设备时先停用账号，核实身份并重新启用，按单位流程记录办理人与复核人。由受控运维人员签发新激活文件。只有本机持有公司签发身份并有权读写公司库的运维人员可运行以下命令。该命令立即撤销该员工的旧登录、验证器、未开工运维许可和待签请求，原账号密码仍需核验。

```sh
node scripts/company-server.mjs rebind --data /srv/smartoa-company/data --key /etc/smartoa-signing/issuer.pem --pass-file /etc/smartoa-secrets/sign-pass --user ops.jia --out /secure/handover/ops-jia-replacement.txt
```

灾备恢复或全量重建员工目录后，原验证器、旧激活码和保护密钥指纹均清除。先将旧主机隔离，避免双写，再在恢复机使用新的独立保护密钥和人员口令，逐人重新签发激活码。请勿直接修改数据库绕过身份校验。公司单实例运行，开始接单前验证旧设备无法登录，检查审计、客户范围和新授权。

动态码用于第二因素，仍需保护终端、时间同步、HTTPS 域名和运维渠道。时间步与拒绝重复码参考 [RFC 6238 第 5 节](https://www.rfc-editor.org/rfc/rfc6238.html#section-5)，限流参考 [NIST SP 800-63B 认证器管理](https://pages.nist.gov/800-63-4/sp800-63b.html)。上述具体时限与阈值为本项目配置。
