---
name: sc2-replay-coach
description: Analyze StarCraft II .SC2Replay files and generate evidence-based replay review and build-order optimization Markdown documents. Use when a user asks to analyze, review, coach, or process a Replay, including the newest or an unprocessed Replay in an analysis workspace.
---

# SC2 Replay Coach

Use the Core Replay Tool for objective extraction, then apply the canonical coaching specification and knowledge base to produce two verified Markdown documents. Keep parser output separate from coaching conclusions.

The host supplies two roots:

- `workspaceRoot`: contains `replay/`, `replay_md/`, and `analysis/` for the current Codex project or Web job.
- `coreRoot`: contains this Skill, `prompts/`, and `knowledge-base/`. In the Codex adapter package, it is `../core`.

## Select the Replay

1. Use the Replay named by the user when specified.
2. Otherwise, enumerate `workspaceRoot/replay/*.SC2Replay` and select the newest Replay without matching final analysis.
3. Ask which Replay to use only when several candidates are equally plausible.
4. Default the target player to the losing player. Ask only when the objective report cannot establish the loser.

## Parse Objective Data

1. Call `parse_replay` with the Replay file name only.
2. Write or reuse `workspaceRoot/replay_md/<Replay name>.md`.
3. Never write coaching conclusions into `replay_md/`.
4. Read the complete Replay Markdown before drawing conclusions.

Read [references/tool-contracts.md](references/tool-contracts.md) for the parser contract.

## Load Coaching Context

1. Read `coreRoot/prompts/sc2-replay-coach.md` completely and treat it as the canonical analysis/output specification.
2. Identify the races, units, buildings, upgrades, and technology paths involved in the game.
3. Search `coreRoot/knowledge-base/version/` for the relevant version facts.
4. Search `coreRoot/knowledge-base/pro/`, `high-level/`, and `vs-ai/` only when their samples match the matchup and question.
5. Apply evidence priority: current Replay report, version facts, same-player matchup history, verified external samples, general advice.
6. Never use professional, high-level, or vs-AI samples to claim an event occurred in the current Replay.

## Compare Matchup History

1. Map the target and opponent races to `<target>v<opponent>` using `z`, `t`, or `p`.
2. Enumerate `workspaceRoot/analysis/<matchup>/` before writing.
3. Prefer complete history for the same target player, then other records in the same matchup.
4. Compare the opponent economy opening, first technology path, core units, and first divergence time.
5. Check whether the target player corrected or repeated previously identified problems.
6. State explicitly when the matchup has no historical sample.

## Generate Both Documents

Write exactly these documents unless explicit output paths are supplied:

```text
workspaceRoot/analysis/<matchup>/<Replay name>-<target player>-复盘.md
workspaceRoot/analysis/<matchup>/<Replay name>-<target player>-流程优化.md
```

Follow every required section in `coreRoot/prompts/sc2-replay-coach.md`.

- Explain why the game developed into a win or loss using timestamped evidence.
- Reconstruct and improve the player's actual build instead of replacing it with a generic build.
- Keep the documents complementary rather than duplicating content.
- Never overwrite documents belonging to a different Replay or player.

## Validate Before Finishing

1. Re-read both files.
2. Verify names, races, result, matchup directory, version, timestamps, values, unit names, and counter claims.
3. Verify mandatory sections exist and both documents agree on diagnosis and response plan.
4. Check the first six minutes of the optimized build for prohibited unexplained gaps.
5. Return only a concise summary, knowledge-base version, and links to both Markdown files.
