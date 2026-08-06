# FRAME 与 GitLab 共享入口运维手册

仅当同一台 Ubuntu 24.04 ECS 上，`/srv/gitlab` 中的现有 GitLab 已占用公网 80/443，且 FRAME 安装在 `/srv/frame/app` 时，才使用本手册。此共存上线必须始终采用两阶段首次发布流程：`--prepare-first`、切换入口、再 `--resume-first`。不得改用独占主机的普通首次发布流程。

主机命令只能在已批准的 ECS 上运行。不得暴露或记录证书私钥、生产秘密、GitLab 凭据、公网 IP 或数据库内容。切换脚本只修改经过审核的入口配置；绝不恢复或删除 GitLab 数据、日志、仓库或数据库状态。

## 1. 前置条件与只读预检

先完成共享入口 bootstrap 和生产环境准备。Nginx 必须仍处于停止状态，GitLab 必须健康，`/srv/frame/app` 必须是干净且已批准的 checkout，GitLab 证书和密钥必须已经存在。预检前先把经过独立批准的候选版本安装到 root 所有的操作存储中；之后的每个 root 操作都只能通过该不可变 launcher snapshot 运行。以后如需重跑 bootstrap，必须使用 `sudo /usr/local/sbin/frame-operations bootstrap "<approved-full-sha>"`，不得省略 SHA 参数。预检只获取 `/run/lock` 下的临时锁，不会持久写入配置。它会检查 GitLab 健康状态、Docker Compose `!override` 渲染、证书有效期、证书与密钥是否对应（不会打印密钥材料），以及当前 Nginx 语法。

```sh
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo /usr/local/sbin/frame-operations install "$SHARED_INGRESS_CANDIDATE_SHA"
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch --preflight
sudo docker inspect gitlab --format '{{.State.Health.Status}}'
sudo systemctl is-active nginx || true
```

要求依次得到 `shared ingress preflight passed`、`healthy`，且 Nginx 不活动。任何结果不同都必须停止。

## 2. 准备尚未发布的首次 FRAME 版本

使用经过独立批准的完整小写提交 SHA。准备流程只从禁用 replacement object 的该提交 Git archive 构建，在 root 专属的 `/srv/frame/releases/build-evidence/<sha>` 中保留提交和 archive SHA-256，验证精确的应用和 PostgreSQL 容器，然后只停止尚未发布的应用。它不得发布 `/srv/frame/releases/state`。必须保留初始化后的 PostgreSQL 和已停止应用供 `--resume-first` 使用；本共存流程中绝不能退回普通首次发布命令。

```sh
FIRST_RELEASE_SHA='0123456789abcdef0123456789abcdef01234567'
if [[ ! "$FIRST_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  printf 'FIRST_RELEASE_SHA must be one approved full lowercase Git SHA\n' >&2
  exit 2
fi
sudo /usr/local/sbin/frame-operations release \
  --prepare-first "$FIRST_RELEASE_SHA"
sudo test ! -e /srv/frame/releases/state
sudo docker inspect --format '{{.State.Status}} {{ index .Config.Labels "org.opencontainers.image.revision" }}' frame-app
```

应用必须处于停止状态，其 revision 必须等于 `FIRST_RELEASE_SHA`，且 release state 仍不存在。

## 3. 切换共享入口

这是唯一会造成短暂 GitLab 停机的步骤，确认参数不可省略。脚本会先创建 `/srv/gitlab/admin-backups/<UTC-stamp>/shared-ingress`，记录每个受管文件，安装经审核的 loopback override 和 bootstrap 站点，验证 Nginx，然后停止 GitLab 并在 `127.0.0.1:8181` 上重建。成功后记录输出的精确回滚目录。如果停机后的任一检查失败，EXIT 处理器会停止 Nginx、恢复已记录文件、用原端口重建 GitLab 并等待其恢复健康。

```sh
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch \
  --apply --confirm-gitlab-downtime
```

只有命令退出码为零、GitLab 健康且输出给出确定的回滚目录时，才能继续。

## 4. 通过 webroot 申请两个公网证书

bootstrap 站点从 `/var/www/certbot` 提供 `/.well-known/acme-challenge/`。分别为两个精确域名申请证书。不得使用会改写 Nginx 配置的 Certbot 模式。Finalization 会安装经审核的 deploy hook 并自行执行续期证明；不要在 finalization 后另行运行续期命令。

```sh
CERTBOT_EMAIL='<approved-operations-email>'
sudo certbot certonly --webroot --webroot-path /var/www/certbot \
  --domain gitlab.heciai.net --non-interactive --agree-tos --email "$CERTBOT_EMAIL"
sudo certbot certonly --webroot --webroot-path /var/www/certbot \
  --domain frame.heciai.net --non-interactive --agree-tos --email "$CERTBOT_EMAIL"
```

任一证书申请失败都必须停止。

## 5. 用经审核的最终站点替换 bootstrap 站点

只有两个证书 lineage 均存在后才能 finalization。对每个域名，root 所有的 switch snapshot 都要求可信的 `cert.pem`、`chain.pem`、`fullchain.pem` 和 `privkey.pem` live 链接指向同一个编号 archive generation；renewal 文件中的四条路径必须一致，`[renewalparams]` 必须使用 `webroot` authenticator 和精确的 `/var/www/certbot`，且不得使用 Nginx installer。随后它会验证精确的 apply 候选版本和 staging manifest，安装已暂存的最终站点、共享 TLS 策略和 Certbot deploy hook，逐字节比较安装结果，移除临时 default-reject 链接，验证并 reload Nginx，再运行 `certbot renew --dry-run --run-deploy-hooks`。只有该集成门通过后才会打印成功并解除 rollback；任何失败都会自动恢复原 GitLab 入口。

```sh
INGRESS_BACKUP_DIRECTORY='/srv/gitlab/admin-backups/20260804T120000Z/shared-ingress'
if [[ ! "$INGRESS_BACKUP_DIRECTORY" =~ ^/srv/gitlab/admin-backups/[0-9]{8}T[0-9]{6}Z/shared-ingress$ ]]; then
  printf 'INGRESS_BACKUP_DIRECTORY must be the exact directory printed by apply\n' >&2
  exit 2
fi
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch \
  --finalize "$INGRESS_BACKUP_DIRECTORY"
```

## 6. 恢复同一个已准备版本

只能恢复步骤 2 中准备的同一 SHA。此恢复路径会验证已停止且未发布的容器和初始化后的 PostgreSQL，启动该精确应用，完成健康与基线备份检查，然后才发布 release state。

```sh
sudo /usr/local/sbin/frame-operations release \
  --resume-first "$FIRST_RELEASE_SHA"
```

## 7. 验证两个服务

必须确认 GitLab 只发布在 loopback、容器健康、Nginx 有效、公网 GitLab 登录页可访问，且 FRAME 健康信息对应精确版本。ECS 安全组必须继续关闭 3000、5432 和 8181。

```sh
sudo docker inspect gitlab --format '{{.State.Health.Status}}'
sudo docker inspect frame-app --format '{{.State.Health.Status}} {{ index .Config.Labels "org.opencontainers.image.revision" }}'
sudo docker compose -f /srv/gitlab/compose.yml \
  -f /srv/gitlab/compose.override.yml config --quiet
sudo docker port gitlab
sudo nginx -t
curl --fail --silent --show-error --location --max-time 10 \
  --output /dev/null https://gitlab.heciai.net/users/sign_in
curl --fail --silent --show-error --max-time 10 \
  https://frame.heciai.net/api/health
```

只记录不含秘密的健康、证书、精确 SHA、备份和回滚目录证据。

## 8. 回滚入口

只能使用 apply 成功时打印的精确绝对目录。不得缩写、使用 `..`、添加尾部斜杠或传入符号链接。rollback 会停止共享 Nginx，只恢复 manifest 记录的文件，用原端口重建 GitLab，并等待其健康；不会触碰 FRAME 或 GitLab 数据。如果 apply 已报告自动回滚成功，应先验证 GitLab 并调查，再决定是否需要手动回滚。

```sh
INGRESS_BACKUP_DIRECTORY='/srv/gitlab/admin-backups/20260804T120000Z/shared-ingress'
if [[ ! "$INGRESS_BACKUP_DIRECTORY" =~ ^/srv/gitlab/admin-backups/[0-9]{8}T[0-9]{6}Z/shared-ingress$ ]]; then
  printf 'INGRESS_BACKUP_DIRECTORY must be the exact directory printed by apply\n' >&2
  exit 2
fi
sudo /usr/local/sbin/frame-operations switch \
  --rollback "$INGRESS_BACKUP_DIRECTORY"
sudo docker inspect gitlab --format '{{.State.Health.Status}}'
```

回滚后，GitLab 必须通过原入口保持健康，Nginx 保持停止。除非再次完成经审核的共享入口切换，否则不要运行 `--resume-first`。
