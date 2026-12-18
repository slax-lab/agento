# Kanban for DSH 0.1.2

- Connect a Feishu app and a personal inbox independently. Sign in by scanning a QR code or following the official link in the dialog. Reuse existing grants without running a terminal command.
- Choose assigned tasks, direct group mentions and incoming private messages separately. The inbox polls every two minutes and links cards to their source. Personal messages never trigger bot replies or shared Agent execution.
- Upgrading preserves existing task preferences and leaves personal message collection off until enabled. The DSH host still needs lark-cli.

## 简体中文

- 飞书应用与个人收件箱可独立配置。绑定后可在弹窗扫码或打开链接授权，已有授权自动复用，无需手动执行登录命令。
- 指派任务、群里直接 @ 我的消息和收到的私聊可以分别开启。每两分钟同步，卡片可跳回来源。个人消息不会触发机器人回执或共享 Agent。
- 升级保留原有任务同步设置，个人消息收录需主动开启。DSH 主机仍需安装 lark-cli。
