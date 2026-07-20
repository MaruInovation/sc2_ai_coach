---
name: sc2-replay-coach
description: Analyze StarCraft II .SC2Replay files in the Codex package and generate evidence-based replay review and build-order optimization Markdown documents. Use when the user asks to analyze, review, coach, or process a Replay, including the newest Replay in replay/.
---

# SC2 Replay Coach Codex Adapter

Read and follow the canonical Core Skill at [packages/core/skills/sc2-replay-coach/SKILL.md](../../../../core/skills/sc2-replay-coach/SKILL.md) completely.

Use these host bindings:

- `workspaceRoot` is the current `packages/codex` directory.
- `coreRoot` is `../core`.
- `parse_replay` is provided by the project MCP server `sc2-replay`.

Do not duplicate or override the Core Skill workflow in this adapter.
