# FRAME 领星固定采集程序

该程序运行在固定采集电脑上，不需要安装浏览器扩展。它使用独立 Chrome 数据目录保存专用领星只读账号的登录会话；普通 FRAME 用户只需点击“手动刷新”。

## 本地配置

在项目根目录 `.env` 中配置：

```env
FRAME_BASE_URL=http://127.0.0.1:3000
COMMERCE_TRAFFIC_COLLECTOR_TOKEN=请使用足够长的随机令牌
COMMERCE_TRAFFIC_COLLECTOR_ID=lingxing-fixed-pc

# AUTH_REQUIRED=true 时使用 FRAME 中专门创建的 operator 账号
FRAME_COLLECTOR_EMAIL=collector@example.com
FRAME_COLLECTOR_PASSWORD=请填写该账号密码

# 可选；Windows 默认保存在 %LOCALAPPDATA%/FRAME/lingxing-collector-profile
LINGXING_COLLECTOR_PROFILE_DIR=C:/frame-secrets/lingxing-collector-profile
LINGXING_COLLECTOR_POLL_MS=15000
LINGXING_CAPTURE_WAIT_MS=10000

# 分页与完整性上限；超过上限只会失败，不会少采
LINGXING_COLLECTOR_MAX_PAGES=200
LINGXING_MAX_DETAIL_TARGETS=200

# 必须与 FRAME 服务端的 COMMERCE_TRAFFIC_REFRESH_LEASE_MS 一致
COMMERCE_TRAFFIC_REFRESH_LEASE_MS=300000
```

不要把 `.env` 或 Chrome 数据目录提交到 Git，也不要复制普通员工的浏览器 Profile。

## 占用与续期

FRAME 用租约管理刷新请求：采集机 claim 成功后，只有租约未过期的采集机能 import 或 fail 这条请求。

- 采集过程中采集机会按租约的一半（默认 150 秒，最低 30 秒）自动续租，所以长时间翻页不会因为租约过期而白采。
- 续租失败（例如租约已被别人拿走）时，本轮采集会以 `FRAME_CLAIM_RENEW_FAILED` 结束并停止导入，不会把结果写进一条已经不属于自己的请求。
- 采集机与服务端必须配置同一个 `COMMERCE_TRAFFIC_REFRESH_LEASE_MS`；两边不一致时以服务端为准，采集机只会退化成续租过于频繁或过于稀疏。
- 单轮采集的请求数上限大约是「`LINGXING_MAX_DETAIL_TARGETS` + 页数」，每个请求至少间隔 4 秒。若预计总耗时远超 `COMMERCE_TRAFFIC_REFRESH_LEASE_MS`，请同时调大服务端租约，或缩小一次刷新的 SPU 范围。

## 翻页与完整性

领星接口按页返回数据，采集器会一直翻页直到取完，而不是只取第一页。

- 主列表（`.../temu/list`）按页取回目标 SPU，直到某一页不满一页为止；不再限制前 20 个商品。
- 详情（`.../temu/detail`）对每个 SPU 从第 1 页逐页取回，页间仍保持至少 4 秒的请求间隔。
- 两种停止条件：服务端给出的总条数已取满，或某一页返回的条数少于每页条数。
- 另外两种情况也会停止并视为取完：某一页为空，或某一页没有带回任何新记录（说明该接口不按 `page_num` 翻页，重试下去只会空转）。
- 服务端总条数只在已经出现过"满页"之后才采信。否则像"全店铺商品数"这类未按当前筛选条件计算的总数会被误当成截断依据，导致正常的单页结果被误判为失败。
- 确实取不满时（已经出现过满页、服务端仍声称还有更多）以 `LINGXING_INCOMPLETE_RESULT` 失败；页数超过 `LINGXING_COLLECTOR_MAX_PAGES` 以 `LINGXING_PAGE_LIMIT_EXCEEDED` 失败；商品数超过 `LINGXING_MAX_DETAIL_TARGETS` 以 `LINGXING_TARGET_LIMIT_EXCEEDED` 失败。三者都不会把不完整结果当成完整结果入库。
- 主列表请求返回失败状态时抛 `LINGXING_LIST_REQUEST_FAILED`，不会退回到页面上碰巧加载的那一屏数据。

失败原因会写入 FRAME 的刷新请求，可在经营数据页看到，不需要翻阅采集机日志。

## 首次登录领星

```powershell
npm.cmd run collector:lingxing:login
```

在打开的 Chrome 中登录专用只读账号，进入 Temu 产品表现页面并确认有数据，然后回到终端按 Enter。

## 启动采集器

```powershell
npm.cmd run collector:lingxing
```

保持这个进程运行。FRAME 中出现手动刷新任务后，它会刷新领星产品表现页面、读取 `gw.lingxingerp.com` 的 JSON 响应并回传标准化数据。
