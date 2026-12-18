## Kanban for DSH 0.1.5

- Review local inbox cards before assigning work, replying to Feishu conversations or creating Feishu tasks. Keep the original source. Optionally add the sender or task creator as a follower.
- Apply workspace, conversation and follow-up suggestions individually from the task header. Completion rules are expanded by default.
- Set global permissions and per-person exceptions for the shared Agent. New setups default to read-only chat. Existing setups keep their access list and command mode.
- Enable semantic routing to separate questions from work requests. The DSH default model sees the current and previous message for people allowed to create tasks. Uncertain requests require confirmation. Assignment and execution require separate permissions and owner approval on the card.

## 简体中文

- 收件箱先保存本地任务，再按卡片选择派发、回复原对话和创建飞书任务。保留来源，可选原消息发送人或任务创建人为关注人。
- 在任务标题旁使用「Agent 分析」，按需采用工作区、近期对话和后续流程建议。完成后联动默认展开。
- 共享 Agent 支持全局权限和个人例外。新配置默认只读沟通，旧配置保留原授权范围和指令模式。
- 开启「语义识别」后，有建任务权限的成员由 DSH 默认模型根据本条和上一条消息判断意图。提问走问答，明确委托进收件箱，不确定先确认。指派和执行仍需对应权限及负责人逐卡放行。
