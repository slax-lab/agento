# Token 统计

DSH 插件通过 `tokenStats` 读取统计。来源包括 Agent 的用量事件、支持的累计摘要和本机投影。各来源的字段、可用性和更新频率不同。协议核验的历史记录见 [用量接口调研](native-usage-protocols.md)。

`apps/dsh-plugin/src/runtime/usage.mjs` 接收协议用量事件，在刷新时读取已启用来源的本机摘要，并按会话去重。可按 Agent、模型、渠道和日期查看。费用按 `prices.mjs` 中已知模型单价估算，缺少输入输出拆分时取可能费用区间的中值，仅供参考。

统计保存在插件应用支持目录的 `token-usage-v1.sqlite`，手动模型映射保存在 `model-aliases.json`。测试见 `apps/dsh-plugin/tests/plugin-runtime.test.ts`。
