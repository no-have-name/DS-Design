# DS-Design

面向 DeepSeek V4.1 Flash 1214（DSFV41）的模块化设计技能项目。通过外部设计知识、工作流和视觉反馈，探索提升前端与 UI/UX 设计表现的方法。项目不进行模型微调。

## 当前进度

第一阶段正在验证真实协作链路。本地 Git、页面预览和 Playwright 桌面及移动端测试已运行成功。示例截图对应提交 `1f4080cee30100f8a5359bb9269e2785c3fba5ab`。Kimi 的独立设计交付、DeepSeek 的独立审查和 WorkBuddy GitHub Connector 权限仍待验证。

完整环境记录见 [阶段一核验](docs/phase-1.md)。

## 协作分工

| 角色 | 主要职责 |
| --- | --- |
| Codex | 协调任务、整合交付、核对证据并决定验收。未经明确授权不合并主分支。 |
| Kimi | 研究设计、制定方案，在独立分支实现并提交 PR。 |
| DeepSeek | 在独立会话中审查截图与代码版本，提交结构化报告，不修改设计代码。 |

GitHub 的 Issue、PR 和审查记录是正式协作记录。共享目录可用于明确交接，各会话需要主动读取任务文件。

## 本地运行

需要 Git、Node.js 和 npm。进入项目目录后执行

```powershell
npm ci
npx playwright install chromium
npm test
```

也可使用已安装的 Edge，在当前 PowerShell 会话设置 `$env:PLAYWRIGHT_CHANNEL='msedge'` 后运行 `npm test`。使用 Chrome 时设置为 `chrome`。测试要求页面与测试源文件已提交，以便截图关联提交 SHA。

运行 `npm start` 可在浏览器打开 `http://127.0.0.1:4173` 预览示例。截图和版本清单位于 `projects/demo/screenshots/<SHA>/`。

## 项目结构

```text
.github/                 Issue 和 PR 模板
docs/                    协作协议、审查模板和核验记录
handoffs/                独立会话交接文件
projects/demo/source/     示例页面
projects/demo/screenshots/  版本截图与清单
scripts/                 本地预览服务
tests/                   浏览器测试
```

模块化 Skill、设计知识库和基准测试将在真实协作验证后逐步完善。

## 交付与审查

1. Codex 创建带唯一任务 ID 和验收标准的 Issue。
2. Kimi 提交设计方案、实现和 PR，记录提交 SHA。
3. 在该提交运行测试，生成桌面和移动端截图。
4. DeepSeek 核对 PR、SHA 与截图，按[审查模板](docs/audit-template.md)提交证据和建议。
5. Codex 判断建议并安排修改。每次修改重新截图与审查，最多自动迭代三轮。

详见[协作协议](docs/collaboration.md)与 [DS-001 交接单](handoffs/DS-001.md)。

## 许可

项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)。该许可包含额外的排除条款和再分发保留要求。使用和分发前请阅读完整条款。
