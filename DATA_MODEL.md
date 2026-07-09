# 数据结构草案

这份结构用于把当前前端原型升级成真实可用的工作流。核心原则是：一个商品需求生成一个任务，任务下保存素材、Prompt、生成结果、修改版本和审核记录。

## 1. 核心对象关系

```text
User
  -> ProjectTask
      -> Asset[]
      -> GenerationJob[]
          -> GeneratedVersion[]
              -> ReviewRecord[]
              -> RevisionRequest[]
```

## 2. ProjectTask 任务

一条任务代表一次图片制作需求。

```ts
type ProjectTask = {
  id: string;
  title: string;
  sku: string;
  productName: string;
  platform: "Amazon" | "TikTok Shop" | "Temu" | "Independent";
  workflowType: "suite" | "single" | "precision";
  imageTypes: ImageType[];
  status: TaskStatus;
  brief: TaskBrief;
  constraints: ProductConstraint[];
  createdBy: string;
  assignedTo?: string;
  createdAt: string;
  updatedAt: string;
};
```

```ts
type ImageType =
  | "main"
  | "selling_point"
  | "scene"
  | "model"
  | "detail"
  | "sku";

type TaskStatus =
  | "draft"
  | "ready"
  | "generating"
  | "generated"
  | "revision_needed"
  | "approved"
  | "archived";
```

```ts
type TaskBrief = {
  sellingPoints: string;
  targetAudience?: string;
  visualStyle?: string;
  layoutRequirement?: "none" | "reference" | "exact";
  promptText: string;
  notes?: string;
};
```

```ts
type ProductConstraint =
  | "product_shape"
  | "product_color"
  | "logo_text"
  | "package_text"
  | "product_angle"
  | "sku_color";
```

## 3. Asset 素材

所有上传文件都进入素材表，不直接塞进任务字段。这样后续可替换、追踪来源、复用。

```ts
type Asset = {
  id: string;
  taskId: string;
  type: AssetType;
  fileName: string;
  mimeType: string;
  size: number;
  url: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  sortOrder: number;
  createdAt: string;
};
```

```ts
type AssetType =
  | "product_white_bg"
  | "product_detail"
  | "reference_layout"
  | "reference_style"
  | "brand_guideline"
  | "generated_output"
  | "manual_composite";
```

上传规则建议：

- 套图制作：`product_white_bg` 可多张，`reference_layout/reference_style` 可多张。
- AI 单张制作：`reference_layout` 建议单张，`product_white_bg` 可多张。
- 精确需求：必须至少有 `reference_layout` 或明确版式说明。

## 4. GenerationJob 生成任务

一次点击“生成”或“重新生成”就是一个生成任务。

```ts
type GenerationJob = {
  id: string;
  taskId: string;
  workflowType: "suite" | "single" | "precision";
  status: JobStatus;
  inputAssetIds: string[];
  prompt: GenerationPrompt;
  modelConfig: ModelConfig;
  requestedCount: number;
  errorMessage?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
};
```

```ts
type JobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";
```

```ts
type GenerationPrompt = {
  userPrompt: string;
  systemInstruction?: string;
  negativePrompt?: string;
  preservedElements: ProductConstraint[];
  assistScopes: AssistScope[];
};
```

```ts
type AssistScope =
  | "background"
  | "layout"
  | "model_makeup"
  | "local_effect"
  | "decorative_asset";
```

```ts
type ModelConfig = {
  provider: "openai" | "manual" | "mock";
  model?: string;
  size?: "1:1" | "4:5" | "3:4" | "16:9";
  quality?: "draft" | "standard" | "high";
  seed?: number;
};
```

## 5. GeneratedVersion 生成版本

每张候选图、每次修改结果都保存成一个版本。

```ts
type GeneratedVersion = {
  id: string;
  taskId: string;
  jobId: string;
  parentVersionId?: string;
  versionNumber: number;
  imageType: ImageType;
  assetId: string;
  status: VersionStatus;
  isSelected: boolean;
  title?: string;
  promptSnapshot: GenerationPrompt;
  createdAt: string;
};
```

```ts
type VersionStatus =
  | "candidate"
  | "selected"
  | "revision_needed"
  | "approved"
  | "rejected";
```

版本规则建议：

- 套图一次生成 6 张，就是 6 条 `GeneratedVersion`。
- 用户选中一张图修改，修改后的结果新建一条 version，`parentVersionId` 指向旧版本。
- 不覆盖旧图，保证历史可回溯。

## 6. RevisionRequest 修改请求

一次“继续修改选中的图片”就是一条修改请求。

```ts
type RevisionRequest = {
  id: string;
  taskId: string;
  versionId: string;
  targetScopes: AssistScope[];
  instruction: string;
  status: "pending" | "running" | "done" | "failed";
  resultVersionId?: string;
  createdBy: string;
  createdAt: string;
  completedAt?: string;
};
```

## 7. ReviewRecord 审核记录

审核页不要只保存最终状态，要保存每次审核动作。

```ts
type ReviewRecord = {
  id: string;
  taskId: string;
  versionId: string;
  decision: "approve" | "minor_revision" | "redo";
  checks: ReviewCheck[];
  note?: string;
  reviewerId: string;
  createdAt: string;
};
```

```ts
type ReviewCheck = {
  key:
    | "product_shape"
    | "product_color"
    | "logo_text"
    | "platform_compliance"
    | "layout_quality";
  passed: boolean;
  note?: string;
};
```

## 8. 最小可用 API

第一版后端只需要这些接口。

```http
POST /api/tasks
GET  /api/tasks/:id
PATCH /api/tasks/:id

POST /api/assets
GET  /api/tasks/:id/assets

POST /api/generation-jobs
GET  /api/generation-jobs/:id

POST /api/versions/:id/revisions
POST /api/versions/:id/reviews

GET  /api/history
DELETE /api/history/:versionId
```

## 9. 数据库表建议

如果用 Supabase/Postgres：

- `users`
- `project_tasks`
- `assets`
- `generation_jobs`
- `generated_versions`
- `revision_requests`
- `review_records`

如果先做轻量 Demo：

- `localStorage.tasks`
- `localStorage.assets`
- `localStorage.versions`
- 文件只做浏览器预览，不上传。

## 10. 当前前端字段映射

```text
suiteProduct / singleProduct -> ProjectTask.productName + sku
suitePlatform / singlePlatform -> ProjectTask.platform
suiteRatio -> GenerationJob.modelConfig.size
suitePrompt / singlePrompt -> GenerationPrompt.userPrompt
suiteProductFile / singleProductFile -> Asset(type=product_white_bg)
suiteReferenceFile -> Asset(type=reference_layout/reference_style)
singleReferenceFile -> Asset(type=reference_layout)
suiteArtboards / singleGeneratedArt -> GeneratedVersion
revisionPrompt / singleRevisionPrompt -> RevisionRequest.instruction
reviewNote -> ReviewRecord.note
```

## 11. 下一步实现顺序

1. 先把当前 localStorage 历史改成 `ProjectTask + GeneratedVersion` 结构。
2. 再把所有上传素材统一保存成 `Asset` 对象。
3. 然后把“生成”按钮改成创建 `GenerationJob`。
4. 最后接真实后端和 AI 模型。

## 12. 当前前端落地状态

- 已新增 `frame-workflow-data-v1` 本地工作流存储。
- 已把旧的生成历史迁移为 `ProjectTask + GenerationJob + GeneratedVersion`。
- 已把白底产品图、参考图上传记录为 `Asset`，并保留本地缩略图预览。
- 已让生成记录关联本次输入素材，并为每个生成结果创建 `generated_output` 素材。
- 已让生成历史删除同步清理对应生成素材。
- 已让单张定向修改创建 `RevisionRequest`，并通过 `parentVersionId` 追踪 V1/V2/V3 来源。
- 已让套图保存时把已修改画板的修改说明记录为 `RevisionRequest`。
- 已让审核按钮写入 `ReviewRecord`。

下一步建议：把套图的 6 张候选图在生成完成时立即写入 `GeneratedVersion`，这样套图单张修改也能严格形成 V1 -> V2 的父子版本链。
