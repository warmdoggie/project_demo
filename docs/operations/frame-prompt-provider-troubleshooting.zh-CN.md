# FRAME Prompt Provider 线上故障速查

本文档用于生产环境 Prompt 模型故障的快速定位。它只记录可复用的脱敏操作，不记录 API Key、ECS 地址、数据库备份对象 Key、校验和、用户素材或 Provider 原始响应。

## 持久化分层

| 内容 | 存放位置 | 保留策略 |
| --- | --- | --- |
| 已验证的错误签名、根因、修复和回归测试 | `.agents/skills/diagnosing-frame-errors/references/error-catalog.md` | Git 永久版本化 |
| 生产发布、环境修改、备份与回滚步骤 | `docs/operations/` | Git 永久版本化 |
| 单次线上失败的脱敏证据和关联 ID | PostgreSQL `errorEvents`、Prompt Execution/Stage 记录 | 线上滚动保留 90 天 |
| 密钥和生产配置值 | `/etc/frame/production.env` | 仅 ECS root 可读，`root:root 0600` |

处理顺序：先用页面上的错误码、Execution ID、Stage ID 查询线上证据，再到错误目录按错误签名检索；只有完成复现、根因证明和回归测试后，才新增或修改错误目录条目。

## 安全检查

在生产 ECS 的受保护 root 会话中执行，只输出允许公开的状态：

```sh
E=/etc/frame/production.env
test -f "$E"
test ! -L "$E"
test "$(readlink -f "$E")" = "$E"
test "$(stat -c '%U:%G %a' "$E")" = 'root:root 600'
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS https://frame.heciai.net/api/health
docker inspect --format='{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' frame-app
```

禁止执行 `cat /etc/frame/production.env`、`env` 或无过滤的 `docker inspect`。检查密钥时只判断是否存在，绝不输出值。

## `MODEL_NOT_AUTHORIZED` 或 DashScope 免费额度耗尽

典型现象：页面分析失败，Provider 消息提到免费额度、官方千问或 DashScope。

检查非敏感配置：

```sh
awk -F= '/^(VISUAL_ANALYZER|CREATIVE_PLANNER|COPY_AGENT)_(PROVIDER|MODEL)=/ { print }
          /^PROMPT_PROVIDER_APIMART_(BASE_URL|PATH)=/ { print }
          /^PROMPT_PROVIDER_APIMART_API_KEY=/ {
            print "PROMPT_PROVIDER_APIMART_API_KEY=" (length(substr($0,index($0,"=")+1)) ? "present" : "missing")
          }' /etc/frame/production.env
```

预期值：三个角色的 Provider 均为 `apimart`，模型均为 `qwen3.7-plus`，Base URL 为 `https://api.apimart.ai/v1`，Path 为 `/chat/completions`，Prompt Key 状态为 `present`。

如果生产配置仍为 `qwen` 或 DashScope，说明是环境漂移。使用 root-only 临时文件、变更前 `0600` 备份和原子 `mv` 修改 `/etc/frame/production.env`；密钥必须通过隐藏交互输入或批准的秘密来源注入，不能出现在聊天、Cloud Assistant 命令、Shell 历史或日志中。配置修改后必须通过已审核发布器激活精确 SHA，不能手工重启容器：

```sh
sudo /usr/local/sbin/frame-operations release <approved-full-sha>
```

## `INCOMPLETE_RESPONSE: Prompt copy response was incomplete`

典型现象：`POST /api/prompt-optimizations/:id/analyze` 返回 HTTP 503，Stage 为 `copy_suggestions`，Provider 已经是 APIMart，但响应在结构化 JSON 完成前终止。

先用页面上的 ID 查询脱敏日志：

```sh
docker logs --since 30m frame-app 2>&1 \
  | grep -E -C 4 '<execution-id>|<stage-id>|INCOMPLETE_RESPONSE' \
  | tail -n 120
```

再检查容器实际生效的非敏感预算：

```sh
docker exec frame-app sh -lc '
  printf "PROMPT_AGENT_TIMEOUT_MS=%s\n" "$PROMPT_AGENT_TIMEOUT_MS"
  printf "PROMPT_AGENT_MAX_TOKENS=%s\n" "$PROMPT_AGENT_MAX_TOKENS"
'
```

生产应与当前受审配置一致：

```text
PROMPT_AGENT_TIMEOUT_MS=300000
PROMPT_AGENT_MAX_TOKENS=4000
```

缺少这两个键时，Copy Agent 会回退到较小的本地默认预算，较多 claims 的结构化输出可能以非 `stop` 的 `finish_reason` 结束并被映射为 `INCOMPLETE_RESPONSE`。按上一节的原子流程补齐配置并通过精确 SHA 发布器生效。代码级根因、回归测试和历史修复以错误目录中的同名条目为准。

## 真实 Provider 验证与费用控制

每次真实验证必须先取得费用授权，并明确最大调用次数。一次调用结果不确定、终端断开或日志丢失时，不得自动重复请求；先查询脱敏错误事件、Prompt Execution/Stage 和 Provider Request ID 是否存在。只有能够证明请求未到达 Provider，或获得新的明确授权后，才能再次调用。

验证完成后记录以下非敏感证据：时间、精确发布 SHA、错误码、Execution ID、Stage ID、Provider/模型、请求次数、健康状态和验证结论。不要记录密钥、Provider 原始响应、用户素材、ECS 地址、备份对象 Key 或校验和。

## 文档维护

1. 新故障先记录为线上脱敏事件，不立即写成永久结论。
2. 证明可复现症状和根因，并建立先失败后通过的回归检查。
3. 搜索错误目录，优先合并到已有同签名条目，避免重复。
4. 配置或发布操作更新本文档；代码行为更新错误目录。
5. 提交前运行相关验证、`npm.cmd run encoding:check` 和 `git diff --check`。
