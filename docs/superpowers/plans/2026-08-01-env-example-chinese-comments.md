# `.env.example` 中文注释 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `.env.example` 的全部英文注释翻译成中文，同时保持所有配置名称、默认值、顺序和运行行为不变。

**Architecture:** 这是纯文档性配置注释变更，不增加运行时代码或新测试。通过逐行差异审查、非注释内容比较、编码检查和现有配置回归测试证明改动没有越界。

**Tech Stack:** dotenv 格式、PowerShell、现有 Node.js 验证脚本。

## Global Constraints

- 只修改项目根目录 `.env.example`。
- 只翻译英文注释；不修改变量名、值、顺序和分组结构。
- 不修改真实 `.env`。
- 保留限制、风险、默认值、单位和使用条件的完整含义。
- 不新增针对注释文本的脆弱测试；使用现有编码和配置验证。

---

### Task 1: 翻译并验证 `.env.example` 注释

**Files:**
- Modify: `.env.example`

**Interfaces:**
- Consumes: 当前 `.env.example` 的英文注释和现有配置结构。
- Produces: 配置内容完全相同、说明文字为中文的 `.env.example`。

- [ ] **Step 1: 翻译全部英文注释**

逐条翻译以 `#` 开头的英文说明，保持注释位置和分组不变。技术标识符如 `PostgreSQL`、`Provider`、`Mock`、`API Key`、`Base URL`、`JSON`、`HTTPS`、`SKU` 和环境变量名保持可识别，不翻译变量本身。

- [ ] **Step 2: 检查非注释配置没有变化**

Run:

```powershell
$before = git show HEAD:.env.example | Where-Object { $_ -notmatch '^\s*#' }
$after = Get-Content -Encoding utf8 .env.example | Where-Object { $_ -notmatch '^\s*#' }
Compare-Object $before $after
```

Expected: 无输出，证明所有非注释行保持一致。

- [ ] **Step 3: 审查完整差异**

Run: `git diff -- .env.example`

Expected: 只有以 `#` 开头的注释文本变化；环境变量行和空白分组没有意外变化。

- [ ] **Step 4: 运行编码与配置回归**

Run: `npm.cmd run encoding:check`

Expected: PASS，输出 `Encoding check passed.`。

Run: `npm.cmd run verify:config`

Expected: PASS，输出 JSON 中 `ok: true`。

- [ ] **Step 5: 提交翻译**

```powershell
git add .env.example
git commit -m "docs: translate env example comments to Chinese"
```
