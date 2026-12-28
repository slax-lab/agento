# 手机扫码与 Go 中转

手机 App 是 Mac 上的 DSH 插件的从端：只显示 Mac 已接入的 Agent、设备与对话，所有操作都经 Mac 转交给 Agent。手机不登录账号、不直连 Agent，也没有自定义服务器入口。Mac 与手机都只连接 `https://agent-connect-api.lixapi.cn`（WebSocket 为 `wss://agent-connect-api.lixapi.cn/v1/socket`），地址写死在 `packages/transport/src/protocol.ts` 与 `apps/dsh-plugin/src/runtime/net.mjs`，两端都会拒绝其他主机。

## 使用

1. 打开 DSH 的「设置 → Agent 连接 → 手机 App」。首次自动注册当前 Mac，显示五分钟有效的单次二维码。已配对的设备可以单独移除，重置二维码不会解除现有配对。
2. 在 Agent Connect 手机 App 中点「扫描配对二维码」。App 把票据发至官方中转的 `/v1/pair`，后续经中转连接对应的 DSH。扫码即授权手机访问该 Mac 已接入的 Agent，与单独的 Codex 主机配对无关。
3. 手机开发版：在 `apps/mobile` 下用 `npx expo run:ios` 生成并安装开发构建，`npx expo start --port 8083` 启动 Metro。新增原生模块后要重新构建，热更新只更新 JavaScript。

自动注册由服务器环境变量 `RELAY_AUTO_REGISTER=1` 开启，默认关闭。启用后 `POST /v1/hosts/auto` 只创建全新的独立主机身份，每个来源 IP 每分钟最多 3 次，同时最多 48 台尚未配对的主机，自动注册主机总计不超过 192 台。首次配对前已离线超过有效期的主机，在后续注册时清理。管理员接口 `POST /v1/hosts` 仍需密钥。请勿将管理员密钥打包进客户端。

## 能力与边界

- 列表：系统大标题与搜索栏、按时间 / 设备 / 项目分组、按 Agent 或设备筛选、仅进行中 / 未读、下拉刷新与分页。iOS 为 SwiftUI List，支持左滑已读 / 归档 / 删除和长按菜单（重命名、复制、归档、删除），只显示 Agent 实际提供的操作。
- 对话：完整历史与更早历史、流式回复、Markdown（标题、列表、任务、引用、表格、代码块）、执行过程时间线、工具输入 / 结果、长按复制 / 引用 / 再次编辑、文件链接经 Mac 预览图片与文本。
- 输入：文本、相册 / 拍照 / 文本文件附件，模型、思考强度、权限、工作模式、Skill、Plan、Goal（均由 Agent 能力决定），运行中追加指令（steer）或停止，审批与问答，上下文用量。
- 管理：新建对话（Agent、项目目录、新建目录、模型、主 Agent 调度）、对话信息、已读状态、MCP 工具、调度任务、设备状态与描述、额度。
- 手机不获得账号凭据、设备私钥、本机进程、MCP 配置或任意文件读取能力；文件预览限于对话工作目录内、8 MB 以内。
- 打开对话时，手机先显示内存里的最近消息，Mac 同时读取本机会话缓存并订阅 Agent。实时历史到达后更新正文。缓存预览不能用于发送或审批，也不会让 Codex 恢复或占用对话。
- 手机只在当前配对的内存中保留最近切出的 8 条对话预览，每条最多 12 轮。解除配对或收到撤销通知会清空预览。手机不把对话正文写入本地文件。
- 短暂切到后台时尝试保留连接 20 秒。断线时仍可阅读已显示的消息，恢复后自动重新订阅。待审批项以重连后收到的内容为准，已发出的写入不自动重放。没有推送通知。

## 共享 Agent 公开入口

`/v1/agents/<主机 ID>/<路径>` 把公开 HTTP 请求经主机现有的 WebSocket 转给 Mac，用于 toagent 的 MCP 和 OpenAI 兼容接口。默认关闭：主机发送 `{"type":"ingress","enabled":true}` 后才可访问，主机断线或重连都会关闭，需要重新发送。中转只转发 `Authorization`、`Content-Type`、`Accept`、`Mcp-Protocol-Version`、`Last-Event-Id`、`X-Conversation-Id`、`X-Session-Id` 请求头和最多 1 MB 的请求体，只回传 `Content-Type`、`Cache-Control`、`WWW-Authenticate`、`Mcp-Protocol-Version`、`X-Conversation-Id`。每台主机最多同时 8 个请求，每个来源 IP 每分钟 120 次。60 秒内没有响应头返回 504，开始响应后 150 秒无数据断开，每次写入单独限时 15 秒。调用方离开时通知主机取消，主机在流式响应中途断开时调用方会收到传输错误。调用方凭证由 Mac 上的 toagent 校验，中转不保存。这些请求不经过 ac2 加密，中转能看到内容。Nginx 需为该路径单独设置 1 MB 请求体、1 小时读取超时并关闭缓冲，见 `apps/relay/deploy/nginx.conf`。

## 同步方式

Mac 为每台手机记录已发送的内容，只推送差异：会话列表发变化的行（`sessions`），对话发变化的轮次、条目和流式追加的文本（`chat.patch`）。手机保留未变化的对象，流式回复时只重绘当前轮次。补丁与手机本地状态不符时，手机发 `sync` 请求完整重发。手机先发 `sync` 声明支持增量。请求完整快照时也使用相同的加密通道。

## 加密配对与升级

两端都需要支持 ac2。旧设备没有对应的配对密钥，无法只凭中转令牌升级。更新 Mac 插件与手机 App 后重新扫码，确认手机恢复连接，再移除旧记录。配对数已满时需先移除不用的设备。

首次使用由插件自动注册主机。Mac 把主机令牌和各设备的独立密钥存入插件凭据目录，手机使用 SecureStore。每次生成二维码时，服务端提供一次性票据，Mac 本地生成 32 字节独立随机密钥。票据在查询串中，密钥在 URL 片段中。App 只向配对接口提交票据和设备名。二维码本身包含访问凭据，请勿转发或写入日志。

每次连接时双方各生成 32 字节随机挑战值。通过 [HKDF-SHA256](https://www.rfc-editor.org/rfc/rfc5869.html) 绑定协议版本、主机 ID、手机 ID 和双方挑战值，派生两个方向独立的密钥。手机校验加密的欢迎消息，Mac 校验加密确认后才接入工作区。请求、响应、错误、附件及增量事件经 XChaCha20-Poly1305 认证加密。每个方向的帧按顺序计数，同一会话内的篡改、乱序和重放会校验失败。缺少密钥时拒绝传输业务内容。

每条消息独立编码。原文至少 1 KiB 且压缩节省超过 32 字节才使用 DEFLATE，不跨帧共享压缩字典。加密后再用 Base64 封装，解密后按声明长度限制解压输出，上限为 12 MiB。中转 WebSocket 仍对手机和主机分别限制帧长。小消息和已压缩媒体可能增大。

Go 服务继续转发封装后的消息。配对票据、设备名、认证和路由信息、在线状态、消息时序及大小仍在服务端可见，外层仍需 HTTPS/WSS。该机制不能防止端点失陷、二维码泄露或中转丢弃消息。会话密钥基于长期配对密钥，未提供前向保密。撤销时 Mac 删除设备密钥并关闭对应工作区，已被 Agent 接受的任务可能继续执行。

实现见 `packages/transport/src/sealed.ts`、`protocol.ts`、`host.ts` 和 `apps/mobile/src/relay/storage.ts`。加密范围为手机与 Mac 插件间的业务数据，各 Agent 提供商的连接另用其原生协议。

WebSocket 首帧认证，令牌不放在 URL。服务器只接受空 Origin 或与服务地址同源的 HTTP(S) Origin（React Native 会自动携带同源 Origin），拒绝跨源请求；限制握手、请求大小、连接数、配对数、每分钟请求数与字节数（手机 600 次 / 96 MB）和每个连接 256 条的发送队列，并隔离不同主机的消息。Mac 独立校验手机命令白名单、目标设备接入状态、会话选择、有效审批，以及模型、思考强度、权限、Skill 与附件是否在 Agent 声明的能力内。iOS 与 Android 构建都禁止明文 HTTP。撤销不取消已被 Agent 接受的任务。

## 已部署服务

服务地址：`https://agent-connect-api.lixapi.cn`，健康检查：`https://agent-connect-api.lixapi.cn/healthz`。HTTP 由 Nginx 301 跳转到 HTTPS。

部署在 `ssh txgz`（Debian，x86_64）：

- Docker Compose 目录 `/opt/agent-connect-relay`，容器 `agent-connect-relay`，只监听宿主机 `127.0.0.1:8787`，`restart: unless-stopped`，只读根文件系统、去除全部 capability、内存 512 MB。状态保存在 `agent-connect-relay_relay-data` 卷。
- 当前镜像为 `agent-connect-relay:20261228T061034Z-f320b4d8c637`，上一版 `20261228T045909Z-099e1735ea28` 保留用于回滚。
- 版本目录 `releases/<版本>/` 保存 Linux 静态二进制、`Dockerfile`（即 `apps/relay/Dockerfile.runtime`）、`compose.yaml` 与 `release.json`（SHA-256）。
- 部署前备份在 `backups/<时间>/`：`.env`、`compose.yaml`、`relay-data.tar`（状态卷）和 `previous-image`。
- Nginx：`/etc/nginx/sites-available/agent-connect-api.lixapi.cn.conf`，模板 `apps/relay/deploy/nginx.conf`。证书由 `agent-connect-certbot-renew.timer` 续签，部署钩子重载 Nginx。

更新流程（本机）：

```sh
cd apps/relay && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o ../../build/relay-release/<版本>/relay .
# 复制 relay、Dockerfile.runtime（命名为 Dockerfile）、deploy/compose.yaml、release.json、空 data/ 到 txgz:/opt/agent-connect-relay/releases/<版本>/
```

服务器（root）：

```sh
cd /opt/agent-connect-relay
docker build -f releases/<版本>/Dockerfile -t agent-connect-relay:<版本> releases/<版本>
sed -i 's#^RELAY_IMAGE=.*#RELAY_IMAGE=agent-connect-relay:<版本>#' .env
docker compose up -d && docker compose ps
```

回滚：把 `.env` 的 `RELAY_IMAGE` 改回 `backups/<时间>/previous-image` 中的镜像，再 `docker compose up -d`。**不要执行 `docker compose down -v`**，会删除配对状态卷。维护命令：`docker compose logs --tail=100 relay`、`systemctl list-timers agent-connect-certbot-renew.timer`。

## 本地开发

`npm run relay:dev` 在 `127.0.0.1:8787` 启动 Go 服务，供开发和脚本测试使用；客户端不能连接本地服务器。环境变量：`RELAY_LISTEN` 默认 `127.0.0.1:8787`，`RELAY_STATE_FILE` 默认 `./data/relay.json`，`RELAY_REGISTRATION_KEY` 必填且至少 32 个字符；服务绑定回环地址、前置代理覆盖 `X-Real-IP` 时设置 `RELAY_TRUST_PROXY=1`。当前为单实例，多个副本不能共享 JSON 状态文件。

## 验证

```sh
npm test
npm run lint
npm run typecheck
npm run relay:test
npm run relay:smoke
RELAY_SMOKE_SERVER=https://agent-connect-api.lixapi.cn RELAY_SMOKE_KEY_FILE=build/relay-production.private.json npx tsx scripts/relay-smoke.ts
```

`relay:smoke` 启动真实 Go 服务，使用生产 host / mobile 传输和 workspace 代码、确定性的 Agent 测试适配器，验证配对、增量同步、跨 Agent 列表、历史、流式中文消息、附件、思考强度校验、新建、审批、多台手机独立选中、撤销与重连。加上 `RELAY_SMOKE_SERVER` 则连接线上服务，测试主机结束后注销。不会读取个人账号或执行真实 Agent 命令。

## 保留手机测试连接

`npm run relay:preview` 在后台保留演示主机（连接线上服务）和 8083 端口的 Metro。演示主机凭据在 `build/relay-preview-host.private.json`，重启后复用同一主机与手机配对。`npm run relay:preview -- --qr` 生成新的五分钟配对链接，保存在 `build/relay-ui-link.private.json`。向演示主机进程（`build/relay-preview-processes.json` 的 `host`）发送 `SIGUSR2`，会在「Codex 项目进度」中流式写入一段带工具步骤、表格和代码块的回复，用于检查流式渲染。

演示主机名为「原生 UI 测试 Mac（演示）」，回复是合成数据，不是真实 Agent 结果。真实设备与对话需在 Mac 上的 DSH 插件生成二维码配对。
