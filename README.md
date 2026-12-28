# DS-Design

面向 DSFV41 的模块化设计技能与多智能体协作项目。当前交付聚焦第一阶段的本地协作与浏览器验证。

## 当前状态

- 已建立本地 Git 仓库、协作协议、Issue 和 PR 模板。
- 已提供一个由 Codex 创建的示例页面与桌面、移动端浏览器测试。
- GitHub 远程仓库、Kimi 实现和 DeepSeek 独立审查尚未验证。完整三方协作尚未完成。
- 环境核验记录见 [阶段一记录](docs/phase-1.md)，交付规则见 [协作协议](docs/collaboration.md)。

## 本地运行

使用 Node.js 和 Git，在项目目录执行以下命令。

```powershell
npm ci
npx playwright install chromium
npm test
```

如已安装 Edge，可跳过浏览器下载，并在当前 PowerShell 会话设置 `$env:PLAYWRIGHT_CHANNEL='msedge'` 后运行 `npm test`。也可设置为 `chrome` 使用本机 Chrome。

测试需要至少一个本地提交。先提交页面与测试文件，再运行测试。截图和版本清单写入 `projects/demo/screenshots/<Commit SHA>/`。需要单独预览时运行 `npm start`，在浏览器打开 `http://127.0.0.1:4173`。

## 下一次交付

按 [DS-001 交接单](handoffs/DS-001.md) 在 WorkBuddy 的独立会话中明确传递任务。GitHub 接通后，将任务、PR、截图和审查报告同步到正式协作记录。
