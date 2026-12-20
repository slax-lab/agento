# 发布 DSH 版 Agent Connect

[English](dsh-release.md) · **简体中文**

使用已安装 Xcode、Node.js 22.13 或以上版本、配套 Node 头文件、npm 和 GitHub CLI 的 Mac。以下命令均在 `slax-lab/agento` 仓库根目录运行。

## 发布准备

1. 在[发布清单](../apps/dsh-plugin/manifest.json)中填写**新的稳定版本号**，检查 `engines.dsh`，并添加 `docs/releases/X.Y.Z.md`，英文在前，简体中文在后。运行 `npm run --silent capabilities >docs/client-capabilities.md` 更新对照表，按改动的接入方式核对原生接口条件。
2. 运行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 和 `npm run release:dsh`。最后一条命令构建安装包、验证两种架构并模拟 npm 发布。
3. 检查 `apps/dsh-plugin/release/` 下的安装包。脚本会打包工作区代码和中英文指南，并将发布清单写成包内的 package.json。不要在源码目录直接运行 npm publish。
4. 提交改动，将提交和对应的 `vX.Y.Z` 标签推到 `origin`。正式发布要求工作区干净，当前提交与远端标签一致。

## 发布与验证

使用有仓库权限的账号登录 `gh`，使用有权发布 `dsh-agent-connect` 的账号登录 npm。GitHub 仓库为私有，npm 安装包公开可见，发布前要检查包内文件与说明。

- `npm run release:dsh -- --github-only` 创建 GitHub Release，上传安装包和 SHA256SUMS。
- `npm run release:dsh -- --publish` 创建或复用 GitHub Release，将完全相同的包发布到 npm，并检查镜像。重试时脚本下载并校验原始附件，若同版本的 npm 摘要不一致则停止。
- `npm run release:dsh -- --warm` 在 npm 新版本可用后再次检查镜像。核对版本列表、最新标签和实际下载包。

在独立的 DSH 配置中按包名安装上一版本，检查更新并升级。确认组件已运行，新对话和已有对话都能使用模型选择器。
