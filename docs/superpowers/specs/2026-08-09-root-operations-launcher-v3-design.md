# FRAME root operations launcher v3 设计

## 背景与问题

FRAME 在单台 ECS 上使用固定入口 `/usr/local/sbin/frame-operations` 调度经过校验的 root operations snapshot。当前固定入口仍是 trampoline v2，而已经安装的 `4ad01a538c25fba7e21c5ee14b7fe304ecc7745f` snapshot 新增了 `mihomo-stage-a` verb。v2 固定入口在委派给当前 snapshot 前先用自己的白名单拒绝该 verb，因此 Stage A 返回 `unknown root operations command: mihomo-stage-a`。

现有 snapshot、manifest 和 `current` 链接均已通过校验；生产应用仍运行 `0068f3de29d5fa8870ae6aab50df6f2d67d41822`。本修复只解决固定 launcher 与未来 snapshot verb 的兼容发布，不发布应用、不启用 Mihomo、不改变 GitLab、Docker、TUN、服务或定时器。

## 目标

1. 将固定 trampoline 升级为 v3，并允许未来合法 verb 委派给当前已验证 snapshot。
2. 保持 snapshot 自身对未知 verb 的 fail-closed 行为。
3. exact-SHA installer 只能从已经完整验证和发布的 snapshot 原子更新固定 launcher。
4. launcher 发布失败时不得切换 `current`；已有生产执行路径必须保持可用。
5. 保持既有 exact-SHA、root ownership、manifest、clean checkout 和授权边界。

## 非目标

- 不直接运行 snapshot 的内部 `--dispatch` 接口。
- 不从可变 checkout 手工复制 launcher。
- 不重跑完整 bootstrap。
- 不改变 Mihomo Stage A/B、付费请求或生产应用发布的独立授权门。
- 不扩展任何其他 root operations 功能。

## 采用方案

采用 trampoline v3 的受限未来 verb 委派和原子自升级方案。

未采用的替代方案：

- 继续维护固定 verb 白名单：改动较小，但每次新增 snapshot verb 都会再次阻塞，不能解决版本演进问题。
- 直接执行 snapshot 内部脚本或手工替换固定 launcher：能够快速绕过本次错误，但破坏唯一 privileged entrypoint 和受验证发布链，不符合生产安全边界。

## 组件与职责

### 固定 trampoline

固定路径运行时负责：

- 校验 root 调用、参数形状和固定内部 verb。
- `install` 继续走 exact-SHA candidate installer 流程。
- 已知运维 verb 继续委派给 `current` snapshot。
- 对不以 `-` 开头、且符合小写字母开头并只含小写字母、数字和连字符的未来 verb，先解析并完整验证 `current` snapshot，再原样委派。
- 以 `-` 开头的 option-as-verb 和不符合格式的首参数立即拒绝，不向 snapshot 转发。

固定 trampoline 不解释未来 verb 的参数，也不直接执行 snapshot 中除 `deploy/scripts/frame-operations.sh` 外的文件。

### snapshot launcher

从 `/usr/local/lib/frame-operations/releases/<sha>/deploy/scripts/frame-operations.sh` 运行时负责：

- 只调度该 snapshot 明确实现的 verb。
- 对任何未知 verb 继续返回失败。
- 不把未知 verb 再转回固定 trampoline，从而消除递归路径。

### candidate installer

candidate installer 按以下顺序发布：

1. 从获批 exact SHA 导出固定资产并生成 manifest。
2. 完整验证 staging snapshot 的 SHA、manifest、owner、mode、路径边界和 shell syntax。
3. 将 snapshot 发布到不可变 release 目录；若目录已存在，则重新完整验证。
4. 从该已验证 release 目录把 v3 launcher 原子安装到 `/usr/local/sbin/frame-operations`，目标保持 `root:root 0755`，并进行逐字节比较。
5. 只有 launcher 发布成功后，才原子切换 `current` 到新 snapshot。

launcher 的来源不得是工作区、临时 candidate installer 或未验证 staging 路径。

## 数据流

普通调用的数据流为：

`sudo frame-operations <verb>` → 固定 v3 trampoline → 校验 `current` 链接和 snapshot envelope/manifest → snapshot launcher → snapshot 明确的 verb handler。

安装的数据流为：

固定 launcher → 从 exact Git object 导出 candidate installer → 构建并验证 snapshot → 发布不可变 snapshot → 原子发布 v3 固定 launcher → 原子切换 `current`。

## 失败与恢复语义

- snapshot 构建或验证失败：不修改固定 launcher，不切换 `current`。
- 固定 launcher 原子安装失败：保留原 launcher 和原 `current`；新 snapshot 目录可以保留为未激活的已验证制品。
- launcher 已升级但 `current` 切换失败：v3 launcher 继续指向旧 `current`。旧有 verb 仍可工作，新 verb由旧 snapshot 拒绝，保持 fail-closed。
- `current` 无法解析、逃逸 release store、manifest 不匹配或 owner/mode 不安全：拒绝调度。
- 未知普通 verb：固定 trampoline 可以转发，但 snapshot 必须拒绝；这既支持未来已实现 verb，也不会扩大当前 snapshot 能力。

不得通过手工修改 `current`、复制 launcher 或执行内部 `--dispatch` 恢复。

## 验证设计

验证器和运行时 fixture 必须覆盖：

1. v2 固定 launcher 能通过 exact-SHA installer 升级到 v3。
2. 已经是 v3 时安装保持幂等。
3. launcher 来源是经过 manifest 验证的 release snapshot，且以原子临时文件加 rename 发布。
4. 新的合法 future verb 从固定 launcher 转发到 snapshot。
5. snapshot 自身仍拒绝未知 verb，不发生递归。
6. `--future`、空 verb、含大写或非法字符的 verb 在固定入口被拒绝。
7. snapshot、manifest、owner、mode 或 `current` 路径异常时拒绝调度。
8. launcher 发布失败时 `current` 保持原值。
9. `current` 切换失败时固定 launcher 可继续调度旧 snapshot 的既有 verb。
10. 既有 operations、生产制品、共享入口、Mihomo artifact、Bash syntax、编码和秘密扫描回归保持通过。

测试只使用隔离 fixture，不连接真实 provider，不产生付费请求，不操作生产 ECS。

## 发布与授权边界

实现和本地验证将生成新的不可变提交 SHA。已有针对 `4ad01a538c25fba7e21c5ee14b7fe304ecc7745f` 的 GitLab push、root snapshot install 和 Mihomo Stage A 授权不自动覆盖新 SHA。

本地验证完成后必须停止，并分别取得：

1. GitLab `gitlab/main` 从 `4ad01a538c25fba7e21c5ee14b7fe304ecc7745f` 快进到新 SHA 的精确 push 授权。
2. 在 ECS `i-f8zjczn9o390i523upyd` 安装新 SHA operations snapshot 与 launcher 的 root snapshot install 授权。
3. 在同一 ECS 重新执行 Mihomo Stage A 的授权；仍仅包含隐藏订阅输入和非付费 TLS 验收，不包含 TUN、持久服务、定时器或付费模型请求。

GitHub 继续暂缓到网络恢复；生产应用 release 仍是独立 gate。
