# 本地代理环境下的生成图片下载修复设计

## 背景

本地开发环境同时配置了 `APIMART_PROXY_URL` 和 `OPENAI_PROXY_URL`。APIMart 生图请求能够通过本机 Mihomo 代理完成，但供应商返回图片 URL 后，`downloadGeneratedImage` 只要发现任一代理变量非空便主动拒绝下载，最终导致套图界面显示 0/3 成功。

本次仅修复本地项目代码，不修改远程 ECS、systemd、生产 Compose 或线上环境配置。

## 目标

- APIMart API 请求继续使用本机 Mihomo 代理。
- 生成图片下载显式直连，不继承全局代理分发器。
- 保留现有 SSRF 防护：仅允许 HTTPS、公网 DNS 地址固定、重定向逐跳复核、私网及回环地址拒绝。
- 保留下载超时、响应大小和 MIME 类型校验。

## 非目标

- 不让生成图片通过 Mihomo 下载。
- 不实现自定义代理隧道或代理端 DNS 固定。
- 不修改远程部署和运维文件。
- 不调整其他 OpenAI/APIMart 请求的代理行为。

## 设计

`configureProxy` 继续为供应商 API 设置全局 `ProxyAgent`。`downloadGeneratedImage` 删除“存在代理变量即失败”的前置判断，并继续通过 `fetchGeneratedImage` 为每次图片请求创建显式的直连 `Agent`。

下载流程保持如下：解析 HTTPS URL，查询并确认全部 DNS 结果均为公网地址，创建只允许已验证地址的 pinned lookup，将该 lookup 交给显式 `Agent`，使用 package `undici.fetch` 发起请求。每次重定向重新执行相同验证。由于请求显式传入 dispatcher，它不会使用供应商 API 配置的全局 `ProxyAgent`。

## 错误处理

合法公网图片下载失败时继续报告连接、HTTP 状态、超时、大小或 MIME 错误。HTTP URL、私网地址、回环地址、非法 DNS 结果以及跳转到这些目标的请求继续失败关闭。

## 测试

先修改供应商契约测试，设置 `APIMART_PROXY_URL` 后调用带有受控 lookup 和 dispatcher 的 `downloadGeneratedImage`，期望合法公网图片成功下载。该测试在当前代码上应因代理前置判断失败。

实现后运行完整供应商契约测试，确认代理开启时的直连下载通过，同时既有 HTTPS、DNS 固定、私网地址、重定向、大小、MIME 和超时测试保持通过。

## 成功标准

- 本地代理变量存在时，合法公网生成图片可以被下载并持久化。
- APIMart API 仍通过本机代理访问。
- SSRF 和下载资源限制测试全部通过。
- 不包含远程部署文件变更。
