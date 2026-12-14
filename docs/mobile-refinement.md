# 手机端（Expo）

手机端是 Expo SDK 58 应用，只作为 Mac 客户端的从端，代码在 `apps/mobile/src/mobile/`，路由在 `apps/mobile/src/app/`。中转协议、配对与部署见 [relay.md](relay.md)。

## 界面

- 导航用 Expo Router 原生 Stack（UINavigationController）：系统大标题、`Stack.SearchBar`、`Stack.Toolbar` 按钮与菜单。iOS 26 上底部工具栏放搜索与新建，标题栏按钮为 Liquid Glass。
- 会话列表、设置、新建对话、对话信息用 `@expo/ui`：iOS 是 SwiftUI List / Form / Picker / Menu / Toggle / Gauge，Android 是 Jetpack Compose。平台差异放在 `*.ios.tsx` 文件里，例如 `apps/mobile/src/mobile/ui/session-row.ios.tsx`、`composer-menu.ios.tsx`、`form.ios.tsx`。
- 聊天正文用 FlatList 与系统 Text（Dynamic Type、长按系统操作表），输入框在 `expo-glass-effect` 的 GlassView 中；模型、思考强度、权限等选项是 SwiftUI Menu。
- 颜色全部用 `PlatformColor` 语义色（`apps/mobile/src/mobile/theme.ts`），随深浅色和高对比度切换；图标用 `expo-symbols`（SF Symbols / Material Symbols，`apps/mobile/src/mobile/icon-types.ts`）。触感反馈用 `expo-haptics`。

## 状态与性能

`apps/mobile/src/relay/context.tsx` 把中转状态放在外部 store，页面用 `useRelayState(selector)` 按需订阅；选择结果按状态缓存，派生数组不会触发重复渲染。草稿在 `DraftStore` 中，输入只刷新当前聊天。中转增量同步（`packages/transport/src/sync.ts`）保留未变化的轮次对象，`transcriptRows` 按轮次缓存行，流式回复只重绘正在进行的轮次。

手机使用内存预览。短暂掉线或 Mac 离线时仍可查看已经收到的消息，清除审批并停用写入。撤销配对后清空预览，重新连接后订阅实时内容。列表的分组与筛选按配对的 Mac 保存在 SecureStore。

## 原生配置

`apps/mobile/app.json` 与 `apps/mobile/plugins/with-relay-development.cjs` 生成原生配置：相机（扫码）、相册与拍照（附件）权限，禁止明文 HTTP。`apps/mobile/ios/` 由 `npx expo prebuild` 生成，不手改；新增原生模块后需要 `pod install` 并重新构建开发包。

## 验证

`npm test`、`npm run lint`、`npm run typecheck`、`npm run relay:smoke`。界面在 iOS 模拟器开发构建中检查，流式渲染用 `relay:preview` 的 `SIGUSR2` 演示回复。Android 端只做了类型检查，没有设备验证。
