# 领星 Temu 主图数据闭环设计

## 文档状态

- 状态：已完成产品设计确认，待用户审阅书面规格
- 日期：2026-08-18
- 适用系统：FRAME
- 第一阶段平台：Temu
- 第一阶段数据源：领星 OpenAPI
- 第一阶段重点：半托管店铺、商品主图、每日表现数据

## 背景

FRAME 已有商品卡、SKU、生成任务、生成版本、历史采纳和 PostgreSQL 持久化。系统也有一个仅用于精准制作流程的手工点击率、转化率反馈入口，但它不能回答以下业务问题：

- 哪张生成图真正成为了某个 Temu 商品的主图？
- 这张图从什么时间开始生效，上一张图何时退出？
- 换图前后曝光、加购、价格和销量如何变化？
- 数据来自哪个店铺、哪个同步批次，是否完整可信？
- 外部制作的主图如何与 FRAME 生成图在同一个看板中比较？
- 领星暂不提供全托管或竞品数据时，系统如何诚实降级？

本设计把“图片生成”和“图片实际投放”分开，通过可追溯的主图投放时间线连接 FRAME 素材与领星每日商品数据，形成可以长期扩展的数据闭环。

## 已确认的产品决策

- 使用领星 OpenAPI 自动同步，不以 Excel/CSV 作为第一阶段主路径。
- Temu 半托管先形成完整闭环。
- 如果领星 OpenAPI 暂不提供全托管所需指标，全托管只保留模型、映射和明确的缺失状态；后续接入 Temu 或其他合规数据源。
- 图片生成时不绑定商品链接。只有运营确认图片已实际成为 Temu 主图后，才创建投放记录。
- 同一个商品允许多次更换主图，历史生效区间必须保留。
- 素材既可以来自 FRAME 生成版本，也可以由用户外部上传。
- 第一阶段只归因主图，不对同时存在的详情图做单图效果归因。
- 看板首要展示曝光量、加购率、价格、销量趋势、主图换图前后对比和竞品对标。
- 竞品由运营手动添加 Temu 商品链接。
- 每天自动同步一次，并提供管理员手动同步和补跑能力。

## 外部能力边界

领星官方帮助文档中的“Temu 产品表现”说明：

- 产品表现按平台 SPU 汇总，并可查看站点、店铺维度的数据。
- 页面包含商品曝光量、商品点击量、商品访客数、商品加购人数、支付订单数、价格、销量和财务类数据。
- 当前官方说明仅支持 Temu 半托管店铺。
- 领星从 Temu 获取数据的方式包含插件和 API；插件抓取范围为每个 SPU 最近 30 天。

参考：<https://www.lingxing.com/help/article/TemuProductAnalysis>，核查日期 2026-08-17。

这份公开页面不能证明企业 OpenAPI 一定向当前账号开放所有上述字段。因此，第一项交付必须是账号与接口能力预检，不能把页面功能等同于开放接口能力。具体接口路径、字段、分页、限流和历史范围只能在获得用户账号的 App ID、App Secret、IP 白名单及接口权限后固化。

## 目标

- 建立领星连接、授权检测、店铺发现和接口能力矩阵。
- 把 Temu 店铺、托管模式、SPU、SKC、内部 SKU 与 FRAME 商品关联起来。
- 统一登记 FRAME 生成图与外部上传图。
- 为每个商品维护不可覆盖的主图投放时间线。
- 每日幂等同步领星原始计数和价格、销量数据。
- 按主图实际生效区间归因每日指标。
- 提供商品主图看板、换图前后对比、数据质量状态和手动竞品池。
- 保留完整同步、投放、更正和权限审计证据。
- 为全托管、新数据源、实验分析和图片建议保留稳定扩展边界。

## 非目标

- 第一阶段不替用户把图片发布到 Temu 后台。
- 第一阶段不对详情图做单图因果归因。
- 第一阶段不承诺领星未开放的全托管或竞品指标。
- 第一阶段不通过未经批准的网页抓取绕过平台或领星接口限制。
- 第一阶段不建设独立数据仓库、OLAP 集群或通用 BI 平台。
- 第一阶段不根据短期指标自动替换主图。
- 看板不把观察到的相关变化表述为图片造成的确定因果结果。

## 方案选择

### 已选择：专业数据闭环

保留现有商品和生成版本体系，新增独立电商数据层、高频每日事实表、同步基础设施和数据源适配器。

该方案比把指标继续写入通用 `records` 集合更适合长期运行。当前 PostgreSQL Repository 的部分通用变更路径会按集合重写记录；每日事实数据会持续增长，不应进入这种写入模式。新增电商数据使用独立关系表和增量 UPSERT，现有商品与生成对象继续通过稳定 ID 引用。

### 未选择：快速看板

直接给现有对象增加链接，把领星数据存入通用记录集合。开发更快，但同步审计、数据增长、幂等更新和趋势查询会逐步恶化，不符合专业系统目标。

### 未选择：立即建设数据仓库

独立 ETL、数据仓库、OLAP 和通用 BI 的扩展性最高，但明显超过当前团队规模和数据量。关系型 PostgreSQL 足以支撑第一阶段，并且不会阻断未来迁移。

## 总体架构

```text
FRAME GeneratedVersion ─┐
                        ├─> CreativeAsset ─> MainImageDeployment ─> Temu Listing
External Upload ────────┘                            │
                                                    │ 按生效区间归因
Lingxing OpenAPI ─> Adapter ─> SyncRun ─> ListingDailyMetric
                                                    │
                                                    └─> 主图表现看板

Manual Competitor Link ─> Competitor Adapter ─> CompetitorDailySnapshot ─> 看板
```

### 模块边界

#### 领星适配器

只负责鉴权、分页、限流、上游字段解析和错误归类。业务服务不直接依赖领星字段名。适配器输出规范化对象，并声明当前连接具备哪些能力。

#### 商务目录服务

维护连接、店铺、托管模式、站点、SPU/SKC 和 FRAME 商品映射。商品链接是可更新属性，不作为稳定唯一身份。

#### 主图投放服务

统一登记生成图和外部图片，创建主图投放记录，关闭上一投放区间，处理更正并写入审计日志。它不调用 Temu 发布接口。

#### 同步服务

创建同步批次、领取同步窗口、调用适配器、校验数据、增量 UPSERT 每日事实、记录错误并推进检查点。

#### 分析服务

按日和主图生效区间关联数据，计算比率、换图前后窗口、价格干扰和数据质量标记。它只读原始事实，不回写业务判断。

#### 竞品服务

维护人工选择的竞品池。竞品数据通过独立适配器进入系统；没有合规自动数据源时只保留链接、人工备注和明确的缺失状态。

## 数据模型

新增电商数据均使用 PostgreSQL 关系表。表名可在实施计划中根据项目命名约定最终确认，但语义和约束不得改变。

### `commerce_connections`

```text
id
provider                 lingxing
display_name
encrypted_app_id
encrypted_app_secret
credential_key_version
status                   unconfigured | testing | connected | degraded | invalid
last_tested_at
last_success_at
last_error_code
last_error_summary
created_by
created_at
updated_at
```

凭证使用带认证的加密算法保存，主密钥来自服务器环境，不与密文存放在同一数据库。API 永不返回明文凭证。

### `commerce_connection_capabilities`

```text
connection_id
capability
status                   available | unavailable | forbidden | unknown
scope_snapshot
evidence_summary
checked_at
```

第一阶段至少探测：

```text
temu_store_list
temu_listing_list
temu_semimanaged_traffic_daily
temu_semimanaged_price_daily
temu_semimanaged_sales_daily
temu_fullmanaged_traffic_daily
temu_fullmanaged_price_daily
temu_fullmanaged_sales_daily
temu_competitor_metrics
```

### `commerce_stores`

```text
id
connection_id
provider_store_id
platform                 temu
name
region
timezone
fulfillment_mode         semi_managed | full_managed | unknown
status
source_updated_at
created_at
updated_at
```

唯一约束：`connection_id + provider_store_id`。

### `commerce_listings`

```text
id
store_id
metric_grain             spu
platform_spu
platform_skc
merchant_sku
title
listing_url
status
product_card_id          nullable，引用现有 ProductCard ID
product_sku_id           nullable，引用现有 SKU ID
source_updated_at
created_at
updated_at
archived_at
```

第一阶段指标以领星 Temu 产品表现的 SPU 粒度为准。SKC 和内部 SKU 用于查找与追溯，不能把 SPU 汇总指标伪装成单 SKU 指标。

唯一约束至少包含：`store_id + metric_grain + platform_spu`。

### `creative_assets`

```text
id
source_type              frame_generated | external_upload
generated_version_id     FRAME 生成图时必填
object_key               外部上传时必填
content_hash
width
height
mime_type
created_by
created_at
archived_at
```

`frame_generated` 必须引用真实存在且调用者有权访问的 `GeneratedVersion`。`external_upload` 使用现有私有对象存储，不创建虚假的生成任务、模型或提示词信息。

### `main_image_deployments`

```text
id
listing_id
creative_asset_id
effective_from
effective_to             nullable
confirmation_status      confirmed_live
listing_url_snapshot
operator_note
created_by
created_at
corrects_deployment_id   nullable
correction_reason        nullable
```

约束：

- 同一个 listing 的投放区间不得重叠。
- 同一 listing 最多只有一个 `effective_to IS NULL` 的当前投放。
- 新投放和关闭旧投放必须在一个数据库事务中完成。
- 历史投放不可原地覆盖；更正通过新记录或显式更正事件保留旧值和原因。
- 提交前必须由运营确认图片已经在 Temu 后台上线。

实施时优先使用 PostgreSQL range exclusion constraint 防止并发产生区间重叠；如果目标数据库暂不能启用所需扩展，则必须使用 listing 级事务锁和完整区间检查，不能只依赖前端。

### `listing_daily_metrics`

```text
id
connection_id
store_id
listing_id
source_date
source_timezone
site_code
metric_grain
exposure_count
click_count
visitor_count
add_to_cart_user_count
paid_order_count
paid_unit_count
unit_sales
sale_price
currency
source_record_hash
source_updated_at
sync_run_id
created_at
updated_at
```

唯一约束：

```text
connection_id + store_id + listing_id + source_date + site_code + metric_grain
```

重复同步执行 UPSERT，不做累加。所有计数保存上游原始值；比率在查询时计算，以便口径调整和数据重算。

如果接口返回的销量、支付件数或其他字段语义不同，适配器必须保留来源字段映射，不能把不同语义强行写入同一列。具体映射只有通过真实账号契约样例验证后才能确认。

### `commerce_sync_runs`

```text
id
connection_id
trigger_type             scheduled | manual | retry
requested_from
requested_to
status                   queued | running | partial | succeeded | failed
checkpoint
store_count
success_count
failure_count
started_by
started_at
completed_at
created_at
```

### `commerce_sync_run_errors`

```text
id
sync_run_id
store_id                 nullable
listing_id               nullable
error_class
error_code
safe_summary
retryable
attempt
occurred_at
```

不得保存 App Secret、访问令牌、Authorization Header 或未经清理的完整上游响应。

### `competitor_links`

```text
id
listing_id               自有商品
platform                 temu
competitor_url
competitor_platform_id   nullable
label
selection_reason
status
created_by
created_at
updated_at
archived_at
```

### `competitor_daily_snapshots`

```text
id
competitor_link_id
source_date
source_type              lingxing | other_provider | manual
title
main_image_url
price
currency
rating
rating_count
sales_value
sales_metric_definition
data_quality_status
source_updated_at
created_at
```

竞品数据必须显示来源和口径。没有可靠来源时字段为缺失，不用 0 填充。第一阶段允许人工记录可核验的观察值；未经单独批准，不实现直接抓取 Temu 页面。

## 主图投放工作流

### FRAME 生成图

1. 用户在生成结果或历史页选择一张真实生成图片。
2. 点击“确认用于商品”。
3. 选择已经同步的 Temu 店铺与 SPU。
4. 确认 SKC、商品链接和实际生效时间。
5. 勾选“已在 Temu 后台完成主图更换”。
6. 服务端在事务中关闭旧投放并创建新投放。
7. 审计日志记录操作者、素材、商品、旧区间和新区间。

### 外部上传图

1. 运营上传图片到私有对象存储。
2. 系统创建 `external_upload` 素材并记录哈希、尺寸和上传人。
3. 后续投放流程与 FRAME 生成图相同。
4. 看板展示“外部上传”，不显示不存在的提示词、模型或生成成本。

### 更正

填错生效时间时，运营必须提供更正原因。系统保留被更正记录与审计证据，重新验证完整投放时间线，并重算受影响日期的归因查询。每日原始指标不因投放更正而改写。

## 同步设计

### 连接预检

管理员配置 App ID、App Secret 和领星要求的服务器出口 IP 白名单后，系统依次验证：

1. 能否获取访问令牌。
2. 能否列出授权店铺。
3. 能否识别 Temu 店铺和托管模式。
4. 能否读取 Temu 商品目录。
5. 半托管流量、价格和销量接口是否可用。
6. 全托管对应接口是否可用。
7. 是否存在竞品或市场数据接口。
8. 每个接口的历史范围、分页和限流规则。

预检结果写入能力矩阵。`unavailable`、`forbidden` 和 `unknown` 必须分开显示。

### 调度与回补

- 默认每天凌晨运行一次，具体时间由部署配置确定。
- 提供管理员“立即同步”入口。
- 首次同步在接口允许范围内尽量回补最近 30 天；如果企业 OpenAPI 的真实历史范围不同，以探测结果为准并在界面显示。
- 日常增量同步目标日之后，滚动重拉最近 3 个完整业务日，以吸收上游迟到数据和修正。
- 当天未完成的数据不进入默认的完整自然日比较窗口。
- 每个连接和同步窗口使用数据库锁或唯一任务键，防止多次调度并行写同一窗口。

### 错误分类

- `401` 或令牌刷新失败：连接变为 `invalid`，停止后续调用并要求重新配置。
- `403`：能力标记为 `forbidden`，明确显示缺少权限，不能显示为无数据。
- `429`：尊重 `Retry-After`，使用有限次数的指数退避。
- 临时网络或 5xx：有限重试，耗尽后记录可补跑检查点。
- 字段缺失、类型变化或不满足业务约束：隔离该页或该记录，批次标记 `partial`，不得污染正式事实。
- 单店失败：其他店铺继续，最终批次为 `partial`。
- 不可确认提交状态的操作：本设计中的同步均为只读请求，可安全按相同窗口重试，但仍需避免无限循环。

### 数据质量状态

看板至少区分：

```text
complete
partial
stale
permission_missing
source_unavailable
not_yet_synced
```

缺失和零值有不同业务含义，界面不得混用。

## 归因和指标口径

### 日期归因

领星事实以来源业务日和来源时区保存。主图投放使用时间戳保存。

如果主图在一个业务日中途更换，而领星只提供整日汇总，该日不能可靠拆给两张图，因此标记为 `transition_day`，默认从换图前后对比中排除。只有完整处于一个主图生效区间内的自然日才进入默认比较。

### 核心指标

- 曝光量：`SUM(exposure_count)`。
- 加购率：`SUM(add_to_cart_user_count) / SUM(visitor_count)`。
- 价格：显示当前价格和观察窗口内的日价格序列，保留币种，不跨币种直接比较。
- 销量趋势：按日展示 `unit_sales`；接口最终映射若使用支付件数，则必须在界面显示真实口径。
- 点击率：当接口提供点击量时，作为下钻指标展示 `SUM(click_count) / SUM(exposure_count)`。
- 转化相关指标：当接口提供支付订单或支付件数时，保留原始数据并在详情中显示明确分母，不把不同领星口径统一叫作“转化率”。

所有比率都使用“先汇总分子分母，再相除”的方式计算。分母为零或缺失时显示 `—`。

### 换图前后比较

默认窗口：

- 换图前 7 个完整自然日。
- 换图后 7 个完整自然日。
- 排除换图当天和未完成的当前日。

用户可以切换为 14 天或 30 天，但前后窗口必须使用相同长度。数据不足时不自动用不等长窗口替代。

比较结果同时检查：

- 数据是否完整。
- 曝光样本是否达到配置的最低观察门槛。
- 价格是否变化。
- 是否存在促销状态变化；如果接口暂不提供促销字段，则明确标记“促销状态未知”。
- 是否跨站点或币种。
- 是否包含其他主图切换或时间更正。

结论文案只允许：

```text
换图后上升
换图后下降
基本持平
证据不足
存在干扰因素
```

系统不得把观察结果表述为图片导致销量变化的确定因果关系。

## 数据看板

用户已确认以下信息层级：

### 顶部范围和数据状态

- 店铺
- 商品/SPU
- 时间范围
- 前后对比窗口
- 领星最后同步时间
- 数据完整性状态
- 管理员“立即同步”操作

### 核心指标卡

- 曝光量
- 加购率
- 当前价格
- 近 7 天销量

每张卡显示相对上一主图或上一等长周期的变化，并区分百分比和百分点。

### 趋势区

同一时间轴展示曝光和销量趋势，明确标记每次主图更换时间。价格变化可作为辅助标记或独立下方轨道，避免用不同量纲强行叠成一条轴。

### 主图版本时间线

按时间倒序展示：

- 图片缩略图
- FRAME 生成或外部上传
- 生效区间
- 当前/历史状态
- 提示词、模型、任务和成本链接（仅 FRAME 生成图）
- 观察期表现摘要
- 数据质量或干扰提示

### 竞品对标

展示自有商品和人工竞品池。每个字段必须显示数据来源或缺失状态。没有竞品销量数据时保留空值，不用估算填充。

## API 边界

最终路径在实施计划中按现有路由风格确定。需要覆盖的服务能力如下：

```text
测试并保存领星连接
读取连接能力矩阵
列出店铺和商品
创建/更新商品映射
手动触发同步
读取同步批次和错误
登记生成素材
上传外部素材
确认主图投放
更正主图投放
读取商品主图时间线
读取商品表现看板
维护竞品链接
读取竞品快照和数据状态
```

所有写接口使用现有登录会话、角色校验和审计机制。手动同步使用幂等请求键，避免用户重复点击创建相同窗口的并行任务。

## 权限

### `admin`

- 配置和测试领星连接。
- 查看能力矩阵。
- 管理自动同步、手动同步和失败补跑。
- 查看全部有权店铺的连接状态与数据质量。

### `operator`

- 建立商品映射。
- 确认主图已经上线并创建投放记录。
- 提交带原因的投放更正。
- 维护竞品链接。
- 查看业务看板。

### `designer`

- 生成或上传素材。
- 提交建议采用的素材。
- 不得自行确认 Temu 主图已经上线。

### `reviewer`

- 只读查看主图版本、指标、同步时间和数据质量。

店铺数据还必须受现有工作区/店铺访问范围约束。角色权限不能替代资源范围校验。

## 安全与审计

- App ID、App Secret 和访问令牌不得进入浏览器持久化存储。
- App Secret 加密保存，界面仅返回掩码和最后测试状态。
- 访问令牌优先短期缓存或加密存储，并遵守领星有效期。
- 同步只能由服务端发起。
- 日志只保存安全错误摘要和领星请求关联 ID（如果上游提供）。
- 外部素材使用现有私有对象存储和鉴权读取路径。
- 商品、投放和指标按店铺访问范围隔离。
- 商品归档不物理删除历史投放、每日事实和同步证据。
- 连接测试、同步补跑、投放确认、更正、竞品变更全部追加审计日志。

## 测试策略

### 适配器契约测试

- 令牌获取与刷新。
- 店铺与托管模式解析。
- 商品分页。
- 半托管流量、价格和销量字段映射。
- 空页、重复页、迟到修正、字段缺失和未知字段。
- 401、403、429、5xx 与网络失败。
- 敏感字段不进入日志和测试快照。

真实账号样例必须先脱敏，再固化为离线契约夹具。

### 领域测试

- 同一 listing 的投放区间不能重叠。
- 并发换图只能生成一条当前投放。
- 中途换图日标记为过渡日并排除。
- 外部图和生成图走相同投放逻辑，但来源元数据不同。
- 更正保留历史并重算归因。
- 加购率使用汇总分子和分母。
- 分母为零或缺失时返回空指标。
- 7/14/30 日窗口长度相等。
- 价格、数据缺失和低曝光触发正确提示。

### 同步集成测试

- 首次回补和每日增量。
- 最近 3 日滚动重拉。
- 同一窗口重复执行只更新、不累加。
- 单店失败产生 `partial`，其他店铺继续。
- 检查点补跑不重复已成功页面。
- 全托管能力缺失时保持 `source_unavailable`。

### HTTP 与权限测试

- 只有管理员能配置连接和补跑。
- 设计师不能确认主图上线。
- 操作员只能访问有权限店铺。
- API 不返回密钥、令牌或未清理错误内容。
- 写操作都有审计日志。

### UI 测试

- 生成图和外部图都能进入投放确认。
- 未勾选“已在 Temu 后台完成更换”不能提交。
- 缺权限、缺数据、零值和同步陈旧状态视觉上可区分。
- 图表正确标记主图切换和过渡日。
- 竞品缺失字段显示 `—` 和来源状态。

## 上线与验收

### 阶段 A：接口可行性预检

- 获得领星企业开放接口凭证。
- 配置生产 ECS 出口 IP 白名单。
- 保存脱敏能力矩阵和契约样例。
- 确认半托管商品、流量、价格和销量的实际接口边界。

如果半托管核心指标也无法从企业 OpenAPI 读取，停止自动同步实现，回到产品决策，不以抓取领星页面代替接口。

### 阶段 B：数据基础设施

- 连接、店铺、商品、同步批次和每日事实表。
- 增量 UPSERT、重试、补跑、审计和权限。
- 先不开放大范围用户入口。

### 阶段 C：主图时间线

- 生成素材登记。
- 外部素材上传。
- 投放确认、区间约束和更正。

### 阶段 D：看板

- 核心指标卡。
- 曝光/销量趋势。
- 换图前后比较。
- 主图版本时间线。
- 数据质量和干扰标记。

### 阶段 E：竞品池

- 人工添加竞品链接。
- 显式数据来源。
- 接入已验证的领星或其他合规竞品数据适配器。

### 生产试点验收

选择一个半托管店铺进行试点：

- 与领星页面逐日核对曝光、访客、加购、价格和销量。
- 确认店铺、SPU、站点、日期和时区没有错位。
- 完成一次 FRAME 生成图投放和一次外部图投放。
- 完成一次换图时间更正。
- 连续三次自动同步成功。
- 手动补跑成功且不产生重复累计。
- 核心计数与已确认的领星口径一致。
- 所有缺失、权限和陈旧状态显示正确。

满足以上条件后，才扩大到更多半托管店铺。

## 后续演进

按实际数据源成熟度推进：

1. 全托管流量、价格和销量适配器。
2. 合规竞品/市场数据提供方。
3. 促销、广告、库存和利润干扰因素。
4. 受控 A/B 实验或准实验分析。
5. 基于足够样本的主图建议和预警。
6. 数据规模达到 PostgreSQL 在线聚合边界后，再引入增量汇总表或分析仓库。

任何自动建议都必须显示样本量、数据完整性、价格/促销干扰和指标口径，不能仅凭短期销量给图片打一个不透明的总分。
