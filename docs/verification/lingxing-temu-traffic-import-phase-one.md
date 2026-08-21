# 领星 Temu 产品表现只读导入（第一版）

## 已实现范围

- Chrome/Edge Manifest V3 扩展，手动预览并确认导入。
- 只接收领星 ERP 页面加载出的标准化指标，不上传原始响应。
- 导入自然键：`provider_store_id + site_code + platform_spu + source_date`。
- 同一自然键幂等更新；完全相同的重复记录计为 `unchanged`。
- 指标缺失时保存 `NULL`，不会用 `0` 代替。
- FRAME 看板展示曝光量、点击率、加购率和访客支付转化率。

计算口径：

```text
点击率 = 点击量 / 曝光量
加购率 = 商品加购人数 / 商品访客数
访客支付转化率 = 全部支付买家数 / 商品访客数
商详支付转化率 = 商详支付买家数 / 商品访客数
```

分母为零或缺失时，结果为 `NULL`。

## 接口

```text
POST /api/commerce/traffic-import/batches
```

仅 `admin` 和 `operator` 可调用。浏览器扩展通过已经打开且已经登录的 FRAME 页面发起同源请求，不持有 FRAME 密码或会话 Cookie。

## 安装与试运行

扩展目录：`browser-extension/lingxing-traffic`

1. 在 Chrome/Edge 扩展管理页开启开发者模式。
2. 选择“加载已解压的扩展程序”，加载上述目录。
3. 刷新 FRAME 页面和领星 ERP 页面。
4. 在领星 ERP 进入 Temu 产品表现流量明细并刷新。
5. 点击扩展，核对记录数、SPU 数、日期范围后确认导入。

第一轮只建议核对一家店、3～5 个 SPU、最近 7 天。逐项与领星页面一致后，再扩展到最近 30 天。

## 安全边界

- 扩展没有 `cookies`、`debugger` 权限。
- 扩展没有 Temu 域名权限。
- 不读取或上传密码、Cookie、Authorization、App ID、App Secret。
- 不调用领星或 Temu 修改接口。
- 缺少店铺 ID、站点、SPU 或日期的记录会被拒绝，不进行猜测。

## 当前限制

- 领星产品表现网页响应不是公开 OpenAPI，字段或页面结构变化后可能需要更新别名映射。
- 第一版是手动确认导入，尚未启用每日定时同步。
- 竞品经营数据不在此采集范围内。

## 验证

```powershell
npm.cmd run verify:commerce-traffic
```

当前专项覆盖 73 项：标准化与计算 12、PostgreSQL 14、HTTP 权限与契约 6、扩展安全、解析与脱敏诊断 29、看板 12。
