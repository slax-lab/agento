# toagent 0.1.16

- Kanban now follows assigned sessions through DSH and Agento, including hidden conversations. Duplicate events are ignored and gaps trigger a fresh read. Final acceptance stays with the task owner.
- Visible boards wait for committed changes. Hidden boards stop requesting updates. Older hosts keep their previous refresh interval.
- Separate Feishu and GitHub routing rules by source and require a matching account for automatic dispatch.

## 简体中文

- Kanban 通过 DSH 和 Agento 跟踪已派单的会话，隐藏的会话也能同步进度。重复事件会被忽略，断线漏掉事件后会重新读取，最终验收仍由任务负责人决定。
- 看板在本地数据写入成功后刷新，切到后台时暂停请求。旧版服务端沿用原来的刷新间隔。
- 飞书和 GitHub 的自动派单规则按来源分别匹配，账号绑定不匹配时不会自动派单。
