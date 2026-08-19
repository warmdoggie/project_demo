# 领星 Temu 公开 OpenAPI 第一阶段设计

## 状态

- 日期：2026-08-19
- 状态：用户已确认设计，待书面规格复核
- 系统：FRAME
- 平台：Temu 半托管
- 数据边界：领星公开企业 OpenAPI 已确认存在的商品、价格和销量统计能力
- 关联设计：`2026-08-18-lingxing-temu-main-image-performance-design.md`

本规格收窄并替代关联设计中“第一阶段直接同步曝光、点击、访客、加购、转化及竞品数据”的部分。关联设计仍作为长期路线图；本阶段不把领星 ERP 页面可见字段等同于公开 OpenAPI 字段。

## 背景与决策

领星 ERP 的 Temu 产品表现页面可以展示曝光、点击、访客、加购和支付订单等指标，但领星官方帮助说明这些指标由浏览器插件采集，当前公开企业 OpenAPI 文档中未找到对应输出接口。公开文档已确认的可用范围是：

- 查询多平台店铺信息：`POST /pb/mp/shop/v2/getSellerList`
- 查询 Temu 在线商品：`POST /basicOpen/multiplatform/temu/list`
- 查询多平台销量统计 v2：`POST /basicOpen/platformStatisticsV2/saleStat/pageList`

因此第一阶段只开发可以稳定验证的数据闭环：店铺、Temu 商品、平台 SPU/SKC/SKU、商品主图、供货价、销量、订单量、销售额和按日趋势。曝光、点击、访客、加购、点击率、加购率、转化率及 Temu 竞品自动数据不进入第一阶段事实模型和看板数值。

当前没有领星超级管理员凭证、App ID、App Secret、访问令牌和生产出口 IP 白名单。开发使用明确标记的离线测试连接器，真实连接器在缺少必需配置时必须拒绝运行，不能静默回退测试数据。

## 目标

- 在现有商品卡、SKU、商品图片和生成版本基础上增加独立的平台经营数据模块。
- 使用稳定的平台身份保存店铺、站点和 Temu SPU，并与 FRAME 商品卡关联。
- 只有确认采用的系统生成图或用户上传图才能登记为 Temu 主图使用记录。
- 保留每次主图的生效时间和历史区间，不覆盖历史。
- 幂等保存供货价区间及每日销量、订单量和销售额快照。
- 提供商品主图、当前供货价、销量趋势、换图时间线和同步状态看板。
- 在没有真实密钥时用官方字段契约夹具完成端到端验收。
- 为未来接入经正式授权的产品表现接口保留独立扩展边界。

## 非目标

- 不从领星 ERP 网页、浏览器插件内部接口或 Temu 页面抓取生产数据。
- 不通过 Excel/CSV 人工导入作为正式数据通道。
- 不展示或推算曝光、点击、访客、加购和转化指标。
- 不把销量统计接口的“订单量”自动称为产品表现口径的“支付订单数”。
- 不实现 Temu 竞品曝光、点击、转化或真实销量采集。
- 不替用户把图片发布到 Temu。
- 不声称换图与销量变化存在确定因果关系。
- 不建设独立数据仓库或通用 BI 平台。

## 方案选择

### 采用：独立平台经营数据模块

保留现有商品卡、SKU、图片和生成历史，新增领星连接器、平台商品映射、主图使用时间线、每日经营快照、同步记录和只读看板。平台数据通过稳定 ID 引用现有对象，不把平台字段直接塞进商品卡事实。

该方案能隔离上游字段变化和同步失败，也便于未来增加新的合规数据源或产品表现接口。

### 不采用：直接扩展商品卡字段

实现较快，但商品事实、店铺身份、站点、每日价格和趋势会混在一起，无法可靠处理一品多店、多站点和历史修正。

### 不采用：独立外部 BI 页面

与现有系统耦合最少，但无法自然记录“哪张确认采用的图片在何时绑定到哪个 SPU”，不符合主图效果追踪目标。

## 总体架构

```text
LingxingFixtureProvider（开发/测试） ─┐
                                      ├─> LingxingAdapter ─> CommerceSyncService
LingxingOpenApiProvider（生产配置） ──┘                          │
                                                                ├─> Store / Listing
                                                                ├─> ListingDailySnapshot
                                                                └─> SyncRun / SafeError

FRAME GeneratedVersion ─┐
                        ├─> MainImageDeployment ─> Listing
User Uploaded Image ────┘                            │
                                                    └─> 经营数据看板
```

### 模块边界

- `LingxingProvider`：只负责请求鉴权、分页和返回原始响应。测试与生产实现遵守同一接口。
- `LingxingAdapter`：把领星字段转换成内部规范对象，保留来源口径，不泄漏上游字段到业务层。
- `CommerceSyncService`：规划同步窗口、逐店执行、幂等 UPSERT、回补、同步状态和安全错误记录。
- `CommerceCatalogService`：维护连接来源、店铺、站点、平台商品及 FRAME 商品映射。
- `MainImageDeploymentService`：确认图片已经实际成为主图，关闭旧区间并创建新使用记录。
- `CommerceDashboardService`：只读聚合当前价格、销量、订单量、销售额、趋势和换图标记。

## 数据模型

新增高增长的每日事实使用 PostgreSQL 独立关系表和增量 UPSERT，不进入会按集合重写的通用 `records` 路径。

### `commerce_stores`

```text
id
provider                  lingxing
provider_store_id
platform                  temu
name
region
timezone
fulfillment_mode          semi_managed | full_managed | unknown
status
source_updated_at
created_at
updated_at
```

唯一约束：`provider + provider_store_id`。

### `commerce_listings`

```text
id
store_id
platform_spu
title
source_image_url
status
product_card_id           nullable
product_sku_id            nullable
source_updated_at
created_at
updated_at
```

唯一约束：`store_id + platform_spu`。Temu 在线商品接口没有站点字段，不能用店铺地区或空字符串伪造站点；真实站点只保存在销量事实的 `site_code`。商品链接不是已确认的公开 API 字段，不作为本阶段必需字段或稳定身份。

### `commerce_listing_variants`

```text
id
listing_id
source_product_id         Temu 在线商品行 id
platform_skc_id
platform_skc
merchant_sku              msku
seller_sku                sku
title
source_image_url
status
source_updated_at
created_at
updated_at
```

唯一约束：`listing_id + source_product_id`。SPU 是主图和经营趋势主体；SKC/SKU 变体独立保存，避免同一 SPU 的多条在线商品行互相覆盖。

### `main_image_deployments`

```text
id
variant_id
source_type               frame_generated | user_upload
generated_version_id      nullable
product_image_id          nullable
effective_from
effective_to              nullable
confirmed_live            true
operator_note
created_by
created_at
```

约束：

- 同一 listing 的生效区间不得重叠。
- 同一 listing 最多一个 `effective_to IS NULL` 的当前主图。
- 生成图必须引用真实且已确认采用的生成版本。
- 上传图必须引用现有私有商品图片。
- 新主图启用和旧主图关闭在同一事务完成。
- 历史记录不可物理覆盖；错误更正必须保留审计原因。

### `listing_supply_prices`

```text
id
listing_id
price
currency
effective_from
effective_to              nullable
source_record_hash
sync_run_id
created_at
updated_at
```

唯一约束：`variant_id + currency + effective_from`。该表按 `supplyPriceList.price/currency/beginStr/endStr` 保存每个 SKC/SKU 变体的供货价区间；它不是消费者售价或活动价。重复目录同步执行 UPSERT，不累加，也不物理删除已经同步的历史区间。

### `listing_daily_snapshots`

```text
id
store_id
listing_id
source_date
source_timezone
site_code
unit_sales
order_count
sales_amount
currency
sales_metric_definition
order_metric_definition
source_record_hash
source_updated_at
sync_run_id
created_at
updated_at
```

唯一约束：`store_id + listing_id + source_date + site_code`。重复同步执行 UPSERT，不累加。销售金额必须携带币种；接口无法确认的字段保存为空，不使用 0 代替缺失。看板按日期从 `listing_supply_prices` 选择对应的供货价区间。

### `commerce_sync_runs`

```text
id
provider
provider_mode             fixture | live
trigger_type              scheduled | manual | retry
scope                     catalog | sales | full
requested_from
requested_to
status                    queued | running | partial | succeeded | failed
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
store_id                  nullable
listing_id                nullable
error_class
error_code
safe_summary
retryable
attempt
occurred_at
```

不得保存 App Secret、Token、Authorization Header、Cookies、文档密钥或未经清理的完整上游响应。

## 图片绑定与主图时间线

1. 用户在系统生成结果、生成历史或商品图片中选择一张图片。
2. 只有已确认采用的生成图或现有上传商品图可以继续。
3. 管理员或运营选择已同步的店铺、站点和平台 SPU。
4. 用户填写图片在 Temu 后台实际启用时间，并确认已经完成主图更换。
5. 服务端事务关闭上一主图的开放区间，创建新主图使用记录。
6. 看板趋势图在对应时间标记换图；整日统计无法拆分时，换图当天标为过渡日。

本系统不调用 Temu 发布接口。图片绑定表示人工确认的实际使用事实，不表示 FRAME 自动发布成功。

## 同步策略

### 运行模式

- `disabled`：安全默认值，不启动自动同步；看板显示“尚未配置数据源”。
- `fixture`：只允许开发和测试环境，使用固定官方字段契约夹具，界面持续显示“测试数据”。
- `live`：只允许服务端显式配置。缺少 App ID、App Secret、必要令牌参数或其他必需设置时拒绝创建同步任务。
- 生产环境不得配置为 `fixture`，启动校验必须失败关闭。
- 凭证第一阶段只从服务端环境变量读取，不保存到普通业务表、不返回浏览器。

### 周期

- 店铺、商品、图片和供货价目录：每 6 小时同步一次。
- 销量、订单量和销售额：每天同步一次。
- 销量统计接口通过 `result_type=1`（销量）、`2`（订单量）、`3`（销售额）分别查询，适配器按店铺、站点、SPU 和日期合并结果；任何一类缺失都保留为空并使批次进入 `partial`，不能用另外一种指标代替。
- 日常同步滚动回补最近 3 个完整业务日，吸收上游迟到数据和修正。
- 首次真实连接在公开接口允许范围内回补最近 90 天；若实际权限或接口限制更短，记录能力状态并缩短窗口，不伪造历史。
- 管理员可以“立即同步”；相同来源、范围和窗口使用幂等任务键，避免重复并行任务。

### 错误与恢复

- 单个店铺失败不影响其他店铺，批次标记为 `partial`。
- `401` 或鉴权失败：批次失败并标记连接配置无效。
- `403`：显示权限缺失，不能显示成无数据。
- `429`：遵守 `Retry-After` 并执行有限重试。
- 网络或 `5xx`：有限重试，耗尽后保留安全错误和可重跑窗口。
- 字段缺失或类型变化：隔离该记录或页面，不能写入不可信事实。
- 同步失败保留上一次成功数据和更新时间，不能覆盖为 0。

看板明确区分：`not_synced`、`sync_failed`、`stale`、`permission_missing`、`source_unavailable`、`complete` 和真实数值 `0`。

## 指标口径

- 当前供货价：使用 Temu 在线商品 `supplyPriceList` 中对当前日期有效的供货价格，并显示币种；公开接口未提供消费者售价或活动价时，页面不得使用“售价”“活动价”。
- 销量趋势：按日展示公开销量统计接口的销量字段，标签使用真实字段口径。
- 订单量：使用公开销量统计接口订单量字段，标签为“订单量”，不擅自改名“支付订单数”。
- 销售额：按接口币种展示，不跨币种直接汇总。
- 近 7 天变化：与前 7 个完整业务日比较；数据不足时显示证据不足。
- 换图当天：如果只有整日汇总，标记为过渡日，默认不进入换图前后等长窗口。

本阶段不存在曝光、点击、访客、加购和转化的数值列。未来获得正式接口后，使用独立流量事实表或有版本的指标扩展，不修改现有销量事实语义。

## 看板设计

用户已确认以下信息层级：

1. 顶部筛选：店铺、站点、日期、SPU/SKU 搜索、最后同步状态和管理员“立即同步”。
2. 商品概览：当前主图、商品名、平台 SPU、SKU、图片来源和确认采用时间。
3. 核心指标：当前供货价、近 7 天销量、近 7 天订单量、近 7 天销售额。
4. 销量趋势：按日折线并明确标记主图启用时间。
5. 主图使用记录：当前和历史图片、生效区间、系统生成或用户上传来源。
6. 能力提示：曝光、点击、访客、加购率和转化率显示“公开 API 尚未开放”，不显示虚构的 0 或空图表。

## 权限与安全

- `admin`：查看连接状态、触发同步、查看同步日志、建立商品映射和确认主图使用。
- `operator`：建立商品映射、确认主图使用和查看看板；不能查看凭证。
- `designer`：查看商品数据和已绑定结果；不能触发同步或确认 Temu 主图已经上线。
- 所有角色继续受现有工作区和资源访问范围限制。
- 所有写操作使用现有会话、角色校验和审计日志。
- 浏览器永远不接收 App Secret、Token 或完整上游错误。
- 日志输出只包含安全摘要、批次 ID 和经批准的非敏感计数。

## 测试策略

### 连接器与适配器

- 测试店铺、Temu 商品和销量统计的分页及字段转换。
- 测试空页、重复页、未知字段和缺失字段。
- 测试 fixture 与 live 使用相同规范化接口。
- 测试生产环境禁止 fixture。
- 测试缺少 live 凭证时明确失败。
- 测试敏感字段不进入日志、响应和快照。

### 同步与数据

- 测试首次 90 天回补窗口规划。
- 测试最近 3 日滚动回补。
- 测试相同窗口重复执行只更新、不累加。
- 测试单店失败产生 `partial`，其他店铺继续。
- 测试同步失败保留最后成功数据。
- 测试缺失、权限失败和真实 0 保持不同状态。

### 图片时间线

- 测试未确认采用的生成图不能绑定。
- 测试上传图和生成图都能成为主图来源。
- 测试同一商品主图区间不能重叠。
- 测试换图事务同时关闭旧区间并创建新区间。
- 测试换图当天标记为过渡日。

### HTTP、权限与 UI

- 测试只有管理员可以触发同步和查看安全同步日志。
- 测试运营可以绑定商品和确认主图，设计师不能。
- 测试看板筛选、指标、趋势、换图标记和历史时间线。
- 测试测试数据标识持续可见。
- 测试未开放流量指标显示能力提示，不显示数值 0。

## 第一阶段验收标准

- 无真实密钥时，fixture 模式可以从同步、商品映射、图片绑定到看板完整走通。
- fixture 字段契约与公开文档记录一致，测试不依赖用户账号、密钥或真实店铺数据。
- 相同每日窗口重复同步不产生重复累计。
- 生成图和用户上传图都能形成不可覆盖的主图使用时间线。
- 看板能展示当前供货价、销量、订单量、销售额、趋势和换图日期。
- 页面和 API 能区分未同步、失败、陈旧、权限缺失、来源不可用和真实 0。
- 生产环境缺少 live 配置时拒绝同步，不能回退 fixture。
- 所有测试通过，且日志、数据库普通记录和浏览器响应不含敏感凭证。

## 真实联调门槛

以下条件满足前，系统只能声明“离线契约和流程验证通过”，不能声明“领星真实同步完成”：

1. 超级管理员确认当前账号具备企业开放接口权限。
2. 获取并安全配置 App ID、App Secret 和必要的令牌参数。
3. 配置生产服务器出口 IP 白名单。
4. 用一个 Temu 半托管试点店铺执行只读探测。
5. 对照领星页面核验店铺、站点、SPU、日期、时区、价格、销量、订单量和销售额口径。
6. 保存脱敏契约样例并补齐 live 适配器回归测试。

若真实字段或接口限制与公开文档不同，以脱敏实测证据更新适配器和本规格，不通过网页抓取绕过限制。

## 后续演进

1. 领星正式开放产品表现 API 后，新增流量事实和点击率、加购率、转化率。
2. 引入经授权的数据推送、SFTP 或其他自动输出渠道。
3. 接入合规竞品数据源，并显示数据来源和估算口径。
4. 加入促销、广告和库存等干扰因素。
5. 在样本量和数据完整性足够后再提供主图表现建议，不输出不透明总分。
