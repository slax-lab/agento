# 手机作为 client 的展示端

## 当前改动与不变量

手机只接收 Mac 的 snapshot/chat 快照并渲染，不加载 Agent 适配器，不扫描、推断模型或计算用量，只在当前配对的内存中复用最近的会话预览。消息正文（包含前后空白、附件标记、斜杠和上下文标签）原样送往 client。显示层只负责 Markdown、折叠、搜索、滚动与输入。

中转断开或 Mac 离线时，保留已收到的列表和对话供只读查看。立即清空待审批项，暂停写入。重连仅重新订阅并等待 client 新快照，不回放未确认写入。配对信息和用户尚未发送的草稿可以保留。手机没有 Agent 直连入口。

如果只有 Codex 设备短暂离线，手机仍连接着 Mac，中转会保留同一登录期间已确认配对的会话和当前可见历史。此时可以写草稿，不能发送、回答或操作设备。恢复连接后重新订阅。退出账号、取消配对或收到撤销通知时清空对应内容。

## 提问、任务和文件

- Codex 的异步提问来自运行中最后一轮的助手消息。Mac 为手机生成提问卡片，根据原问题校验选项，按提问 ID 发送回复。桌面和手机共用提交状态。发送失败后可以手动重试，成功后从已连接的窗口撤下卡片。
- Kimi Code 支持单选、多选、补充文本和跳过。手机不向 Agent 直接发起请求。对话信息页分别列出协作 Agent 和后台任务，按所属 Agent 和任务 ID 区分重名任务。
- 手机点击项目文件链接后，Mac 按对话选择设备并校验路径。预览使用主机返回的文件名，支持文本和常见图片。HTML 和 SVG 在手机上显示源码，PDF 等格式可交给外部应用打开。

## 已贯通的能力

`packages/transport/src/workspace.ts` 只接受白名单命令，并转给 Mac 现有实现（`apps/dsh-plugin/src/runtime/service.ts` 的 `relayCommand`）：snapshot、sync、refresh、more、retryDevice、select、create、createWorkspace、deviceOptions、sessionAction、readState、mcpStatus、artifact、quotas、describeDevice、workspace，以及会话内的 send（含附件分块与 SendOptions）、steer、stop、answer、older。能力由 Mac 在 chat 事件的 `capabilities` 中下发，手机只显示 Agent 声明支持的选项。

仍只在 Mac 上提供：账号登录与主机配对、本机 Agent 与 MCP 配置、AI 接入、Codex review / rollback / 工作区 diff、统计页面。
