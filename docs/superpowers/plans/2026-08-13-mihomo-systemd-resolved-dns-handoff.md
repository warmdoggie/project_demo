# Mihomo 与 systemd-resolved DNS 接管 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让生产 Ubuntu 24.04 的 `systemd-resolved` 稳定把 DNS 查询交给 Mihomo 的环回 DNS 监听，使 APIMart 获得 fake-IP 并通过既有 `APIMart Stable` 路由完成主机及容器 TLS。

**Architecture:** Stage B 在 Mihomo 配置中新增固定的 `127.0.0.1:1053` DNS 监听，并通过 root-owned `systemd-resolved` drop-in 将主机 DNS 转发到该监听。Stage B 先保存 resolved 基线、启动 watchdog 和 Mihomo，确认监听后再应用 drop-in；验收失败或 watchdog 触发时恢复原 drop-in、重启 resolved、停止 Mihomo，并核对业务健康。

**Tech Stack:** Bash, Mihomo v1.19.29 YAML, systemd/systemd-resolved, Node.js `assert` artifact verifier, Git Bash fixture tests, Docker health probes, OpenSSL TLS probes.

## Global Constraints

- Mihomo DNS 只监听 `127.0.0.1:1053`，不得监听公网、VPC 或 Docker 网桥地址。
- 不修改 `/etc/resolv.conf`，只管理 `/etc/systemd/resolved.conf.d/frame-mihomo.conf`。
- 只允许重启 `mihomo.service` 与 `systemd-resolved.service`；不得重启 Docker、FRAME、PostgreSQL、GitLab、Nginx 或 SSH。
- APIMart 继续使用 fake-IP 和 `APIMart Stable`；DashScope/Qwen、OSS、GitLab、Docker 及普通流量继续 `DIRECT`。
- 失败必须恢复原 resolved drop-in（不存在则删除本次文件），刷新 resolved 缓存并停止 Mihomo。
- 不设置 `APIMART_PROXY_URL`，不执行模型推理或任何 APIMart 付费请求。
- 所有生产执行必须走已验证的不可变 operations snapshot；不得从 mutable checkout 直接执行部署脚本。
- Git push、root snapshot install、exact-SHA release 和生产 Stage B 执行分别受独立授权门槛约束。

---

## File Structure

- Modify: `deploy/mihomo/config.stage-b.yaml` — 增加固定环回 DNS 监听，保留既有路由策略。
- Create: `deploy/systemd/resolved-frame-mihomo.conf` — 唯一负责把 resolved 上游指向 `127.0.0.1:1053`。
- Modify: `deploy/scripts/mihomo-stage-b.sh` — 保存 resolved 基线、安装 drop-in、按顺序切换 DNS、验收并发布证据。
- Modify: `deploy/scripts/frame-mihomo-rollback.sh` — 恢复 resolved 基线并停止 Stage B。
- Modify: `deploy/scripts/frame-operations.sh` — 将 resolved drop-in 纳入不可变 snapshot manifest。
- Modify: `server/scripts/verifyMihomoStageBArtifacts.js` — 静态约束与 Bash fixture 回归测试。
- Modify: `.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md` — 记录已确认的 resolved stub 绕过根因和恢复路径。
- Modify: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md` — 仅在生产验收后更新当前结果与证据类别。

### Task 1: 锁定 DNS 接管静态契约

**Files:**
- Test: `server/scripts/verifyMihomoStageBArtifacts.js`
- Modify: `deploy/mihomo/config.stage-b.yaml`
- Create: `deploy/systemd/resolved-frame-mihomo.conf`
- Modify: `deploy/scripts/frame-operations.sh`

**Interfaces:**
- Produces: Mihomo `dns.listen = 127.0.0.1:1053`；systemd resolved drop-in `[Resolve] DNS=127.0.0.1:1053`；snapshot asset `deploy/systemd/resolved-frame-mihomo.conf`。
- Consumes: 现有 Stage B fake-IP、规则顺序和 operations manifest 列表。

- [ ] **Step 1: 在 verifier 中写静态失败断言**

在 `verifyConfig()` 中将原来的“不得有 DNS listen”断言替换为：

```js
assert.match(source, /^\s+listen:\s+127\.0\.0\.1:1053$/m,
  "Stage B DNS must listen only on the fixed loopback endpoint");
assert.equal((source.match(/^\s+listen:/gm) || []).length, 1,
  "Stage B must define exactly one DNS listener");
assert.doesNotMatch(source, /^\s+listen:\s+(?:0\.0\.0\.0|\[?::\]?|10\.|172\.|192\.168\.)/m,
  "Stage B DNS must not listen on public, VPC, or wildcard addresses");
```

新增 `verifyResolvedDropIn()`：

```js
function verifyResolvedDropIn() {
  const source = readRequired("deploy/systemd/resolved-frame-mihomo.conf");
  assert.equal(source, "[Resolve]\nDNS=127.0.0.1:1053\nDomains=~.\nDNSStubListener=yes\n");
}
```

在 `verifyOperationsDispatch()` 的 asset 数组中加入：

```js
"deploy/systemd/resolved-frame-mihomo.conf"
```

并把 `verifyResolvedDropIn` 加入 `main()`。

- [ ] **Step 2: 运行测试并确认 RED**

Run: `npm.cmd run verify:mihomo-stage-b-artifacts`

Expected: FAIL，指出 `config.stage-b.yaml` 缺少 `127.0.0.1:1053` listener 或 drop-in 文件不存在。

- [ ] **Step 3: 实现最小静态配置**

在 `deploy/mihomo/config.stage-b.yaml` 的 `dns:` 下新增：

```yaml
  listen: 127.0.0.1:1053
```

创建 `deploy/systemd/resolved-frame-mihomo.conf`：

```ini
[Resolve]
DNS=127.0.0.1:1053
Domains=~.
DNSStubListener=yes
```

在 `deploy/scripts/frame-operations.sh` 的 snapshot asset 列表加入该文件。

- [ ] **Step 4: 运行测试并确认 GREEN**

Run: `npm.cmd run verify:mihomo-stage-b-artifacts`

Expected: PASS，JSON 输出包含 `ok: true`，且检查数增加到 6。

- [ ] **Step 5: 提交静态契约**

```powershell
git add deploy/mihomo/config.stage-b.yaml deploy/systemd/resolved-frame-mihomo.conf deploy/scripts/frame-operations.sh server/scripts/verifyMihomoStageBArtifacts.js
git commit -m "feat: define mihomo resolved dns handoff"
```

### Task 2: 测试并实现 Stage B resolved 切换顺序

**Files:**
- Test: `server/scripts/verifyMihomoStageBArtifacts.js`
- Modify: `deploy/scripts/mihomo-stage-b.sh`

**Interfaces:**
- Consumes: snapshot asset `deploy/systemd/resolved-frame-mihomo.conf`；固定目标 `/etc/systemd/resolved.conf.d/frame-mihomo.conf`。
- Produces: `capture_resolved_baseline()`, `install_resolved_handoff()`, `activate_resolved_handoff()`, `verify_resolved_handoff()` Bash functions；root-only baseline `/srv/frame/releases/mihomo-routing/stage-b/resolved-baseline`。

- [ ] **Step 1: 写失败的脚本顺序与安全断言**

在 `verifyScripts()` 中增加：

```js
requireOrdered(stageB, [
  "capture_resolved_baseline",
  "arm_watchdog",
  "apply_stage_b",
  "verify_mihomo_dns_listener",
  "activate_resolved_handoff",
  "verify_resolved_handoff",
  "verify_stage_b",
  "disarm_watchdog"
], "Stage B must switch resolved only after the Mihomo DNS listener is ready");
assert.match(stageB, /systemctl restart systemd-resolved\.service/);
assert.match(stageB, /resolvectl flush-caches/);
assert.match(stageB, /127\.0\.0\.1:1053/);
assert.doesNotMatch(stageB, /(?:rm|mv|ln|install)[^\n]*\/etc\/resolv\.conf/);
assert.doesNotMatch(stageB, /systemctl\s+(?:restart|stop)\s+(?:docker|gitlab|nginx|postgres|frame)/);
```

扩展 `CURRENT_STAGE` 白名单和断言，加入 `resolved-baseline`、`resolved-install`、`mihomo-dns-listener`、`resolved-activate`、`resolved-verify`。

- [ ] **Step 2: 运行测试并确认 RED**

Run: `npm.cmd run verify:mihomo-stage-b-artifacts`

Expected: FAIL，指出缺少 `capture_resolved_baseline` 或顺序不正确。

- [ ] **Step 3: 实现 resolved 基线、安装和启用**

在 Stage B 脚本新增常量：

```bash
RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d
RESOLVED_DROPIN_PATH=$RESOLVED_DROPIN_DIRECTORY/frame-mihomo.conf
RESOLVED_BASELINE_DIRECTORY=$EVIDENCE_DIRECTORY/resolved-baseline
```

实现：

```bash
capture_resolved_baseline() {
  install -d -o root -g root -m 0700 "$RESOLVED_BASELINE_DIRECTORY" || return 1
  if [[ -e "$RESOLVED_DROPIN_PATH" || -L "$RESOLVED_DROPIN_PATH" ]]; then
    require_root_regular "$RESOLVED_DROPIN_PATH" 644 || return 1
    atomic_install "$RESOLVED_DROPIN_PATH" "$RESOLVED_BASELINE_DIRECTORY/original.conf" 0600 || return 1
    printf 'present\n' > "$RESOLVED_BASELINE_DIRECTORY/state"
  else
    printf 'absent\n' > "$RESOLVED_BASELINE_DIRECTORY/state"
  fi
  chown root:root "$RESOLVED_BASELINE_DIRECTORY/state" && chmod 0600 "$RESOLVED_BASELINE_DIRECTORY/state"
  [[ -L /etc/resolv.conf ]] || return 1
  readlink -f /etc/resolv.conf | sha256sum | awk '{print $1}' > "$RESOLVED_BASELINE_DIRECTORY/resolv-link.sha256"
  chown root:root "$RESOLVED_BASELINE_DIRECTORY/resolv-link.sha256" && chmod 0600 "$RESOLVED_BASELINE_DIRECTORY/resolv-link.sha256"
}

install_resolved_handoff() {
  install -d -o root -g root -m 0755 "$RESOLVED_DROPIN_DIRECTORY" || return 1
  atomic_install "$SNAPSHOT/deploy/systemd/resolved-frame-mihomo.conf" "$RESOLVED_DROPIN_PATH" 0644
}

verify_mihomo_dns_listener() {
  ss -H -lunp | awk '$5 == "127.0.0.1:1053" && /mihomo/ { count += 1 } END { exit count == 1 ? 0 : 1 }'
}

activate_resolved_handoff() {
  systemctl restart systemd-resolved.service &&
    systemctl is-active --quiet systemd-resolved.service &&
    resolvectl flush-caches
}

verify_resolved_handoff() {
  local address
  address="$(getent ahostsv4 api.apimart.ai 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$address" == 198.18.* || "$address" == 198.19.* ]]
}
```

把这些函数插入 `main()` 的既定顺序，并将 drop-in 加入 snapshot 必需文件列表。

- [ ] **Step 4: 运行测试并确认 GREEN**

Run: `npm.cmd run verify:mihomo-stage-b-artifacts`

Expected: PASS。

- [ ] **Step 5: 提交 Stage B 切换逻辑**

```powershell
git add deploy/scripts/mihomo-stage-b.sh server/scripts/verifyMihomoStageBArtifacts.js
git commit -m "feat: hand resolved dns to mihomo"
```

### Task 3: 用 fixture 锁定 resolved 回滚

**Files:**
- Test: `server/scripts/verifyMihomoStageBArtifacts.js`
- Modify: `deploy/scripts/frame-mihomo-rollback.sh`
- Modify: `deploy/scripts/mihomo-stage-b.sh`

**Interfaces:**
- Consumes: `resolved-baseline/state` 的精确值 `present` 或 `absent`；可选 `resolved-baseline/original.conf`。
- Produces: `restore_resolved_baseline()`；回滚后 resolved 活跃、缓存刷新、Mihomo 停止且 `/etc/resolv.conf` 链接摘要不变。

- [ ] **Step 1: 建立两种基线的失败 fixture**

在 verifier 中加入 `verifyResolvedRollbackFixtures()`，为 Stage B/rollback 脚本创建隔离 root 和 `systemctl`、`resolvectl`、`ss`、`ip` shim。分别运行：

```js
for (const baseline of ["present", "absent"]) {
  const result = runRollbackFixture({ baseline });
  assert.equal(result.status, 0, `${baseline} resolved baseline must roll back`);
  assert.equal(readFixtureDropIn(baseline), baseline === "present" ? "[Resolve]\nDNS=127.0.0.53\n" : null);
  assert.match(readEvents(), /systemctl restart systemd-resolved\.service/);
  assert.match(readEvents(), /resolvectl flush-caches/);
  assert.match(readEvents(), /systemctl stop mihomo\.service/);
  assert.doesNotMatch(readEvents(), /\/etc\/resolv\.conf/);
}
```

`runRollbackFixture()` 必须只适配固定根路径，不得弱化生产脚本的 owner/mode、snapshot manifest 或 authorization 检查。

- [ ] **Step 2: 运行 fixture 并确认 RED**

Run: `npm.cmd run verify:mihomo-stage-b-artifacts`

Expected: FAIL，因为 rollback 尚未恢复 resolved baseline。

- [ ] **Step 3: 实现回滚恢复函数**

在回滚脚本新增相同固定路径，并实现：

```bash
restore_resolved_baseline() {
  local state original
  state="$RESOLVED_BASELINE_DIRECTORY/state"
  original="$RESOLVED_BASELINE_DIRECTORY/original.conf"
  require_root_regular "$state" 600 || return 1
  case "$(<"$state")" in
    present)
      require_root_regular "$original" 600 || return 1
      atomic_install "$original" "$RESOLVED_DROPIN_PATH" 0644 || return 1
      ;;
    absent)
      [[ ! -L "$RESOLVED_DROPIN_PATH" ]] || return 1
      rm -f -- "$RESOLVED_DROPIN_PATH" || return 1
      ;;
    *) return 1 ;;
  esac
  systemctl restart systemd-resolved.service &&
    systemctl is-active --quiet systemd-resolved.service &&
    resolvectl flush-caches
}
```

在停止 Mihomo 后调用它，再核对 `/etc/resolv.conf` 链接摘要与基线一致。Stage B 的 error trap 继续只写脱敏失败阶段，实际恢复由 armed watchdog 执行。

- [ ] **Step 4: 运行 fixture 并确认 GREEN**

Run: `npm.cmd run verify:mihomo-stage-b-artifacts`

Expected: PASS；两种基线均恢复，事件日志不包含业务服务重启或 `/etc/resolv.conf` 改写。

- [ ] **Step 5: 提交回滚支持**

```powershell
git add deploy/scripts/frame-mihomo-rollback.sh deploy/scripts/mihomo-stage-b.sh server/scripts/verifyMihomoStageBArtifacts.js
git commit -m "fix: restore resolved state on mihomo rollback"
```

### Task 4: 完整验证与运维文档

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md`
- Test: all modified artifacts

**Interfaces:**
- Consumes: Tasks 1-3 的完整行为。
- Produces: 可审查的根因、只读诊断、修复、验收和禁止操作说明。

- [ ] **Step 1: 运行聚焦验证**

Run:

```powershell
npm.cmd run verify:mihomo-stage-a-artifacts
npm.cmd run verify:mihomo-stage-b-artifacts
```

Expected: 两者均退出 0，且没有 fixture 残留在 `.superpowers/tmp`。

- [ ] **Step 2: 运行全量验证**

Run（PowerShell 必须依据 `$LASTEXITCODE`，不能把预期 stderr 当失败）：

```powershell
$ErrorActionPreference = 'Continue'
npm.cmd run verify
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

Expected: native exit code 0。若已知 Windows cohost fixture 到达环境超时，按事故目录的现有 waiver 单独记录，不能伪报通过。

- [ ] **Step 3: 更新事故目录**

在 `APIMart IPv4 TLS timeout` 相邻位置新增 `systemd-resolved stub bypasses Mihomo DNS hijack`，明确：症状为 loopback proxy TLS 通过但主机/容器 TLS 失败；根因为 resolved loopback stub 不进入 TUN；修复为不可变 Stage B resolved drop-in；禁止手改 `/etc/resolv.conf`、全局代理、盲目重启和付费探针。

- [ ] **Step 4: 检查差异并提交**

Run:

```powershell
git diff --check
git status --short
```

确认只包含计划内文件，然后：

```powershell
git add .agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md
git commit -m "docs: record resolved mihomo dns incident"
```

### Task 5: 不可变 SHA 发布与生产 Stage B 验收

**Files:**
- Modify after acceptance only: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Production root-only evidence: `/srv/frame/releases/mihomo-routing/stage-b/`

**Interfaces:**
- Consumes: 一个 clean、已验证的新 full SHA；Git push、root snapshot install、必要时 exact-SHA release、Stage B 网络变更的独立批准。
- Produces: 生产 accepted Stage B 证据；主机/容器 APIMart 非计费 TLS 通过；业务基线健康。

- [ ] **Step 1: 确认候选身份与本地清洁性**

Run:

```powershell
git status --short
git rev-parse HEAD
git log -1 --oneline
```

Expected: 计划内提交均已完成；记录 full SHA。用户现有未跟踪文件可以存在，但候选提交自身不得依赖它们。

- [ ] **Step 2: 停在 Git push 授权门槛**

请求明确批准 remote、branch 和 commit range。批准前不得 push。

- [ ] **Step 3: Push 后停在 root snapshot install 授权门槛**

请求明确批准目标生产 ECS、该 full SHA、`install` 动作和 host scope。使用固定 `frame-operations install <full-sha>`；不得手工复制脚本或配置。

- [ ] **Step 4: 判断是否需要 exact-SHA application release**

若 operations snapshot install 不改变应用镜像，则不发布应用；若生产流程要求 app 与 operations SHA 同步，请求单独 exact-SHA release 批准后执行。不得从 Stage B 授权推断 release 授权。

- [ ] **Step 5: 执行已授权 Stage B**

在当前不可变 snapshot、授权封套与 watchdog 均通过后，仅运行：

```bash
sudo /usr/local/sbin/frame-operations mihomo-stage-b
```

Expected: `MIHOMO_STAGE_B_PASS`。失败时保留脱敏 failure stage，让 watchdog 恢复 resolved/Mihomo 基线；不得立即重试。

- [ ] **Step 6: 独立执行非计费验收**

验证并只记录 PASS/FAIL 分类：

```bash
getent ahostsv4 api.apimart.ai
openssl s_client -4 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null
docker exec frame-app node -e 'const tls=require("tls");const s=tls.connect({host:"api.apimart.ai",port:443,servername:"api.apimart.ai",family:4,rejectUnauthorized:true},()=>{s.end();process.exit(0)});s.setTimeout(30000,()=>s.destroy(new Error("timeout")));s.on("error",()=>process.exit(1));'
openssl s_client -4 -connect dashscope.aliyuncs.com:443 -servername dashscope.aliyuncs.com -verify_return_error </dev/null
sudo /usr/local/sbin/frame-operations check
```

Expected: APIMart DNS 为 `198.18.0.0/15` fake-IP；主机及容器 APIMart TLS 通过；Qwen TLS 通过；FRAME 检查 `status: ok`；无公网 Mihomo listener；rollback timer inactive。

- [ ] **Step 7: 更新证据台账并提交**

仅当生产验收全部通过，更新 ledger 的 current SHA（若实际 release 改变）和 Mihomo Stage B 结果，引用 root-only evidence class，不复制 IP、URL、订阅或日志内容。运行 `git diff --check` 后提交：

```powershell
git add .agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md
git commit -m "docs: record accepted mihomo dns handoff"
```

不执行真实精修。若用户需要最终视觉验收，另行请求一次明确命名 APIMart 请求和费用承担人的付费 provider 授权。
