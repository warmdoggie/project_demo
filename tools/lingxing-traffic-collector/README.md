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
```

不要把 `.env` 或 Chrome 数据目录提交到 Git，也不要复制普通员工的浏览器 Profile。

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
