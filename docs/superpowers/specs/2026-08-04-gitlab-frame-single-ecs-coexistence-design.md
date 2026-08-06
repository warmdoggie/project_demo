# GitLab 与 FRAME 单 ECS 共存部署设计

## 1. 背景与决策

现有华南 2（河源）ECS 已运行公司自建 GitLab，`gitlab.heciai.net` 当前由 GitLab 容器直接占用公网 `80/443`。FRAME 仍按既有单 ECS 公网部署设计上线，但原设计中“ECS 无其他业务、宿主机 Nginx 独占 `80/443`”的假设已不成立。

本补充设计采用以下已批准决策：

- 保留现有 GitLab，不迁移代码托管服务。
- ECS 从 GitLab 拉取固定 Git commit SHA，并在本机构建 FRAME 镜像。
- GitLab、FRAME 和 FRAME PostgreSQL 共用当前 ECS，不新增服务器。
- 宿主机 Nginx 统一占用公网 `80/443`，根据域名转发请求。
- 初期按约 3 名美工低并发使用，资源不足时再评估扩容。

本设计只补充“现有 GitLab 与 FRAME 同机共存”的入口、发布和回滚边界。未被本设计明确替换的要求继续以 `2026-07-28-single-ecs-public-deployment-design.md` 和现有生产运行手册为准。

## 2. 范围与约束

### 2.1 本次包含

- GitLab 公网端口从容器直出迁移到宿主机 Nginx 反向代理。
- `gitlab.heciai.net` 与 `frame.heciai.net` 共用标准 HTTPS `443`。
- FRAME 从 GitLab 固定 SHA 拉取、在 ECS 构建和启动。
- FRAME 应用与 PostgreSQL 的内部网络隔离。
- GitLab 入口迁移失败时的恢复路径。
- 两个域名、两个应用和非公开端口的上线验证。

### 2.2 继续保持的约束

- Python/rembg 本轮禁用。
- 只使用 PostgreSQL。
- 只提供公网浏览器应用，不制作 EXE。
- 使用单台阿里云 ECS。
- 正式图片使用私有 OSS Bucket `heci-002`。
- FRAME 正式域名为 `frame.heciai.net`。
- 不修改或提交 `a.md`、`baozhen.md`、`prompt.md`。
- 不读取、覆盖或清理既有业务数据库、图片和 OSS 对象；正式迁移、专用测试前缀写入及其他云资源变更必须在相应上线步骤明确确认。

## 3. 方案比较

### 3.1 采用：宿主机 Nginx 统一入口

宿主机 Nginx 是唯一公网 HTTP/HTTPS 入口。它按请求域名将 GitLab 流量转发到 GitLab 的本机内部端口，将 FRAME 流量转发到 `127.0.0.1:3000`。

优点是两个正式域名都使用标准 HTTPS，应用端口不暴露公网，后续还可以统一处理证书续期、访问日志和安全策略。代价是首次切换 GitLab 入口时需要一次可回滚的短暂中断。

### 3.2 不采用：FRAME 使用自定义公网端口

FRAME 可以使用 `https://frame.heciai.net:8443` 避开 GitLab，但用户必须输入端口，安全组还要增加公网端口，证书验证和续期也更复杂。这不符合正式地址 `https://frame.heciai.net` 的目标。

### 3.3 不采用：停用自建 GitLab

停用 GitLab 可以释放最多资源，但当前决策是保留公司自建 GitLab，并继续将其作为 FRAME 的发布来源。本次不迁移代码托管服务。

## 4. 目标架构

```text
公网浏览器
    |
    | HTTP 80 / HTTPS 443
    v
宿主机 Nginx
    |-- gitlab.heciai.net --> GitLab 本机内部 HTTP 端口
    |
    `-- frame.heciai.net  --> 127.0.0.1:3000
                                  |
                                  | Docker 内部网络
                                  v
                              PostgreSQL:5432
                                  |
                                  `-- 宿主机持久化目录

FRAME --> 私有 OSS heci-002
FRAME --> 已配置的外部 AI Provider
```

端口边界如下：

- 公网允许：`80`、`443`；管理用 `22` 继续按安全组来源限制。
- GitLab：只发布到 `127.0.0.1` 的内部代理端口，不直接发布公网 `80/443`。
- FRAME：只发布 `127.0.0.1:3000`。
- FRAME PostgreSQL：不发布宿主机端口，只允许 FRAME Docker 网络访问 `5432`。

GitLab 与 FRAME 是两个独立应用，但不需要独立公网 IP 或独立公网 HTTPS 端口。Nginx 使用 HTTP `Host`/TLS SNI 对两个域名分流。

## 5. HTTPS 与 GitLab 入口迁移

宿主机 Nginx 终止两个域名的 HTTPS。GitLab 的外部地址继续保持 `https://gitlab.heciai.net`，GitLab 内部 Nginx 改为仅通过本机 HTTP 代理端口接收请求，并信任来自宿主机 Nginx 的标准转发头。FRAME 的外部地址保持 `https://frame.heciai.net`。

切换前必须只读确认以下事实：

- `/srv/gitlab/compose.yml` 与现有 override 的实际端口、环境配置和挂载。
- GitLab 当前 `external_url`、内部 Nginx 和证书来源。
- `gitlab.heciai.net` 当前证书文件、有效期和私钥权限。
- `frame.heciai.net` 的 DNS A 记录已经指向本 ECS。
- 阿里云安全组没有公开 `3000` 或 `5432`。

迁移时先保存 GitLab Compose、`gitlab.rb` 和证书配置的时间戳备份。宿主机 Nginx 配置必须在占用公网端口前通过 `nginx -t`。GitLab 现有有效证书用于首次入口切换；宿主机 Nginx 接管 `80` 后，通过 HTTP-01 为 `frame.heciai.net` 申请证书。证书文件仅允许 root 读取，Nginx 配置不得包含密钥正文。

## 6. FRAME 发布流程

首次发布按以下顺序执行，每个有状态或公网变更步骤单独确认：

1. 只读检查 GitLab、Docker、磁盘、内存、DNS、端口和证书状态。
2. 确认 GitLab 备份仍完整，并对即将修改的 GitLab 配置再创建一份小型时间戳备份。
3. 创建受限的 FRAME 目录和生产环境文件；密钥不进入 Git。
4. 从 GitLab 获取指定 commit SHA，验证远端 SHA 与检出 SHA 完全一致。
5. 在 ECS 构建以该 SHA 标记的 FRAME 镜像，不使用生产 `latest`。
6. 启动 FRAME PostgreSQL，确认这是 FRAME 专用的新数据目录后再执行迁移。
7. 启动 FRAME 应用，并从 ECS 本机验证 `127.0.0.1:3000` 健康检查。
8. 短暂停止并重建 GitLab，使其只绑定本机内部端口；启动宿主机 Nginx。
9. 验证 GitLab 后申请并启用 FRAME 证书，随后重新加载 Nginx。
10. 完成两个域名的技术验收、备份设置和小范围业务验收。

构建期间保留当前 4 GiB swap，不删除 GitLab 活动镜像，不并行执行其他高负载维护。初期只运行一个 FRAME 应用实例，不启用 Python/rembg。上线前后记录 `free`、`docker stats`、负载和磁盘基线；出现持续 swap 抖动、容器 OOM、长期高 CPU 或交互超时时再评估扩容。

## 7. 失败处理与回滚

### 7.1 FRAME 构建或内部健康检查失败

不得修改 GitLab 公网入口。停止失败的 FRAME 容器，保留构建日志和专用 PostgreSQL 数据目录供诊断。不得用删除数据库或 OSS 对象的方式重试。

### 7.2 GitLab 入口切换失败

按以下顺序回滚：

1. 停止宿主机 Nginx，释放 `80/443`。
2. 恢复切换前的 GitLab Compose 和 `gitlab.rb` 配置。
3. 按原配置重建或启动 GitLab，使其重新直接占用 `80/443`。
4. 检查容器健康、内部服务、HTTPS 登录和仓库打开。
5. FRAME 保持内部运行或停止，但不对公网开放自定义端口。

入口回滚不恢复 GitLab 数据备份，因为端口迁移不修改 GitLab 仓库和数据库内容。只有确认发生数据损坏且获得单独授权时，才进入 GitLab 数据恢复流程。

### 7.3 FRAME 公网验收失败

保持 GitLab 经宿主机 Nginx 正常可用，移除或禁用 FRAME 的 Nginx server block，并恢复到最近一个已验证的 FRAME SHA。数据库迁移按既有生产运行手册规定处理，不执行临时手工回滚 SQL。

## 8. 安全要求

- Nginx 是唯一公网应用入口。
- `3000` 和 FRAME `5432` 必须从公网不可达。
- GitLab 内部端口必须绑定 `127.0.0.1`，不能绑定 `0.0.0.0`。
- Nginx 向 GitLab 和 FRAME 传递正确的 `Host`、客户端地址和 HTTPS 协议头。
- FRAME 启用生产认证、受信代理、安全 Cookie、精确来源限制和登录限流。
- GitLab、FRAME、PostgreSQL、OSS 和 Provider 密钥不得出现在命令回显、聊天记录、Git 提交或 Nginx 配置中。
- Docker 日志继续使用已经生效的轮转配置；不得撤销 GitLab `100m × 5` 的日志上限。

## 9. 验证与成功标准

入口迁移和 FRAME 发布只有在以下检查全部通过后才可记录为技术上线成功：

- GitLab 容器健康，`gitlab-ctl status` 的必要服务运行。
- 浏览器能够通过 `https://gitlab.heciai.net` 登录并打开 `image-generation` 项目。
- ECS 能从 GitLab 读取已批准的固定 commit SHA。
- `https://frame.heciai.net` 使用有效证书，HTTP 自动跳转 HTTPS。
- FRAME 健康检查、登录和用户工作空间隔离通过。
- 每名用户只看到自己的创建记录和生成历史；管理员权限按既有设计执行。
- FRAME PostgreSQL 数据目录持久化，Session 使用 PostgreSQL。
- 私有 OSS `heci-002` 的专用测试前缀读写验证通过，且不接触既有图片对象。
- 公网无法访问 GitLab 内部端口、`3000` 和 FRAME `5432`。
- GitLab 与 FRAME 的 Nginx 日志、Docker 日志轮转正常。
- 在 3 名初期用户规模下没有容器 OOM、持续 swap 抖动或不可接受的响应超时。
- FRAME 数据库备份成功并完成隔离恢复验证后，才进入试用观察期。

本地代码验证通过不等于真实上线完成。DNS、证书、ECS 构建、数据库迁移、OSS 专用前缀验证、备份恢复和试用观察必须记录真实证据，不能用先前的本地测试替代。
