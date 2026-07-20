# SC2 AI Coach

这是一个使用 Bun workspace 管理的 monorepo：

```text
packages/core   Agent、Replay Tool、Canonical Skill、分析规范、独立知识库
packages/codex  Codex 薄适配、Replay MCP、录像与复盘结果
packages/web    页面与 HTTP 薄适配服务
```

## 安装

```powershell
bun install
```

## Codex 版

在 Codex 桌面端选择 `packages/codex` 作为项目，然后输入：

```text
分析最新录像
```

Codex 会通过该包的薄 Skill 和 Replay MCP 调用 `core` 中的统一 Skill、Tool、规范和知识库，并把两份结论写入 `packages/codex/analysis/`。

## Web 版

```powershell
bun run web
```

默认访问 `http://localhost:3000`。页面提交 Replay、OpenAI-compatible URL、Key 和 Model；Web 不实现分析逻辑，只调用 Core Agent，再展示和下载两份 Markdown。Key 仅用于当前请求，不写入任务元数据。

## Core 知识库

`packages/core/knowledge-base/` 独立维护：

- `version/`：版本单位、建筑、科技和克制事实。
- `pro/`：职业选手样本。
- `high-level/`：高玩天梯样本。
- `vs-ai/`：打人机标准流程和演示数据。
