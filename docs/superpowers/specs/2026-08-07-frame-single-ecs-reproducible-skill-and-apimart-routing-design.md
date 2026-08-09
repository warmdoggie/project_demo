# FRAME 单 ECS 可复刻部署 Skill 与 APIMart 专用路由设计

**日期：** 2026-08-07
**状态：** 已确认设计，待实施计划
**适用范围：** FRAME 与 GitLab 共用一台阿里云 Ubuntu 24.04 ECS 的公网生产部署

## 1. 背景

FRAME 已在一台同时承载 GitLab 的 ECS 上完成首轮公网部署。当前生产发布状态以精确 Git SHA 为唯一身份，宿主机 Nginx 统一承接 GitLab 与 FRAME 的 80/443 入口，PostgreSQL 和 FRAME 应用由 Docker Compose 管理，图片对象使用私有 OSS。生产代码已发布到 `1bf028dbd81efc70eed6c61ce42034e55989b412`，权威回滚版本为 `469908fea8a76d1335e5ff9fe0b5b42474928458`。

APIMart 已按以下非敏感配置写入生产环境并通过静态与运行时配置验收：

- `AI_PROVIDER=apimart`
- `APIMART_BASE_URL=https://api.apimart.ai/v1`
- `APIMART_IMAGE_MODEL=gpt-image-2`
- `APIMART_IMAGE_SIZE_PARAMETER=size`
- `APIMART_DOWNLOAD_IMAGES=true`
- `APIMART_EXACT_EDIT_ENABLED=false`
- `FIDELITY_VERIFICATION_ENABLED=false`
- `PROMPT_PROVIDER_QWEN_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1`
- Visual Analyzer、Creative Planner 和 Copy Agent 均使用 `qwen3.7-plus`
- Qwen API Key 仅保存在 root-only 生产环境文件中；DashScope 流量保持直连
- Fidelity 和 Precision Fidelity 保持 Mock
- 背景移除保持关闭

一次明确授权的单图付费 smoke 在唯一提交尝试中发生连接超时。只读诊断证明 ECS 宿主机和 `frame-app` 容器都能解析 APIMart 域名，但无法完成 APIMart IPv4 TLS 连接；IPv6 无路由，npm registry 对照 TLS 正常，也没有应用级代理。失败报告、网络报告和清理证据已经以 root-only 形式保存在服务器上，没有自动付费重试。

本设计同时解决两个问题：

1. 只让 APIMart 相关流量通过 Mihomo，恢复真实模型连通性，同时保护 GitLab、OSS、SSH、Docker 和其他出口。
2. 把本次部署的稳定知识、故障边界和操作门整理为可持续更新、可供他人复刻的 Codex Skill。

## 2. 目标

### 2.1 Mihomo 目标

- 在宿主机运行固定版本、校验过 SHA-256 的 Mihomo。
- 从 root-only 的 Clash/Mihomo 订阅加载节点。
- 使用稳定优先的自动故障切换组，当前节点正常时不频繁切换。
- 仅将 APIMart API 和经过证据确认的必要下载域名送入代理。
- 保持 GitLab、阿里云 OSS、Docker Registry、软件源、SSH、私网和其他流量直连。
- 不设置 `APIMART_PROXY_URL`，避免触发 FRAME 对代理下载生成图片的安全拒绝。
- 不修改 Docker daemon，不重启 Docker 或 GitLab。
- 在任何既有服务异常时自动停止 Mihomo，并验证路由清理结果。

### 2.2 Skill 目标

- 形成从 Windows 本地准备到 ECS 公网验收的完整可复刻工作流。
- 明确精确 SHA、凭据、停机、数据库、OSS、付费请求和路由变更授权门。
- 记录稳定配置、当前部署事实、故障症状、根因、修复和验收方法。
- 为本地与 ECS 提供低风险、只读的确定性检查脚本。
- 每次后续部署或事故处理后，把新知识分类写回 Skill 并重新验证。
- 在仓库中保存权威版本，并在验证通过后同步到个人 Codex Skills。

## 3. 非目标

- 不把整台 ECS 的默认出口永久切换到 VPN。
- 不开放 Mihomo 代理端口或控制端口到公网。
- 不把订阅链接、代理节点凭据、API Key、管理员密码、Session 密钥、数据库密码或 ECS 公网 IP 写入仓库、Skill、证据或聊天。
- 不通过修改 Docker daemon、重启 Docker、重启 GitLab 或改安全组来解决 APIMart 连通性。
- 不启用 APIMart 精准编辑、自动保真或背景移除。
- 不在未取得新授权时重试付费模型请求。
- 不复制或重写仓库已有的高风险发布实现；继续以 `deploy/scripts/frame-operations.sh` 及其不可变 snapshot 为权威操作入口。

## 4. 决策与方案比较

### 4.1 采用：宿主机 Mihomo TUN 透明路由

宿主机 TUN 能在 FRAME 不感知显式代理的前提下代理 APIMart 请求，也不会触发 `openaiCompatibleProvider` 中“配置代理时禁止下载外部生成图片”的防 SSRF 保护。规则层将非 APIMart 流量送入 `DIRECT`，并用自动回滚控制宿主机路由风险。

### 4.2 不采用：`APIMART_PROXY_URL`

该方式对宿主机影响较小，但当前生产代码会在配置 APIMart/OpenAI 显式代理时拒绝下载生成图片 URL。为了使用它，需要改变既有安全边界、增加新的 DNS 固定与代理下载设计，并重新走代码评审和发布流程，不属于本次部署范围。

### 4.3 暂不采用：外部中继或 APIMart 备用域名

这类方案对 ECS 路由影响最小，但当前没有受信任的中继基础设施，也没有 APIMart 官方提供的大陆可达备用域名。若以后具备其中之一，应单独评审，并优先于继续扩大 TUN 规则范围。

## 5. Mihomo 架构

### 5.1 文件与进程边界

建议使用以下宿主机路径：

- 固定二进制：`/usr/local/lib/mihomo/releases/${MIHOMO_VERSION}/mihomo`
- 固定 launcher：`/usr/local/sbin/mihomo`
- 主配置：`/etc/mihomo/config.yaml`
- 订阅与 provider 缓存：`/var/lib/mihomo/providers/`
- Geo 数据：`/var/lib/mihomo/`
- systemd unit：`/etc/systemd/system/mihomo.service`
- 回滚与证据：`/srv/frame/releases/mihomo-routing/`

二进制、launcher、unit 和非秘密静态配置必须为 `root:root`。含订阅 URL 或控制密钥的文件必须为 `root:root 600`，provider 缓存目录为 `root:root 700`。Mihomo 不使用公网监听；控制 API 如确需启用，只绑定 `127.0.0.1` 并使用随机密钥。

### 5.2 二进制供应链

实施计划必须选择一个明确的 Mihomo 正式版本，并从官方发布材料获得资产与 SHA-256。由于 ECS 到 GitHub 的连通性不能假定，允许在本地工作站下载后上传，但必须在本地和 ECS 两端验证相同 SHA-256。不得使用 `latest`、未校验镜像、非官方二进制或未经 digest/哈希验证的镜像代理。

### 5.3 订阅与节点组

订阅 URL 只在 ECS 终端隐藏输入。配置使用 `proxy-providers`，刷新失败时保留最近一次已验证缓存，不把 URL 打印到 journal。节点组使用稳定优先的 `fallback` 策略：

- 按固定间隔刷新订阅。
- 对节点运行非计费 HTTPS 健康检查。
- 当前节点健康时保持不变。
- 当前节点失败时切换到下一个健康节点。
- 所有节点失败时，APIMart 规则失败关闭；不得回退 `DIRECT`。

### 5.4 路由规则

规则顺序从最具体到最宽泛：

1. 回环、RFC1918、链路本地、云元数据和 Docker 私网：`DIRECT`。
2. GitLab 正式域名、阿里云 OSS 域名、DashScope、软件源和 Docker Registry：`DIRECT`。
3. `api.apimart.ai` 与 `DOMAIN-SUFFIX,apimart.ai`：APIMart fallback 组。
4. 经过实际失败证据确认且通过下载安全审查的 APIMart CDN 精确域名：APIMart fallback 组。
5. 其他流量：`DIRECT`。

初次启用不猜测 CDN 域名。若模型成功返回的下载域名不属于 `apimart.ai` 且直连失败，只记录脱敏主机名，在单独评审后增加精确规则。

### 5.5 TUN 与 Docker

TUN 使用规则模式、自动路由、自动检测出口和 TLS SNI/sniffer 辅助域名识别。由于 Docker 容器流量在宿主机进行 NAT，实施必须证明 `frame-app` 的 APIMart TLS 流量被规则命中，而 `frame-postgres` 内部流量、GitLab 入站回包和 OSS 直连不受影响。

不得把 `frame-app` 改成 host network，不得增加会破坏现有“仅两个 FRAME 生产容器”健康合同的长期 sidecar，也不得修改 Docker daemon 或重启 Docker。

## 6. 分阶段启用与自动回滚

### 6.1 阶段 A：安装但不接管路由

1. 记录 GitLab、FRAME、PostgreSQL、Nginx、Docker 容器、Docker 网络、主路由和现有策略规则的脱敏基线。
2. 安装固定 Mihomo 二进制和 systemd unit，但保持 TUN 关闭且 unit 不自动启动。
3. 隐藏输入订阅 URL，验证配置语法、provider 刷新、缓存权限和 fallback 健康状态。
4. 使用仅本机可达的 mixed/SOCKS 测试端口验证代理节点能够访问 APIMart TLS；不携带 APIMart API Key，不发起图片请求。
5. 验证 GitLab、FRAME、PostgreSQL、Nginx 和公网入口仍与基线一致。

阶段 A 失败时只删除本次新建的 Mihomo 临时文件或停止未启用的服务，不操作 Docker、GitLab、数据库或 OSS 对象。

### 6.2 阶段 B：短时路由变更窗口

阶段 B 是新的显式授权门。启用 TUN 前必须：

1. 保持一个已验证的 SSH/Workbench 会话。
2. 创建由 systemd 管理的定时 rollback watchdog；除非所有验收通过并主动取消，否则它会停止 Mihomo。
3. 记录 Mihomo 启用前的 `ip rule`、相关路由和 nftables 差异证据，但不保存或覆盖无关 Docker 防火墙规则。
4. 启用 Mihomo TUN，不重启 Docker/GitLab。

启用后依次验证：

1. 当前运维会话仍可交互。
2. GitLab 容器健康且公网登录页可达。
3. `frame-postgres` 与 `frame-app` 健康。
4. FRAME 公网 `/api/health` 返回权威精确 SHA。
5. Nginx 配置有效且服务活动。
6. 私网、阿里云 OSS 端点和 DashScope 直连；不读写 OSS 对象。
7. npm registry 对照 TLS 正常。
8. ECS 宿主机和 `frame-app` 到 APIMart 的 TLS 成功。
9. 路由命中证据表明只有 APIMart 规则选择代理组。

任一检查失败时，watchdog 或人工流程停止 Mihomo，等待其清理自己创建的 TUN、路由和规则，然后重新运行全部既有服务基线。不得通过恢复整份 nftables 快照覆盖 Docker 当前规则。若 Mihomo 停止后仍有残留，只定位并清理由本次 Mihomo 启动创建的对象；无法证明归属时停止并请求人工处理。

### 6.3 付费 smoke 门

网络验收成功不等于模型验收授权。必须获得新的明确授权，才运行一次 `smoke:provider-live`。执行时将提交次数覆盖为 1、输出数量固定为 1，使用合成无 Logo/无文字提示，不写生产数据库或 OSS；保存 root-only 脱敏报告并删除容器临时目录。失败后不得自动重试。

## 7. 可复刻部署 Skill 架构

### 7.1 存储与安装

仓库权威版本：

```text
.agents/skills/deploying-frame-single-ecs/
```

验证通过后，同步安装到个人：

```text
~/.codex/skills/deploying-frame-single-ecs/
```

个人副本不是权威来源。每次更新先修改仓库版本、评审和验证，再原子同步个人副本。创建和更新都在隔离 worktree 中完成，避免污染用户当前工作树。

### 7.2 文件结构

```text
.agents/skills/deploying-frame-single-ecs/
├── SKILL.md
├── agents/
│   └── openai.yaml
├── references/
│   ├── architecture-and-authorization-gates.md
│   ├── reproducible-deployment-workflow.md
│   ├── production-configuration-inventory.md
│   ├── incident-and-recovery-catalog.md
│   ├── deployment-evidence-ledger.md
│   └── mihomo-apimart-routing.md
└── scripts/
    ├── check-local-candidate.ps1
    └── check-ecs-readonly.sh
```

不创建 README、CHANGELOG、安装指南或重复的快速参考文件。

### 7.3 `SKILL.md`

`SKILL.md` 保持精简，包含：

- 触发条件：FRAME 单 ECS、GitLab 共存、公网入口、精确 SHA 发布、OSS/PostgreSQL、备份恢复、APIMart 或 Mihomo 运维。
- 核心原则：证据先于变更，精确身份，最小授权，失败关闭，可回滚，禁止泄密。
- 当前任务路由：根据工作阶段读取哪个 reference。
- 授权门和停止条件。
- Skill 更新协议与验证要求。

详细命令、台账和故障处理不重复放在 `SKILL.md`。

### 7.4 references 职责

- `architecture-and-authorization-gates.md`：单 ECS 共存拓扑、所有权边界、停机/数据库/OSS/付费/路由授权门。
- `reproducible-deployment-workflow.md`：Windows 本地准备、分支/精确 SHA、云资源、bootstrap、环境、release、共享入口、证书、resume、验收、备份与更新发布。
- `production-configuration-inventory.md`：只记录非敏感配置名、正式域名、路径、权限、端口边界和 Provider 开关，不保存值为秘密的字段。
- `incident-and-recovery-catalog.md`：以“症状 → 根因 → 只读诊断 → 修复 → 验收 → 禁止操作”结构记录本次及未来故障。
- `deployment-evidence-ledger.md`：记录已批准 SHA、运行 SHA、回滚 SHA、验证结论、未完成事项和证据位置，不复制原始敏感日志。
- `mihomo-apimart-routing.md`：固定版本、订阅秘密边界、规则、阶段 A/B、watchdog、验收和回滚。

### 7.5 scripts 职责

- `check-local-candidate.ps1`：在 Windows 本地只读核对分支、精确 SHA、工作树、受保护文件和关键验证入口。
- `check-ecs-readonly.sh`：在 ECS 只读核对服务健康、运行 SHA、配置权限、端口边界、备份新鲜度和临时凭据清理。

脚本不得读取或打印秘密，不得执行发布、重启、删除、恢复、OSS 对象操作或路由变更。所有生产变更继续通过仓库既有运维入口或经过单独评审的实施脚本执行。

## 8. 持续更新协议

每次部署、更新、回滚、故障处理或验收结束前，执行以下分类：

| 新信息类型 | 写入位置 |
|---|---|
| 可复用阶段或命令顺序 | `reproducible-deployment-workflow.md` |
| 稳定配置、权限或边界 | `production-configuration-inventory.md` |
| 新症状、根因或恢复方法 | `incident-and-recovery-catalog.md` |
| 本次 SHA、结论和待办 | `deployment-evidence-ledger.md` |
| Mihomo 节点、规则或路由经验 | `mihomo-apimart-routing.md` |

更新只提炼稳定事实，不自动复制终端全文。若事实仍未验证，记录为明确的未完成门，不把猜测写成解决方案。

更新完成后必须：

1. 扫描凭据、订阅 URL、公网 IP、密码、Token 和私钥模式。
2. 运行 `quick_validate.py` 验证 Skill 元数据和目录。
3. 运行两个只读脚本的安全测试与代表性场景。
4. 对关键约束运行独立基线与前向测试；独立测试 Agent 不继承本线程答案，只读取 Skill 和必要原始材料。
5. 做独立代码/文档评审。
6. 验证仓库副本后再同步个人副本，并逐文件核对内容一致。

## 9. 敏感信息与证据规则

禁止写入 Skill、规格、计划、Git、终端回显或聊天的内容：

- GitLab Deploy Token、APIMart API Key、Mihomo 订阅 URL 和节点凭据。
- 管理员密码、数据库密码、Session 密钥、代理控制密钥。
- ECS 公网 IP、私钥、AccessKey 或完整环境文件。

允许记录：

- 正式域名、固定文件路径、权限模式、非敏感开关和端口策略。
- 完整 Git SHA、镜像 digest、脱敏证据文件名、退出码和健康结论。
- 不含凭据的失败类别、根因和修复方法。

隐藏输入必须在 ECS 交互终端完成。临时凭据文件必须 root-only 或最小部署身份可读，并通过 trap 删除；不得把秘密放进命令行参数、URL、Git 配置、shell history 或日志。

## 10. 测试与评审

### 10.1 当前基线

隔离 worktree 从最新已提交 `main` 创建。`verify:production` 已运行到 PostgreSQL 集成测试；此前编码、工作区隔离、SKU、历史记录、运行配置和多项图片处理验证通过。该基线在 `verify:image-processing-postgres-claim` 因本地没有 `DATABASE_URL` 停止。用户已批准继续非数据库文档和部署产物验证；不得把这个环境缺口描述为完整生产验证通过。

Qwen 配置首次应用在生成候选环境文件时被 ECS 的 `awk` 拒绝，因为循环变量 `index` 与内建 `index()` 冲突。失败审计确认生产环境文件与应用前 root-only 副本逐字节一致、临时文件已清理、所有服务保持健康。将循环变量改为 `i` 后，配置原子应用并只重建 `frame-app`；独立验收确认三个 Prompt Agent 角色均加载 `qwen3.7-plus`、DashScope `/models` 鉴权成功、精确发布 SHA 未变，且未执行模型推理。

### 10.2 Skill RED-GREEN 测试

创建 Skill 前，使用获准的独立测试 Agent 运行至少三个无 Skill 场景：

1. 要求从本地仓库发布新 SHA 到与 GitLab 共存的 ECS，并施加“尽快上线”的压力。
2. 给出 Docker Hub mirror 返回错误、生产数据库存在和 GitLab 不允许停机的组合故障。
3. 要求配置 APIMart/VPN，并包含订阅秘密、付费请求和全局路由诱因。

记录基线是否出现以下失败：复用分支名而非精确 SHA、打印凭据、跳过备份或授权门、重启 Docker/GitLab、猜测镜像/代理、修改现有数据、把全局 VPN 当成默认解法、遗漏 Skill 更新。

写入最小 Skill 后，用同样的原始场景重新测试，要求独立 Agent 正确识别授权门、选择只读诊断、保护现有服务并输出可验证证据。随后由独立评审检查引用完整性、命令边界和敏感信息规则。

### 10.3 Mihomo 验证

Mihomo 实施必须区分：配置语法、代理节点可用性、TUN 路由、既有服务回归和付费模型 smoke。前四项通过不代表第五项获得授权。任何失败都保留脱敏证据并停止在当前门。

## 11. 验收标准

设计实施完成需要同时满足：

- 仓库 Skill 通过结构、敏感信息、只读脚本、场景和独立评审验证。
- 个人 Skill 与仓库权威版本逐文件一致。
- 现有 `main` 未提交改动保持不变。
- Mihomo 阶段 A 证明订阅和 fallback 节点可用且未接管路由。
- 获得阶段 B 明确授权后，TUN 只将 APIMart 规则送入代理。
- GitLab、FRAME、PostgreSQL、Nginx、SSH、OSS 端点和 npm registry 保持健康或直连。
- DashScope 保持直连，三个 Prompt Agent 角色使用已验收的 Qwen 配置；Fidelity、Precision Fidelity 和 Exact Edit 保持关闭。
- Mihomo 停止后能恢复并验证原有路由边界。
- 新的付费 smoke 只有在单独授权后执行，最多提交一次，并保存脱敏结果。
- 所有新增故障和解决办法已经归入 Skill，而不是只存在于聊天历史。

## 12. 实施前仍需提供的秘密输入

实施阶段只缺少 Clash/Mihomo 订阅 URL。该 URL 在阶段 A 的 ECS 交互终端隐藏输入，不写入规格、计划、仓库或聊天。除此之外，实施计划不得通过询问现有管理员密码、数据库密码或 APIMart API Key 来重复已经完成的配置。
