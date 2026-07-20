# SC2 AI Coach Monorepo

## 包职责

- `packages/core/`：唯一核心，拥有 Agent、Replay Tool、Canonical Skill、分析规范和独立知识库。不得保存具体用户任务数据。
- `packages/codex/`：Codex 薄适配入口，只连接 Core Skill/Tool，并保存录像、客观报告和历史复盘。
- `packages/web/`：页面与 HTTP 薄适配入口，只收集 URL、Key、Model、Replay，调用 Core Agent，并展示/下载结果。

## Codex Replay 分析

用户要求分析 Replay 时，将 `packages/codex/` 视为工作目录，先读取 `packages/codex/AGENTS.md` 和该包的 `.agents/skills/sc2-replay-coach/SKILL.md`。适配 Skill 必须继续读取 `packages/core/skills/sc2-replay-coach/SKILL.md`，不要复制或分叉核心规则。

## 常用命令

```powershell
bun install
bun run web
bun run typecheck
```

人工解析 Codex 包中的录像：

```powershell
bun run core:parse -- packages/codex/replay/<名称>.SC2Replay packages/codex/replay_md/<名称>.md
```
