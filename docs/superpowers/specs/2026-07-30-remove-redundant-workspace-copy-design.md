# 删除工作台冗余文案与导航设计

## 目标

删除截图标注的冗余说明和精修项目导航，让页面直接进入核心表单与画布，不改变套图生成、精修上传、修改指令、版本记录或历史保存流程。

## 删除范围

### TEMU 套图工作台

- 保留 `TEMU BEAUTY PROMPT STUDIO` 眉题。
- 保留“从产品事实生成可验证的电商套图 Prompt”主标题。
- 删除主标题下的整段说明：
  - `Prompt 使用中文，图片广告文案使用英文。包装、Logo、色号与标签文字进入不可改写的保真检查。`

### 精确需求制作工作台

- 保留“方式 03”标识。
- 保留“精确需求制作 + AI 辅助”主标题。
- 删除标题后的灰色副文案：
  - `严格执行需求 · 指定素材替换 · 人工审美把关`
- 删除整个 `#precisionItemStrip` 导航，包括：
  - `01`；
  - `主图精修`；
  - `准备中`；
  - `新增制作项` 按钮及其入口能力。

## 代码清理

- 从 `index.html` 直接删除对应 DOM，不使用 CSS 隐藏。
- 删除仅服务于 `.precision-item-strip` 的样式。
- 保留 `.precision-version-rail` 共用或独立样式，避免影响版本选择功能。
- 当前 JavaScript 没有绑定 `#precisionItemStrip` 或 `#precisionAddItem`，因此无需修改运行逻辑。

## 非目标

- 不修改其余标题、字段说明或按钮文案。
- 不重新排版整个套图或精修页面。
- 不改变精修项目、版本、上传或生成的数据结构。
- 不删除精修版本轨道。

## 验收标准

- 页面源码不再包含三处被删除文案和 `precisionItemStrip`、`precisionAddItem`。
- `.precision-item-strip` 专属 CSS 被移除。
- `.precision-version-rail` 样式仍存在。
- 编码检查、精修 UI 验证和现有 UI 回归通过。

