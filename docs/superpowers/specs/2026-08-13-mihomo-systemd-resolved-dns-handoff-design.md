# Mihomo 与 systemd-resolved DNS 接管设计

## 背景与根因

生产 ECS 运行 Ubuntu 24.04，并通过 `systemd-resolved` 的本地 stub 解析 DNS。当前 Mihomo Stage B 开启了 TUN、fake-IP 和 `dns-hijack`，但环回流量不进入 TUN。结果是发往本地 stub 的查询绕过 Mihomo：`api.apimart.ai` 得到受干扰的真实地址并经 `eth0` 直连，TLS 在握手前超时。

现网诊断已经证明：

- Mihomo 本地 HTTP 代理到 APIMart 的 TLS 成功，订阅节点可用；
- TUN 和策略规则可以创建；
- 主机与 `frame-app` 容器的 APIMart TLS 失败；
- Mihomo 启动后，系统 DNS 仍未稳定返回 fake-IP；
- FRAME、PostgreSQL、GitLab、Nginx 和 Qwen 链路没有显示应用级故障。

因此修复目标是建立明确的 `systemd-resolved -> Mihomo DNS` 交接，而不是重试付费请求、切换模型、修改应用代理或继续重启 Mihomo。

## 目标与非目标

目标：

- 为 Mihomo 配置仅绑定环回地址的专用 DNS 监听；
- 让 `systemd-resolved` 将主机 DNS 查询转发给该监听；
- 保持 APIMart 使用 fake-IP 和 `APIMart Stable` 代理组；
- 保持 DashScope/Qwen、OSS、GitLab、Docker 和普通流量 `DIRECT`；
- 将安装、启用、验收和回滚纳入不可变 operations snapshot；
- 在失败时恢复原 `systemd-resolved` 状态并停止 Mihomo，不留下半生效路由。

非目标：

- 不设置 `APIMART_PROXY_URL`；
- 不修改 `/etc/resolv.conf` 链接；
- 不修改 Docker daemon、应用容器 DNS 参数或安全组；
- 不重启 Docker、FRAME、PostgreSQL、GitLab、Nginx 或 SSH；
- 不执行 APIMart 付费生成请求；
- 不改变 APIMart 以外流量的路由策略。

## 方案

### Mihomo DNS 监听

Stage B 配置增加一个固定的环回 DNS 监听。监听不得绑定 `0.0.0.0`、公网地址、VPC 地址或 Docker 网桥地址。端口使用仓库固定值，并由静态验证确保与现有监听无冲突。

Mihomo 继续使用 fake-IP 模式，只对已审查的 APIMart 域名返回 fake-IP。非 APIMart 域名由 Mihomo 上游 DNS 解析后继续按既有 `DIRECT` 规则访问。

### systemd-resolved 交接

通过 root-owned 的 `systemd-resolved` drop-in 设置本机 DNS 指向 Mihomo 环回监听。不得替换 `/etc/resolv.conf`，也不得编辑发行版管理的主配置文件。

应用顺序为：

1. 校验不可变 snapshot、Stage A 证据、授权封套和基线；
2. 安装 Mihomo Stage B 配置与 resolved drop-in；
3. 启动回滚 watchdog；
4. 启动 Mihomo，确认本地 DNS 监听就绪；
5. 重启 `systemd-resolved` 以加载 drop-in；
6. 刷新 resolved 的运行期 DNS 缓存；
7. 执行全部非计费验收；
8. 仅在全部通过后解除 watchdog 并写入 accepted 证据。

只允许重启 `mihomo.service` 和 `systemd-resolved.service`。这是 Stage B 网络变更的一部分，不扩大到其他服务。

## 失败处理与回滚

应用前记录以下非敏感基线：

- resolved drop-in 是否存在及其内容摘要；
- `/etc/resolv.conf` 链接目标摘要；
- Mihomo、resolved 的服务状态；
- IPv4/IPv6 路由、策略规则与监听摘要；
- FRAME、PostgreSQL、GitLab、Nginx、Qwen 和 OSS 健康分类。

watchdog 或应用脚本遇到任何失败时：

1. 恢复原 resolved drop-in（原先不存在则只删除本次创建的文件）；
2. 重启 `systemd-resolved` 并刷新缓存；
3. 停止 Mihomo；
4. 只清理由本次 Mihomo 启动创建的 TUN、策略路由和防火墙对象；
5. 重新核对基线并写入脱敏失败阶段。

回滚不得覆盖完整 nftables 规则集，不得重启 Docker 或业务服务，也不得猜测对象所有权。

## 验收标准

静态与本地 fixture 验证必须覆盖：

- DNS 监听仅绑定环回地址；
- resolved drop-in 指向该固定监听；
- Stage B 在 Mihomo DNS 就绪后才切换 resolved；
- 回滚对“原文件存在”和“原文件不存在”两种基线都能恢复；
- `/etc/resolv.conf` 不被改写；
- APIMart 规则仍先于所有 IP `DIRECT` 规则；
- DashScope/Qwen 和 Aliyun/OSS 继续 `DIRECT`；
- watchdog 在所有验收通过前保持 armed。

生产非计费验收必须全部通过：

- 主机解析 `api.apimart.ai` 得到 Mihomo fake-IP；
- 主机与 `frame-app` 容器完成 APIMart TLS；
- 路由证据显示 APIMart 选择 `APIMart Stable`；
- DashScope/Qwen 与 OSS 使用真实 DNS 地址并保持直连 TLS；
- FRAME、PostgreSQL、GitLab 和 Nginx 健康；
- 无公网 Mihomo DNS、HTTP、SOCKS 或控制监听；
- watchdog 已解除，accepted 证据绑定到实际安装的不可变 SHA。

生产验收不包含模型推理。真实精修生成仍需独立的 APIMart 付费请求授权。

## 发布边界

实现必须产生新 commit，并通过完整本地验证。生产操作必须依次获得并使用：

- 精确 remote、branch 和 commit range 的 Git push 授权；
- 目标 ECS、不可变 SHA 和 root snapshot `install` 的授权；
- 目标 ECS、不可变 SHA 和 exact-SHA release 的授权（如应用镜像需要同步发布）；
- 目标 ECS 的 Mihomo Stage B TUN/DNS 网络变更授权。

本次用户已授权当前生产 ECS 的 Stage B 网络修复，但该授权不替代新 SHA 的 push、snapshot install 或 release 授权，也不包含付费 APIMart 请求。
