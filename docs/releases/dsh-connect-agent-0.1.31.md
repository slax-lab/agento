# toagent 0.1.31

- An Agent no longer changes a card's stage or its Feishu task status. Dispatching, an answer, a failure, a timeout or a followed conversation's new result leave the stage where you put it, so a finished Agent turn can no longer mark your Feishu task as In review. The card shows **Agent 已回复** with the answer.
- The answer is an editable draft. **回复到飞书** sends your reviewed text to the original message, or as a comment on the linked Feishu task. Sending never changes the stage or the task status.
- Accept and return still work from the board, phone and paired computers on any card the Agent has answered.

Update toagent on every computer that runs a board, then restart `dsh web`.

## 简体中文

- Agent 不再改动卡片阶段，也不再改动飞书任务状态。派发任务、Agent 回答、执行失败、超时，或者跟踪的对话出现新结论，阶段都保持你设置的样子。Agent 跑完一轮，也不会再把你的飞书任务标成 In review。卡片上会显示「Agent 已回复」和回答内容。
- 回答会作为可编辑的草稿。你改好后点「回复到飞书」，内容会回复到原消息，或作为评论发到关联的飞书任务。发送不会改变阶段，也不会改变任务状态。
- Agent 回答过的卡片，在看板、手机和配对电脑上都还能通过验收或退回。

每台运行看板的电脑都要更新 toagent，然后重启 `dsh web`。
