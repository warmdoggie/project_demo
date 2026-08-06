# Frame 生产迁移运行手册

> **共享主机警告：** 如果现有 GitLab 已占用 80/443，请改用 [FRAME 与 GitLab 共享入口运维手册](./frame-gitlab-cohost-runbook.zh-CN.md)，不要执行本手册的独占主机 Nginx 章节。该共存流程必须依次使用 `--prepare-first`、入口切换和 `--resume-first`。

本运行手册涵盖需要分别授权的旧图片迁移和工作空间所有权迁移。两种迁移都会保留记录 ID 和业务关系，且都不会删除本地文件、现有图片或 OSS 对象。

## 维护窗口开始前

1. 确认应用运行正常，并确认已配置的 PostgreSQL 和私有对象存储目标就是预期的生产资源。发布维护窗口公告；从执行下方停止命令开始，直到核对完成并以精确 SHA 重启应用之前，任何用户都不得写入数据。
2. 创建并验证 PostgreSQL 备份。继续之前，记录备份位置及其校验和。
3. 确认 `/srv/frame/backups/migrations/` 是真实存在且由管理员控制的目录。迁移程序会拒绝相对 checkpoint 路径或包含符号链接的 checkpoint 目录。
4. 在整个迁移和验证期间，保持旧上传目录不变。

## 进入维护状态并执行迁移

1. 分别设置经过独立批准的应用和运维完整小写 Git SHA，验证两者的格式，确认两个本地镜像标签均等于应用 SHA，然后只停止应用服务。PostgreSQL 必须保持健康。如果任一批准项、镜像、容器集合或数据库健康状态与预期不符，请勿继续。

   ```sh
   MIGRATION_SHA='<approved-full-sha>'
   FRAME_OPERATIONS_SHA='<approved-operations-full-sha>'
   if [[ ! "$MIGRATION_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'MIGRATION_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   if [[ ! "$FRAME_OPERATIONS_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'FRAME_OPERATIONS_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   sudo /usr/local/sbin/frame-operations install "$FRAME_OPERATIONS_SHA"
   FRAME_OPERATIONS_ROOT="/usr/local/lib/frame-operations/releases/$FRAME_OPERATIONS_SHA"
   if [[ "$(sudo realpath -e -- /usr/local/lib/frame-operations/current)" != "$FRAME_OPERATIONS_ROOT" ]]; then
     printf 'current operations snapshot must equal FRAME_OPERATIONS_SHA\n' >&2
     exit 2
   fi
   sudo /usr/bin/bash -c 'cd -- "$1" && sha256sum --check --strict manifest.sha256 >/dev/null' _ "$FRAME_OPERATIONS_ROOT"
   sudo docker image inspect frame-app:"$MIGRATION_SHA" \
     --format '{{ index .Config.Labels "org.opencontainers.image.revision" }} {{ index .Config.Labels "org.opencontainers.image.version" }}'
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame stop app
   sudo docker inspect --format '{{.State.Running}}' frame-app
   sudo docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-postgres
   ```

   第一行打印的两个镜像标签都必须等于 `MIGRATION_SHA`；应用运行状态必须为 `false`；PostgreSQL 健康状态必须为 `healthy`。停止应用是此次迁移的串行化边界：应用仍在接受业务流量时，绝不能运行任何一个一次性迁移命令。

2. 使用该精确镜像启动一次性容器，运行只读预检。Compose 会提供由 root 管理的生产环境，以及服务所需的私有数据库网络和出站网络；新增挂载会以只读方式暴露旧文件字节，并在迁移程序预期的容器路径中提供 checkpoint 目录。

   ```sh
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/app/server/storage/uploads:/app/server/storage/uploads:ro \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateLocalImagesToObjectStorage.js --dry-run
   ```

3. 将报告的记录数、计划对象数和现有对象数与数据库及上传文件清单进行核对。继续之前，解决每个文件缺失、图片无效、生成图片关系不明确和对象冲突问题。保持应用停止。
4. 使用同一个精确镜像执行 apply，并提供一个新的、在容器中可见的绝对 JSONL checkpoint 路径：

   ```sh
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/app/server/storage/uploads:/app/server/storage/uploads:ro \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateLocalImagesToObjectStorage.js \
     --apply --checkpoint /var/backups/frame/migrations/local-images-YYYYMMDD-HHMMSS.jsonl
   ```

5. 如果命令被中断，保持应用停止，并使用同一个 checkpoint 重新运行同一条 apply 命令。不要编辑已完成的 checkpoint 条目。命令会先验证现有对象的大小和 SHA-256，再复用该对象，并以幂等方式继续处理未完成的记录。

## 修改旧文件前的验证

1. 运行完整性查询，并将结果与 checkpoint 中的成功条目核对：

   ```sql
   SELECT collection,
          COUNT(*) FILTER (WHERE data->>'url' LIKE '/uploads/%' AND COALESCE(data->>'objectKey', '') = '') AS legacy_unmigrated,
          COUNT(*) FILTER (WHERE COALESCE(data->>'objectKey', '') <> '') AS object_backed
   FROM records
   WHERE collection IN ('referenceAssets', 'assets')
   GROUP BY collection
   ORDER BY collection;
   ```

2. 在应用保持停止的状态下，将成功的 checkpoint 条目与 PostgreSQL 和 OSS 进行核对。确认共享的参考记录/任务记录解析到相同的 bucket 和 ObjectKey，并确认生成对象的 key 仍保留 task/job/slot/version 路径。
3. 只有在 checkpoint、数据库和 OSS 核对通过后，才能重启经过批准的精确应用镜像，并要求其健康接口版本等于 `MIGRATION_SHA`：

   ```sh
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame up -d app
   ```

4. 在参考记录、任务源文件记录和生成记录中随机选择至少五张已迁移图片。通过应用打开图片，与旧文件比较，并记录抽样 ID 和结果。如果核对或重启失败，继续阻断业务流量；不要伪造 checkpoint、编辑发布状态或移动旧文件。

## 恢复窗口

只有在备份、数量核对、完整性查询和五张图片抽样全部通过后，才能把旧上传文件移动（而非删除）到 `/srv/frame/backups/legacy-uploads-<date>/`。该备份必须原样保留 30 天。

在 30 天窗口内，如果完整性检查或应用读取失败，请恢复数据库备份和旧上传文件。不要在本迁移命令中移除 Task 7 的旧文件读取兼容分支，也不要删除备份。30 天后若要移除，必须通过另一个单独批准的变更，并先创建新的已验证备份。

## 工作空间所有权迁移（需要单独授权）

这是与上述图片迁移分开的维护窗口。针对业务 PostgreSQL 执行真实 dry-run 或 apply，必须获得数据所有者对该具体步骤的明确授权；仓库验证不构成授权。迁移绝不会删除记录、本地图片、OSS 对象、ID、URL 或 ObjectKey。它只会把准确存在的用户 ID 分配给任务/参考根记录，或将无法匹配的根记录隔离为 `legacy-unowned`。

必须使用以下固定顺序：已批准的备份 -> 在 PostgreSQL 保持健康时停止应用 -> 使用精确 SHA 执行一次性 dry-run -> 核对 matched/quarantined/orphan 数量 -> 单独批准 apply，并把 checkpoint 写到 `/var/backups/frame/migrations` 下 -> 执行完整性查询 -> 在维护网络内执行 A/B/管理员访问探测 -> 重启同一 SHA。

1. 完成已批准的 PostgreSQL 备份，并独立记录其对象 key 和可信 SHA-256。分别设置经过独立批准的应用和运维 SHA，验证两者的格式，确认两个 OCI 标签都等于应用 SHA，然后只停止应用。除非两个批准项都是精确完整 SHA、`frame-app` 已停止且 `frame-postgres` 健康，否则不要继续。

   ```sh
   OWNERSHIP_SHA='<approved-full-sha>'
   FRAME_OPERATIONS_SHA='<approved-operations-full-sha>'
   if [[ ! "$OWNERSHIP_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'OWNERSHIP_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   if [[ ! "$FRAME_OPERATIONS_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'FRAME_OPERATIONS_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   sudo /usr/local/sbin/frame-operations install "$FRAME_OPERATIONS_SHA"
   FRAME_OPERATIONS_ROOT="/usr/local/lib/frame-operations/releases/$FRAME_OPERATIONS_SHA"
   if [[ "$(sudo realpath -e -- /usr/local/lib/frame-operations/current)" != "$FRAME_OPERATIONS_ROOT" ]]; then
     printf 'current operations snapshot must equal FRAME_OPERATIONS_SHA\n' >&2
     exit 2
   fi
   sudo /usr/bin/bash -c 'cd -- "$1" && sha256sum --check --strict manifest.sha256 >/dev/null' _ "$FRAME_OPERATIONS_ROOT"
   sudo docker image inspect frame-app:"$OWNERSHIP_SHA" \
     --format '{{ index .Config.Labels "org.opencontainers.image.revision" }} {{ index .Config.Labels "org.opencontainers.image.version" }}'
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame stop app
   sudo docker inspect --format '{{.State.Running}}' frame-app
   sudo docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-postgres
   ```

2. 获得真实 dry-run 授权后，从经过批准的精确镜像执行。保持应用停止。该命令会打印完整、确定性的条目列表和摘要，但不会写入数据库或 checkpoint。

   ```sh
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateWorkspaceOwnership.js --dry-run
   ```

3. 将每个 `matched`、`quarantined`、`unchanged`、`inherited`、`orphans` 和 `ownerChanges` 数量与已批准的数据库清单核对。只有精确的 `createdBy` 用户 ID 可以匹配；姓名和电子邮件地址必须继续隔离。apply 之前必须解决异常 owner 或 orphan，保持应用停止，并获取与同一备份及 SHA 绑定的单独 apply 授权。

4. 使用一个新的、在容器中可见的绝对 checkpoint 路径执行一次 apply。命令会以排他方式创建 checkpoint，并在执行单次 PostgreSQL 更新之前 fsync 所有计划条目。绝不能复用、编辑、替换 checkpoint 路径，也不能将其设为符号链接。

   ```sh
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateWorkspaceOwnership.js \
     --apply --checkpoint /var/backups/frame/migrations/workspace-ownership-YYYYMMDD-HHMMSS.jsonl
   ```

5. 核对 checkpoint 中计划条目和已提交条目，然后在应用保持停止时运行完整性查询。根记录总数必须等于 `owned + legacy_unowned`；每个有所有者的根记录都必须引用现有用户 ID；所有后代记录必须保留其原始 ID、task ID、URL 和 ObjectKey。

   ```sql
   SELECT collection,
          COUNT(*) AS root_total,
          COUNT(*) FILTER (WHERE NULLIF(data->>'ownerUserId', '') IS NOT NULL) AS owned,
          COUNT(*) FILTER (WHERE data->>'ownershipState' = 'legacy-unowned') AS legacy_unowned
   FROM records
   WHERE collection IN ('tasks', 'referenceAssets')
   GROUP BY collection
   ORDER BY collection;
   ```

6. 重新开放公网流量之前，使用同一个 `OWNERSHIP_SHA` 启动一个仅用于维护的一次性容器，绑定到 Nginx 不代理的另一个 loopback 端口，并执行已批准的 A/B/管理员探测。用户 A 不得列出、读取或写入 B 的数据；用户 B 不得列出、读取或写入 A 的数据；管理员必须能读取 A、B 和 `legacy-unowned` 数据，同时所有跨用户业务写入都必须返回 `READ_ONLY_ADMIN_ACCESS`，且不能产生数据库、对象存储或队列副作用。记录非敏感证据后删除该一次性容器。不要把测试密码、Cookie、公网 IP 或业务记录写入本仓库或 checkpoint。

7. 只有在备份、数量、checkpoint、完整性查询和维护探测全部核对一致后，才能重启同一个精确 SHA，并要求 loopback/公网健康接口标识与其一致。如果任何检查失败，继续阻断公网流量，并保留 PostgreSQL、图片、checkpoint、容器和日志供事故审查；不要使用新 checkpoint 再次运行 apply，也不要在未单独获批的情况下执行恢复。

   ```sh
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame up -d app
   ```

## 公网 Nginx 与 HTTPS 边界

本流程仅适用于 Ubuntu 24.04 的预发布或生产 ECS。不要在本仓库所在的 Windows 工作站上运行这些主机命令。已知地址 `172.26.52.217` 是 RFC1918 私网地址，不是 DNS 目标；在修改 DNS 前，必须立即从阿里云控制台获取 ECS 的**公网 IPv4 地址**，且不得将其写入仓库文件。

1. 在阿里云 DNS 中，创建或更新主机记录为 `frame` 的 `A` 记录，目标设为上一步确认的公网 IPv4。不要使用已知私网地址。等待以下命令只返回且准确返回该公网地址：

   ```sh
   dig +short frame.heciai.net
   ```

2. bootstrap 安装已批准的 root snapshot 后，启用其中仅 HTTP 的引导站点。它会保持 ACME 路径可访问，并有意不定义 TLS 监听器，因此 `nginx -t` 不会因证书尚不存在而失败。不要从 checkout 字节重新创建该文件。

   ```sh
   sudo install -d -m 0755 /var/www/certbot
   sudo test -f /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf
   sudo ln -sfn /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

3. 只有在 DNS 已解析到确认的公网地址，且引导站点正在通过 80 端口提供服务后，才能申请证书：

   ```sh
   sudo certbot --nginx -d frame.heciai.net
   sudo certbot renew --dry-run
   ```

   确认 `/etc/letsencrypt/live/frame.heciai.net/fullchain.pem`、`/etc/letsencrypt/live/frame.heciai.net/privkey.pem` 和已批准的 `/etc/nginx/snippets/frame-shared-tls.conf` 均已存在。最终 vhost 不依赖 Certbot 生成的 options 或 DH 参数 helper。Certbot 可能会修改引导站点；该站点只是临时站点，最终站点启用后绝不能继续启用它。

4. 只有在证书申请和续期 dry-run 成功后，才能启用最终站点。最终文件使用 Ubuntu 24.04 Nginx 支持的 `listen 443 ssl http2` 形式。Debian/Ubuntu 会从 Nginx 的 `http {}` 上下文包含 `sites-enabled/*`，因此该文件顶层的 `limit_req_zone` 有效；不要把该指令移入任一 `server {}` 块。

   ```sh
   sudo test -f /etc/nginx/sites-available/frame.heciai.net.conf
   sudo test -f /etc/nginx/snippets/frame-shared-tls.conf
   sudo rm -f /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
   sudo ln -sfn /etc/nginx/sites-available/frame.heciai.net.conf /etc/nginx/sites-enabled/frame.heciai.net.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

5. 验证除 `/.well-known/acme-challenge/` 外的 HTTP 请求都会重定向，HTTPS 能提供应用，并且 `/api/auth/login` 受到速率限制。最终 Nginx 配置只代理到 `127.0.0.1:3000`；Compose 会把该端口绑定到 loopback，且不会发布 PostgreSQL。ECS 安全组对公网只能开放 80 和 443（SSH 仅允许经过批准的管理员地址）；不得开放 3000 或 5432。关闭 Helmet 的上游 HSTS 副本后，由 Nginx 单独负责 HSTS 响应头；Helmet 继续管理其他应用安全响应头。当前应用没有 WebSocket 端点，因此未配置 WebSocket 升级指令。

## 备份和健康检查失败通知

启用任一定时器之前，必须把 root 所有的生产环境限制在部署 checkout 之外，并验证每一层路径。应用目录不得允许组用户或其他用户写入，环境文件只能由 root 读取：

```sh
sudo /usr/bin/bash -Eeuo pipefail -c '
  test ! -L /srv/frame
  test ! -L /srv/frame/app
  test ! -L /etc/frame
  test -d /etc/frame
  test "$(realpath -e -- /etc/frame)" = /etc/frame
  test ! -L /etc/frame/production.env
  test -f /etc/frame/production.env
  test "$(stat -c "%U:%G %a" /srv/frame)" = "root:root 755"
  test "$(stat -c "%U:%G %a" /srv/frame/app)" = "frame-deploy:frame-deploy 750"
  test "$(stat -c "%u:%g:%a" /etc/frame)" = "0:0:700"
  test "$(stat -c "%u:%g:%a" /etc/frame/production.env)" = "0:0:600"
  namei -l /etc/frame/production.env
'
```

`stat` 的结果必须准确为 `root:root 600 /etc/frame/production.env`。检查 `namei` 输出，并要求 `/etc/frame` 始终为 `root:root 700`。非登录账户 `frame-deploy` 只拥有代码 checkout，以便运行 Git；它没有 sudo、Docker 组、读取秘密或访问云密钥的权限。绝不能把秘密副本放回 `/srv/frame/app`。

在 ECS 本地、Git checkout 外部安装 root 所有的通知 hook；不要把公司的 webhook 值或已安装的 hook 添加到仓库。将 `OPS_ALERT_WEBHOOK_URL=<company-configured-HTTPS-webhook>` 写入 root 所有的 `/etc/frame/production.env`。systemd 服务只会传递固定的服务名和简短的允许列表摘要。hook 会添加主机名和时间戳，但不会发送命令输出、对象 key、URL、凭据、环境值或备份内容。bootstrap 的所有权修复范围仅限于 `/srv/frame/app`，因此重新运行时不会改变该 hook 的 root 所有权，也不会弄脏发布仓库的 Git 状态。

```sh
sudo install -o root -g root -m 0700 /dev/stdin /usr/local/sbin/frame-notify-ops <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail

service="${1:-}"
summary="${2:-}"
if [[ ! "$service" =~ ^[A-Za-z0-9._-]{1,64}$ || ! "$summary" =~ ^[A-Za-z0-9._\ -]{1,160}$ ]]; then
  exit 2
fi
if [[ ! "${OPS_ALERT_WEBHOOK_URL:-}" =~ ^https://[A-Za-z0-9._~:/?\&=%+-]+$ ]]; then
  exit 2
fi

hostname="$(hostname --fqdn)"
if [[ ! "$hostname" =~ ^[A-Za-z0-9.-]{1,253}$ ]]; then
  exit 2
fi
timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
payload="$(printf '{"hostname":"%s","service":"%s","timestamp":"%s","error_summary":"%s"}' "$hostname" "$service" "$timestamp" "$summary")"
printf 'url = "%s"\n' "$OPS_ALERT_WEBHOOK_URL" \
  | curl --config - --fail --silent --show-error --max-time 10 --output /dev/null \
      --header 'Content-Type: application/json' --data-binary "$payload"
EOF
```

由 root 运维 launcher 安装已批准 snapshot 中的运维文件后，对已安装的全部四个单元运行 `systemd-analyze verify`，并确认两个定时器仍处于禁用状态。不得从部署 checkout 复制单元或 logrotate 文件。只有在后续验收关卡中完成发布及备份/恢复证据后，才能启用定时器。

每次成功备份都会把可信 SHA-256 记录到 root 所有的 `/srv/frame/backups/last-success.json`，以及 `/srv/frame/backups/verified/*.sql.gz.sha256` 下对应的文件中。如果该标记超过 36 小时，或其时间比当前时间晚五分钟以上，健康检查就会失败；五分钟仅用于容忍时钟偏差，绝不会延长备份有效期。开始恢复演练前，在运维证据中记录该校验和及对象 key。执行恢复时，必须提供独立记录的校验和；绝不能从刚下载的对象重新计算“预期值”：

```sh
sudo /usr/local/sbin/frame-operations restore \
  frame/backups/postgres/YYYY/MM/YYYY-MM-DD-HHmmss.sql.gz \
  0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --confirm-drop
```

不要针对 `frame` 执行恢复。恢复演练会把一个明确批准的备份 key 下载到 `/srv/frame/backups/restore/`，发布结果前要求提供可信的 64 字符校验和，拒绝危险的客户端 psql 元命令，并且只使用固定的 `frame_restore_runner` 角色进行恢复；该角色具有 `NOSUPERUSER`、`NOCREATEDB`、`NOCREATEROLE` 和 `NOINHERIT` 属性。该角色只拥有字面量数据库 `frame_restore_drill`，且不会获得生产数据库对象权限。演练会验证记录数为正，并且至少存在一个活跃管理员，然后才写入 `last-success.json`。默认情况下，它会保留演练数据库，供管理员单独审查和清理。对于已批准的无人值守演练，在开始时传入 `--confirm-drop`，这样可以在新演练前安全清理同名字面量演练数据库，并在成功后删除演练数据库和角色，再发布成功状态；失败的演练会保留其数据库、角色和已下载证据。

## 生产环境初始化和发布检查清单

以下检查是单台 Ubuntu 24.04 ECS 部署的强制要求。主机命令只能在该 ECS 上运行，绝不能在开发工作站运行。不得把 ECS 公网 IP、GitLab 凭据、生产秘密、webhook URL 和 RAM 凭据写入本仓库或 shell 记录。ECS 必须使用附加的 RAM 实例角色；不要为浏览器、仓库或本次部署创建 AccessKey。

### 1. 验证阿里云边界

bootstrap 前，为每一项记录控制台截图或导出的策略证据：

1. 在 ECS 控制台记录实例当前的公网 IPv4 地址。在安全组中，允许公网访问 TCP 80 和 443，只允许经过批准的公司或管理员固定 IP CIDR 访问 TCP 22，并确认不存在 3000 或 5432 的入站规则。如果启用了 IPv6，也必须应用相同的 80/443 和固定来源 SSH 策略。主机 bootstrap 不会修改 UFW、iptables、安全组或任何端口规则。
2. 在阿里云 DNS 中，确认 `A` 记录的主机记录准确为 `frame`，目标是已记录的 ECS 公网 IPv4 地址。确认 `dig +short frame.heciai.net` 返回同一地址；绝不能提交该地址。
3. 在 OSS 中，确认 bucket `heci-002` 为私有，且已启用“阻止公共访问”。默认服务端加密必须为 `AES256`，并且必须启用版本控制。生命周期规则必须在 7 天后过期 `frame/tmp/` 下的当前对象，在 30 天后过期 `frame/backups/` 下的当前备份对象，并在 30 天后过期 `frame/` 下的非当前版本。唯一的生产 CORS 源是 `https://frame.heciai.net`；方法必须准确为 `GET` 和 `HEAD`，不得允许凭据或通配符源。
4. 确认附加的 RAM 实例角色遵循最小权限。对象操作 `oss:GetObject`、`oss:PutObject` 和 `oss:DeleteObject` 只能作用于 `acs:oss:*:*:heci-002/frame/*`。bucket 列表权限仅限对 `acs:oss:*:*:heci-002` 执行 `oss:ListObjects`，并使用限制为 `frame/*` 的 `oss:Prefix` 条件；对象元数据/HEAD 由同一前缀范围内的读取权限覆盖。不得拥有此 bucket 和前缀之外的权限，也不得存在用户 AccessKey。

如果任何控制台状态不一致，请立即停止。修正安全组、DNS、OSS 和 RAM 需要遵循阿里云的正常审批流程；仓库脚本不会执行这些修改。

### 2. 初始化 Ubuntu 24.04

运行 bootstrap 前，必须通过组织的凭据托管配置流程，以 root 身份把已批准的私有 GitLab checkout 放到 `/srv/frame/app`。这是唯一允许从 checkout 初次调用脚本的例外：checkout 目录和 bootstrap 解释器输入必须仍由 root 所有且不可写，并且精确、干净的 HEAD 必须等于独立批准证据。不要把个人 token 放入 clone URL、脚本、环境文件或 shell 历史。然后运行：

```sh
BOOTSTRAP_SHA='0123456789abcdef0123456789abcdef01234567'
if [[ ! "$BOOTSTRAP_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  printf 'BOOTSTRAP_SHA must be one approved full lowercase Git SHA\n' >&2
  exit 2
fi
sudo env BOOTSTRAP_SHA="$BOOTSTRAP_SHA" /usr/bin/bash -Eeuo pipefail -c '
  checkout_mode="$(stat -c "%U:%G %a" /srv/frame/app)"
  script_mode="$(stat -c "%U:%G %a" /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh)"
  head="$(git --no-replace-objects -C /srv/frame/app rev-parse "HEAD^{commit}")"
  dirty="$(git --no-replace-objects -C /srv/frame/app --no-optional-locks status --porcelain --untracked-files=normal)"
  test "$checkout_mode" = "root:root 750"
  test "$script_mode" = "root:root 755"
  test "$head" = "$BOOTSTRAP_SHA"
  test -z "$dirty"
  FRAME_OPERATIONS_CANDIDATE_SHA="$BOOTSTRAP_SHA" /usr/bin/bash /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh
'
sudo stat -c '%U:%G %a %n' /etc/frame/production.env
sudo namei -l /etc/frame/production.env
```

预期的 `stat` 结果必须准确为 `root:root 600 /etc/frame/production.env`。bootstrap 会在把 checkout 交给 `frame-deploy` 前安装 `/usr/local/sbin/frame-operations` 及其已批准的不可变 snapshot；之后的 root 操作必须使用该 launcher。如果需要在这次唯一允许的 checkout 调用后重跑 bootstrap，必须重新验证同一批准边界并运行 `sudo /usr/local/sbin/frame-operations bootstrap "$BOOTSTRAP_SHA"`；不得省略完整 SHA。有效的旧 `/srv/frame/app/production.env` 只迁移一次，歧义或不安全的旧状态会失败关闭。证书存在前，bootstrap 会启用仅 HTTP 的 ACME 引导站点。Frame 定时器在验收前保持禁用。

只能在受保护的 root 会话中编辑 `/etc/frame/production.env`。填写 `deploy/env/production.env.example` 中的每个值，并设置唯一的初始 `DEFAULT_ADMIN_EMAIL`、`DEFAULT_ADMIN_NAME` 和 `DEFAULT_ADMIN_PASSWORD`。使用经过批准的秘密来源，不要把值粘贴到工单或证据中。编辑后，重新执行上述所有权和父目录检查。确认 `sudo -u frame-deploy git --no-replace-objects -C /srv/frame/app --no-optional-locks status --short` 无输出。已批准的后续发布仍通过 `frame-deploy` fetch，因此需要组织的命令范围、非持久化私有 Git 凭据流程；绝不能持久保存 token，也不能授予 Docker 或广泛 sudo 权限。

首次发布前，完成前面的**公网 Nginx 与 HTTPS 边界**流程：DNS 必须匹配，Certbot 必须成功，`certbot renew --dry-run` 必须通过；只有这样，最终 Nginx 站点才能替换 HTTP 引导站点。在目标主机上验证已安装单元，但暂时不要启用：

```sh
sudo systemd-analyze verify /etc/systemd/system/frame-backup.service /etc/systemd/system/frame-backup.timer /etc/systemd/system/frame-health.service /etc/systemd/system/frame-health.timer
sudo nginx -t
sudo logrotate --debug /etc/logrotate.d/frame-nginx
```

`systemd-analyze` 是目标主机检查；不要把开发工作站的结果当作证据。

### 3. 发布精确 ref

批准对象只能是一个精确 Git tag 及其独立记录的完整 SHA，或者一个完整、全小写、40 字符的 commit SHA。绝不能使用 `latest`、分支名、命令选项或 shell 语法。对于 tag，在 checkout、备份或构建之前，fetch 得到的提交必须等于 `APPROVED_RELEASE_SHA`。脚本会以 `frame-deploy` 身份运行 Git。现有安装会在构建或替换服务之前完成一次已验证备份。只有在不存在权威状态、`/srv/frame/postgres` 可证明为空且两个生产容器均不存在时，首次发布路径才会先构建/启动；健康检查通过后、发布状态前，必须立即完成一次已验证的基线备份。

```sh
sudo env APPROVED_RELEASE_SHA=0123456789abcdef0123456789abcdef01234567 /usr/local/sbin/frame-operations release v1.2.3
```

上面的环境 SHA 是批准证据，不是在 fetch 后推导出的值。对于 commit 批准，省略 `APPROVED_RELEASE_SHA`，并把完整 SHA 作为唯一参数传入。发布只从 root 专属、已验证且禁用 replacement object 的批准提交 Git archive 构建，绝不从可变 checkout 字节构建。保存解析后的 SHA、root 专属 `/srv/frame/releases/build-evidence/<sha>` 中匹配的 `commit` 和 archive SHA-256、备份对象 key 和可信 SHA-256、健康证据，以及 root 所有且权限为 600 的 `/srv/frame/releases/state` 中两行内容（先是 `current`，然后是可选的 `previous`）。只有 archive context 镜像构建成功后，证据文件才会原子发布。状态文件是唯一权威状态，并且只会在所需健康检查和备份成功后通过一次原子 rename 发布。首次发布的基线备份或状态发布失败时，会停止尚未发布的应用，恢复原 APP_VERSION，保留 PostgreSQL 和停止在精确版本的应用容器，并且不留下状态文件；现有发布失败时，会保留之前状态并恢复已记录的应用，否则明确停止应用。所有路径都不会执行数据库恢复。

当 `/srv/frame/releases/state` 不存在时，使用以下决策树；绝不能手工创建或编辑发布状态，也绝不能删除已初始化的 PostgreSQL 来强行进入正常首次发布路径：

1. 如果 `/srv/frame/postgres` 可证明为空，且两个生产容器都不存在，运行上面的正常精确 ref 发布命令。
2. 如果 PostgreSQL 的 `PG_VERSION` 准确为 `16`，唯一的 `frame-*` 容器是 `frame-app` 和 `frame-postgres`，已停止应用容器的两个 OCI 标签都等于已批准但尚未发布的 SHA，并且 checkout 干净且位于同一个 SHA，可以安全恢复：

   ```sh
   sudo /usr/local/sbin/frame-operations release \
     --resume-first 0123456789abcdef0123456789abcdef01234567
   ```

   恢复过程不会 fetch、checkout、构建、恢复或删除数据。它会启动该精确镜像，要求 loopback/公网健康接口标识一致，重新运行已验证的基线备份，并原子发布状态。如果健康检查、备份或状态发布再次失败，应用会停止，并仍可使用同一个精确恢复命令重试。
3. 如果两种状态都不完全匹配，请停止。保留 PostgreSQL、容器、镜像、环境和日志供事故审查；不要临时编造状态，也不要删除数据。

本仓库的发布路径不包含通用生产 schema 迁移命令。发布中包含的数据库变更必须是增量式的，并向后兼容上一版应用镜像。破坏性迁移、数据库回滚或恢复必须使用独立变更窗口，获得数据所有者明确授权，并具有已验证备份；绝不能从应用回滚授权推导出数据库操作授权。

### 4. 首次发布验收和开放

邀请用户前：

1. 使用受保护的 `DEFAULT_ADMIN_*` 值创建的初始管理员登录。立即通过已批准的管理员流程轮换临时密码，验证旧密码不再有效，并从运维会话中移除所有临时秘密副本。
2. 通过应用上传一张测试图片。记录其非敏感 ObjectKey，确认对象位于 `heci-002/frame/` 下，通过应用重新读取，并验证应用返回短时重定向或签名读取，同时 OSS 直接匿名访问仍被拒绝。通过应用删除测试图片，并确认该 ObjectKey 不再可读。
3. 运行并验证一次备份，记录其对象 key 和独立记录的校验和：

   ```sh
   sudo /usr/local/sbin/frame-operations backup
   ```

4. 使用该明确对象 key 和可信校验和，按照**备份和健康检查失败通知**中的命令完成一次恢复演练。检查恢复后的记录数及活跃管理员证据。本演练严禁恢复生产数据库。
5. 只有发布、对象、备份和恢复证据全部通过后，才能启用定时器并检查它们的下次运行时间：

   ```sh
   sudo systemctl enable --now frame-backup.timer frame-health.timer
   sudo systemctl list-timers frame-backup.timer frame-health.timer
   ```

按门逐步开放：先只开放管理员；然后开放一名设计师和一名审核员，运行 2–3 天；最后最多开放十个账户。每个门都要检查健康状态、身份认证、对象读/写/删、备份新鲜度、磁盘、证书和运维人员反馈。出现任何无法解释的失败时，停止扩大开放范围。

### 5. 只回滚应用镜像

选择一个本地已存在、名为 `frame-app:<sha>` 的完整 SHA。回滚过程会验证两个 OCI 标签，不会 fetch、构建或执行数据库恢复；它会将 Compose 切换到该本地镜像，重新运行健康检查，并且只在成功后原子发布唯一状态文件。激活、恢复或状态发布失败时，会把 APP_VERSION 恢复为已记录值/原始值；如果无法证明恢复成功，脚本会停止应用并返回明确错误，不改变权威状态：

```sh
sudo /usr/local/sbin/frame-operations release --rollback 0123456789abcdef0123456789abcdef01234567
```

如果事故需要恢复数据库，请在隔离流量后停止，并取得单独的数据所有者授权。选择一个明确的已验证备份 key 及其独立记录的 SHA-256，记录预期的数据丢失窗口，并把恢复流程作为单独变更执行。绝不能把数据库恢复授权与应用回滚命令合并。
