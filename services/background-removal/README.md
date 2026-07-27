# FRAME Background Removal Service

该服务是 FRAME 的私有产品图标准化计算组件。Node.js 负责用户权限、任务和资产记录；Python 只接收一张图片并返回：

```text
cutout.png       原始 RGB + 推理得到的 Alpha
mask.png         商品区域 Mask
white.png        标准白底图
metadata.json    模型、尺寸、耗时、风险标记和 SHA-256
```

浏览器不应直接访问该服务。Windows 本机只绑定 `127.0.0.1:8001`，生产环境只允许 Node.js 通过阿里云内网访问。

## Windows（Python 3.12）

在仓库根目录执行：

```powershell
cd services\background-removal
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:BACKGROUND_REMOVAL_SERVICE_TOKEN="local-dev-token"
$env:BACKGROUND_REMOVAL_MODEL="u2net"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

如果默认 PyPI 在当前网络超时，可以显式使用阿里云镜像，依赖版本仍由 `requirements.txt` 锁定：

```powershell
.\.venv\Scripts\python.exe -m pip install -i https://mirrors.aliyun.com/pypi/simple/ -r requirements.txt
```

首次真实请求会下载所选 rembg 模型。设置下面的变量可以在服务启动时预加载；下载或模型初始化完成前 `/health/ready` 返回 503：

```powershell
$env:BACKGROUND_REMOVAL_PRELOAD_MODEL="true"
```

检查服务：

```powershell
Invoke-RestMethod http://127.0.0.1:8001/health/live
Invoke-RestMethod http://127.0.0.1:8001/health/ready
```

使用一张非敏感测试图片执行冒烟测试：

```powershell
curl.exe --fail -H "X-Service-Token: local-dev-token" -F "file=@C:\path\to\product.png;type=image/png" http://127.0.0.1:8001/v1/remove-background --output "$env:TEMP\frame-background-removal-result.zip"
```

结果 ZIP 写入系统临时目录，不要写回源图目录，也不要把测试图、ZIP 或模型文件提交到 Git。

## FRAME Node.js 配置

本机 `.env` 使用相同令牌：

```env
BACKGROUND_REMOVAL_ENABLED=true
BACKGROUND_REMOVAL_URL=http://127.0.0.1:8001
BACKGROUND_REMOVAL_SERVICE_TOKEN=local-dev-token
BACKGROUND_REMOVAL_MODEL=u2net
BACKGROUND_REMOVAL_TIMEOUT_MS=120000
BACKGROUND_REMOVAL_CONCURRENCY=1
BACKGROUND_REMOVAL_RESULT_MAX_BYTES=31457280
```

Python 没有启动时，其他 FRAME 功能仍可运行；临时关闭入口可设置：

```env
BACKGROUND_REMOVAL_ENABLED=false
```

## Docker

```powershell
docker compose build background-removal
docker compose up -d background-removal
docker compose ps background-removal
```

Compose 只把端口映射到宿主机回环地址，并使用 `rembg_models` 命名卷保存模型。容器以非 root 用户运行，健康检查使用 `/health/ready`。

## 阿里云边界

- 公网只暴露 Nginx/HTTPS 和 Node.js；不要为 Python 容器配置公网安全组端口。
- Node.js 的 `BACKGROUND_REMOVAL_URL` 改为容器或内网服务名，例如 `http://background-removal:8001`。
- 生产必须使用随机服务令牌，并通过密钥管理或部署环境注入。
- 初始 CPU 试运行可从约 4 vCPU / 8 GB、并发 1 开始；根据实测延迟、峰值内存和队列时间决定是否扩至并发 2、增加副本或使用 GPU。
- 多实例生产前，原图和衍生图需要从本地 uploads 迁移到阿里云 OSS；PostgreSQL 继续保存任务、资产关系和审计记录。
