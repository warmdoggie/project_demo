# FRAME 音频优先口型视频 Demo 设计

## 1. 目标

在现有 FRAME Node.js、Express、PostgreSQL 和异步 Provider 架构上增加最小视频生产闭环：

> 用户手工编排三个 5～6 秒镜头，系统分别生成配音与口型视频，逐镜头审核后拼接为约 15 秒的有声视频。

第一期验证指定台词、固定人物和固定音色能否稳定生成可交付的短视频。系统不负责创作文案或自动拆分脚本。

## 2. 范围

### 2.1 输入

- 一张清晰的正面人物图片；
- 一张可选商品图片；
- 三个由用户手工填写的镜头；
- 每个镜头独立填写台词并选择镜头类型；
- 一个固定 TTS 音色；
- `9:16` 或 `16:9` 画幅；
- 是否烧录字幕。

支持两类镜头：

1. `talking_portrait`：人物口播，需要人物图、TTS 和口型生成；
2. `product_voiceover`：商品特写配旁白，需要商品图和 TTS，不执行口型同步。

### 2.2 输出

- 每个镜头的独立音频；
- 每个镜头的独立视频；
- 字幕文件；
- 统一编码后拼接的最终 MP4；
- Provider、耗时、费用、错误和人工审核记录。

最终视频目标时长为 14～18 秒，不强制精确等于 15 秒。

### 2.3 不在第一期范围

- AI 自动写文案或拆分脚本；
- 多人物同时对话；
- 声音克隆；
- 复杂人物动作、侧脸或严重遮挡；
- 自动选择镜头类型；
- 原生音视频同时生成；
- 多 Provider 自动路由；
- 一次生成数分钟视频；
- 自动发布到外部平台。

## 3. 核心原则

### 3.1 音频优先

先生成 TTS 并获得真实音频时长，再生成或驱动对应视频。台词、音色或语速变化不会强制重新创建其他镜头。

### 3.2 镜头级隔离

每个镜头独立生成、审核、重试和锁定。一个镜头失败不会导致其他已通过镜头重新生成。

### 3.3 Provider 解耦

业务层不依赖具体供应商。第一期只接入一个通过手工质量验证的口型 Provider，但接口允许未来替换为数字人、独立 Lip Sync 或原生音视频模型。

### 3.4 中间产物可追溯

配音、基础视频、口型视频、字幕和最终成片都作为独立 Asset 保存。所有 Provider 调用保存输入快照、上游任务 ID、状态、耗时、成本和失败分类。

## 4. 用户流程

1. 用户创建视频项目并选择人物图、可选商品图、音色、画幅和字幕选项。
2. 用户填写三个镜头，分别选择人物口播或商品旁白并输入台词。
3. 系统执行确定性校验，不调用 AI 改写内容。
4. 用户逐镜头生成 TTS，并试听确认。
5. 人物口播镜头进入音频驱动的口型视频 Provider；商品旁白镜头进入商品短视频 Provider。
6. 用户逐镜头预览、返工或批准。
7. 三个镜头全部批准后，系统统一画幅、帧率、编码和响度，生成字幕并拼接。
8. 用户审核最终成片，保存或下载。

## 5. 校验规则

- 项目必须恰好包含三个镜头；
- 每个镜头目标时长为 5～6 秒；
- 台词不能为空；
- TTS 生成后的真实时长超过 6 秒时，镜头不得进入视频生成；
- 超时台词由用户缩短或调整语速，系统不得自动改写；
- 人物口播必须绑定人物图；
- 商品旁白必须绑定商品图；
- 三个镜头必须使用相同画幅、帧率和主音色；
- 人物素材和音色必须有可记录的授权确认；
- 只有三个镜头全部处于 `approved` 状态时才能创建拼接任务。

## 6. 数据模型

### 6.1 VideoProject

```text
id
title
status
aspectRatio
targetDurationSeconds
voiceProfileId
characterAssetId
productAssetId
subtitlesEnabled
finalVersionId
createdBy
createdAt
updatedAt
```

### 6.2 VideoShot

```text
id
projectId
sequence
shotType
dialogue
targetDurationSeconds
actualAudioDurationSeconds
status
approvedVersionId
createdAt
updatedAt
```

`sequence` 只能为 `1`、`2`、`3`，并在项目内唯一。

### 6.3 VoiceProfile

```text
id
provider
providerVoiceId
displayName
language
speed
emotion
authorizationStatus
```

第一期只允许使用平台预置且商业授权明确的音色。

### 6.4 MediaGenerationJob

```text
id
projectId
shotId
jobType
provider
upstreamTaskId
inputSnapshot
status
attempt
durationMs
cost
errorCode
errorMessage
outputAssetId
createdAt
updatedAt
```

`jobType` 支持：

- `tts`
- `talking_video`
- `product_video`
- `subtitle`
- `composition`

### 6.5 VideoVersion

```text
id
projectId
shotId
audioAssetId
baseVideoAssetId
lipSyncVideoAssetId
subtitleAssetId
finalVideoAssetId
reviewStatus
reviewNotes
createdAt
```

镜头版本和最终成片版本共用该结构，通过 `shotId` 是否为空区分；最终成片版本的 `shotId` 为 `null`。

## 7. 状态机

### 7.1 镜头状态

```text
draft
→ generating_audio
→ audio_ready
→ generating_video
→ lip_syncing
→ awaiting_review
→ approved
```

`product_voiceover` 不进入 `lip_syncing`，从 `generating_video` 直接进入 `awaiting_review`。

任何生成状态都可进入 `failed`。失败记录必须携带阶段化 `errorCode`，不得仅保存一条通用错误文本。

### 7.2 项目状态

```text
draft
→ generating_shots
→ awaiting_shot_review
→ composing
→ awaiting_final_review
→ completed
```

最终审核不通过时，项目返回 `awaiting_shot_review` 或重新创建 `composition` 任务，取决于问题来自镜头还是合成。

## 8. Provider 边界

### 8.1 SpeechProvider

```text
getVoices()
synthesize({ text, voiceId, speed, emotion })
getJob(upstreamTaskId)
```

输出必须包括音频 Asset；如果 Provider 支持，还应保存字词或音素时间戳。

### 8.2 TalkingVideoProvider

```text
createTalkingVideo({ characterAsset, audioAsset, aspectRatio })
getJob(upstreamTaskId)
cancelJob(upstreamTaskId)
```

第一期可以由该 Provider 内部完成基础动作和口型生成。

### 8.3 ProductVideoProvider

```text
createProductVideo({ productAsset, prompt, duration, aspectRatio })
getJob(upstreamTaskId)
cancelJob(upstreamTaskId)
```

第一期的 `prompt` 使用固定、安全的商品展示模板，不由 AI 自动规划。

### 8.4 MediaComposer

```text
normalizeClip()
createSubtitles()
concatenate()
mixAudio()
export()
```

MediaComposer 由 FFmpeg 实现，负责统一画幅、分辨率、帧率、编码、响度、字幕和转场，不承担生成式能力。

## 9. API 框架

```text
POST   /api/video-projects
GET    /api/video-projects/:projectId
PATCH  /api/video-projects/:projectId

PUT    /api/video-projects/:projectId/shots/:sequence
POST   /api/video-projects/:projectId/shots/:sequence/audio-jobs
POST   /api/video-projects/:projectId/shots/:sequence/video-jobs
POST   /api/video-projects/:projectId/shots/:sequence/reviews

POST   /api/video-projects/:projectId/composition-jobs
POST   /api/video-projects/:projectId/final-reviews
GET    /api/media-jobs/:jobId
```

所有生成接口返回内部 job ID。客户端轮询内部任务，不直接依赖 Provider 的上游任务 ID。

## 10. 异步执行与恢复

- 创建 Provider 请求前先持久化内部任务；
- 将 Provider 上游任务 ID 写入内部任务后再开始轮询；
- 已存在上游任务 ID 时只恢复轮询，不重复提交付费请求；
- Provider 超时、拒绝、内容安全拦截、下载失败和合成失败使用不同错误码；
- 重试默认创建新的 attempt，并引用原任务；
- 只有能够证明请求未送达，或 Provider 支持稳定幂等键时，才允许自动重新提交；
- 服务重启后，未完成任务根据状态和上游任务 ID 恢复。

## 11. 前端框架

页面由四个区域组成：

1. 项目设置：人物图、商品图、音色、画幅和字幕；
2. 三张固定镜头卡：类型、台词、预计时长、生成状态和预览；
3. 镜头审核区：试听、播放、重做配音、重做视频、批准；
4. 最终合成区：三段时间线、合成状态、最终播放与下载。

第一期不提供自由时间线编辑器。镜头顺序固定为 1～3，用户只能修改每个镜头的内容。

## 12. 审核与质量指标

每个口播镜头记录：

- 台词准确：通过或失败；
- 口型同步：1～5 分；
- 人脸稳定：1～5 分；
- 声音自然：1～5 分；
- 整体可用：通过或返工；
- 返工原因。

Demo 验收条件：

- 指定台词无遗漏、重复或模型改写；
- 音频与镜头时长误差不超过 0.2 秒；
- 正脸口播不存在持续可见的音画延迟；
- 无严重嘴部抖动、破损或人物身份漂移；
- 字幕文本准确且时间基本同步；
- 配音、视频和合成能够独立重做；
- Provider 超时或服务重启后任务可诊断、可恢复；
- 连续生成 10 条口播镜头，至少 8 条经人工审核可交付。

## 13. 测试策略

### 13.1 离线测试

- 三镜头约束与镜头类型校验；
- 台词、素材和时长校验；
- 状态机合法迁移；
- 输入快照与幂等恢复；
- Provider 契约和失败分类；
- 只有全部镜头批准后才允许合成；
- FFmpeg 命令参数生成和输出元数据校验。

### 13.2 隔离 HTTP 测试

- 项目、镜头、任务和审核 API；
- 未登录写入、跨用户读取和越权审核拒绝；
- 重复提交保护；
- 单镜头失败不影响其他镜头；
- 重启后恢复轮询；
- 中间 Asset 和最终 Asset 的权限控制。

### 13.3 真实 Provider 验收

使用同一张已授权人物图和同一组中文台词，完成：

- 一次成功口播；
- 一次可控超时或失败；
- 一次只重做口型而复用原音频；
- 三个镜头独立生成并成功拼接；
- 记录真实任务 ID、耗时、费用和人工质量评分。

## 14. 分阶段发展

### V0：Provider 手工验证

用相同素材比较候选 Provider 的中文口型、人脸稳定、5～6 秒支持、耗时、成本、API 恢复能力和商业授权。只选择一个 Provider 进入 V1。

### V1：三镜头口播 Demo

实现本文完整范围：用户填写三个镜头，逐镜头 TTS、口型生成、审核、字幕和拼接。

### V2：商品口播增强

增加品牌字幕模板、商品画中画、背景音乐、多语言和商品特写镜头。优先使用后期叠加，不要求人物准确抓握商品。

### V3：灵活多镜头

允许用户增删镜头，支持独立转场、首尾帧、时间线预览和 15～60 秒成片。AI 拆镜头只能作为可选助手，必须经过用户确认。

### V4：AI 漫剧

增加角色库、角色与音色绑定、场景库、对白排期和跨镜头一致性。近景说话镜头执行口型，远景和背影优先使用画外音。

### V5：原生有声音视频

原生音视频模型作为新的镜头级 Provider 接入，不替换音频优先链路：

- 严格台词口播使用 TTS 与口型同步；
- 氛围和剧情镜头可使用原生有声音视频；
- 商品特写可使用无声视频加旁白和音效。

## 15. 成功边界

V1 成功表示系统能可靠完成三个短镜头的生成、审核、局部返工与拼接，并获得可追溯的真实 Provider 证据。它不表示系统已经解决多人物对话、复杂动作、长视频连续性或自动漫剧制作。
