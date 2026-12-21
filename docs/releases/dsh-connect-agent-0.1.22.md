# toagent 0.1.22

- Choose personal tasks or a Feishu task list independently for the current card and its follow-up. An unavailable list stops creation.
- Pick a single-select field for each list in Personal Inbox or task details. Map any of its options to Kanban columns. Only mapped values sync in both directions. Completion and reopening still sync separately.
- Existing accounts may need to grant read access to task lists and custom fields. Tasks shared across multiple mapped lists skip custom status sync to avoid conflicting writes.

## 简体中文

- 当前任务和后续任务可分别选择个人任务或飞书清单。清单不可用时会停止创建。
- 在个人收件箱或任务详情中为每个清单选择单选字段，逐列指定对应的飞书选项。只有已关联的选项参与双向同步，完成和重开单独同步。
- 老账号可能需要补充清单和自定义字段读取权限。同一任务同时属于多个已配置映射的清单时，暂停自定义状态同步，避免互相覆盖。
