# SC2 AI Coach Codex 适配包

## 核心来源

- 唯一 Skill：`../core/skills/sc2-replay-coach/SKILL.md`。
- Replay Tool：`../core/src/tools/replay/`。
- 分析规范：`../core/prompts/sc2-replay-coach.md`。
- 知识库：`../core/knowledge-base/`。
- 当前包只保存 Codex 入口、Replay、客观报告和最终分析，不复制核心逻辑。

## 固定流水线

```text
replay/<名称>.SC2Replay
  -> sc2-replay MCP / Core Replay Tool
replay_md/<名称>.md
  -> Core Skill + Codex 分析
analysis/<目标种族>v<对手种族>/<名称>-<目标玩家>-复盘.md
analysis/<目标种族>v<对手种族>/<名称>-<目标玩家>-流程优化.md
```

## 执行要求

当用户要求分析 Replay 时：

1. 使用 `$sc2-replay-coach`，并完整读取它指向的 Core Skill。
2. 用户说“分析最新录像”时，选择 `replay/` 中最新且尚未完成两份文档的 Replay。
3. 调用 `parse_replay` Tool；报告缺失或过期时自动解析，否则复用。
4. 完整读取 `replay_md/<名称>.md`。
5. 完整读取 Core 分析规范，并按本局内容检索 `../core/knowledge-base/`。
6. 未指定目标玩家时分析失败方；无法判断失败方时再询问。
7. 先读取同对抗历史，比较对手开局、科技线、首次分叉以及目标玩家是否重复旧问题。
8. 生成复盘和流程优化两份 Markdown 到 `analysis/<对抗>/`。
9. 重新检查时间、数值、知识引用、章节完整性和两份文档的一致性。
10. 最终回复只给核心摘要、知识库版本和两份文档链接。

不要把 Codex 结论写进 `replay_md/`，不要把本包数据写入 `../core/`。

人工调试解析器：

```powershell
bun run ../core/src/tools/replay/index.ts replay/<名称>.SC2Replay replay_md/<名称>.md
```
