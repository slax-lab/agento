# toagent 0.1.24

- With Agento 0.4.121, new shared Agents preselect the highest available runtime permission. Review it and the audience before enabling. Chat participants may run commands and modify files outside the workspace. Existing shares keep their modes until edited explicitly.
- Include the referenced Feishu text, rich text or card text in answers, intent detection and task descriptions. Only the same bot and chat are used. If the reference cannot be read, the bot asks for the original.

## 简体中文

- 配合 Agento 0.4.121，新共享默认选中设备支持的最高运行权限。完全访问允许对话成员触发命令和工作区外的文件修改，启用前请核对成员范围。旧共享只有手动切换才会改变权限。
- 飞书引用的文本、富文本和卡片文字会带入问答、语义判断和任务描述。仅用当前机器人读取同一聊天中的原消息。无法读取时会提示补充原文。
