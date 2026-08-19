# 领星 Temu 公共 OpenAPI 第一阶段验证记录

## 已实现范围

FRAME 通过领星企业公开 OpenAPI 同步以下数据：

- Temu 半托管店铺（`platform_code=10024`）
- Temu 在线商品的 SPU、SKC、MSKU、SKU 和来源图片
- `supplyPriceList` 供货价区间
- SPU 按日销量、订单量和销售额
- FRAME 商品卡/SKU 映射
- 已在 Temu 后台实际启用的主图及切换历史
- 主图切换日标记和销量趋势看板

公开接口未提供曝光、点击、商品访客、加购、点击率、加购率、转化率或竞品表现。本系统会显示“不可用”，不会用 0 或测试值冒充真实指标。

## 官方接口

- `POST /pb/mp/shop/v2/getSellerList`
- `POST /basicOpen/multiplatform/temu/list`
- `POST /basicOpen/platformStatisticsV2/saleStat/pageList`

基础地址为 `https://openapi.lingxing.com`。销量统计按 `result_type=1`（销量）、`2`（订单量）、`3`（销售额）分别请求，并固定使用 `data_type=5`、`date_unit=4`，单次日期范围不超过 90 天。

Temu 在线商品响应没有站点字段。系统不会用店铺地区伪造站点；真实站点仅来自销量统计的 `site_code`。`supplyPriceList.price/currency/beginStr/endStr` 表示供货价，不是消费者售价或活动价。

## 运行模式

### 安全默认：disabled

```env
COMMERCE_LINGXING_MODE=disabled
COMMERCE_SYNC_SCHEDULE_ENABLED=false
```

不会请求领星，已落库数据仍可读取。

### 本地验证：fixture

```env
COMMERCE_LINGXING_MODE=fixture
COMMERCE_SYNC_SCHEDULE_ENABLED=false
```

fixture 只包含合成 ID 和 `example.invalid` 图片地址。界面始终显示“测试数据”。生产环境会拒绝 fixture 模式。

### 生产连接：live

以下变量只能设置在服务端运行环境，不得写入浏览器、本仓库或业务记录：

```env
COMMERCE_LINGXING_MODE=live
LINGXING_BASE_URL=https://openapi.lingxing.com
LINGXING_APP_ID=
LINGXING_APP_SECRET=
COMMERCE_SYNC_SCHEDULE_ENABLED=false
```

建议首次连接保持定时任务关闭，由管理员手动执行一次目录同步和最多 90 天销量回补，核对完成后再启用定时任务。

## 离线验收

```powershell
npm.cmd run verify:commerce
```

该命令使用合成 fixture 和独立临时 PostgreSQL，验证签名、字段适配、幂等落库、同步、权限、主图历史、UI 和完整业务流程。测试结束后临时数据库会自动删除，不请求真实领星 API。

## Live 上线门槛

拿到已授权的 App ID / App Secret 后，必须完成以下只读核对：

1. 店铺数量、`store_id`、店铺名和 Temu 半托管平台代码一致。
2. 同一 SPU 下的 SKC/MSKU/SKU 行没有互相覆盖。
3. 供货价数值、币种符号和生效区间与领星页面一致。
4. 同一店铺、站点、SPU、日期的销量、订单量和销售额一致。
5. 重复同步同一窗口不增加重复事实行。
6. 任一 `result_type` 失败时，缺失指标保持为空，最后一次成功数据不被写成 0。
7. 浏览器响应、服务器日志和同步错误中不出现密钥、Token 或原始上游响应。

在完成上述 live 核验前，不能把 fixture 验证描述为真实账户已接通。
