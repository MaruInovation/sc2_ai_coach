# 星际争霸 II 分析知识库

知识库由 Core Agent 和 Codex Skill 共同使用，与分析提示词、Replay 原始报告和最终复盘分开维护。

## 目录

| 目录 | 内容 | 证据定位 |
| --- | --- | --- |
| `version/` | 当前版本单位、建筑、造价、生产时间、技能、科技线与克制关系 | 版本事实 |
| `pro/` | 职业选手 Replay、Build Order 与经过标注的流程样本 | 高质量参考，不等同于本局事实 |
| `high-level/` | 高玩天梯 Replay、对抗样本和可复现处理方式 | 实战参考 |
| `vs-ai/` | 打人机的标准流程、分段训练步骤和演示数据 | 训练基线 |

当前版本手册：[`version/星际争霸2_5.0.16b_三族单位建筑资料手册.md`](version/星际争霸2_5.0.16b_三族单位建筑资料手册.md)。

当前高玩索引：[`high-level/README.md`](high-level/README.md)。Life 虫族 Replay 基线见 [`high-level/life/zerg-build-families.md`](high-level/life/zerg-build-families.md)，样本索引与命名见 [`high-level/life/replay/README.md`](high-level/life/replay/README.md)。

## 数据规则

- Replay 报告回答“本局发生了什么”，优先级最高。
- `version/` 回答版本属性、科技前置和克制关系。
- `pro/` 与 `high-level/` 只能作为对照和改进依据，不能反推本局发生了什么。
- `vs-ai/` 用作标准流程演示和训练检查表，不应直接替代玩家本局实际流程。
- 每个样本至少记录来源、游戏版本、对抗、目标玩家种族、地图、关键时间点和适用条件。
- 外部样本与当前版本不一致时必须标注版本差异。

## 推荐样本元数据

```yaml
source: replay-or-url
version: 5.0.16b
matchup: zvp
player: example
map: example
category: pro | high-level | vs-ai
verified: true
```

长文档按 Markdown 二级、三级标题检索；表格应与所属单位、建筑或流程标题保留在同一段。
