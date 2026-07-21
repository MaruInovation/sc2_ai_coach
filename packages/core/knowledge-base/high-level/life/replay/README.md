# Replay 索引与命名规范

高玩身份：Life（虫族）。本批 Replay 中的账号显示为 `<大李子军团> clo`。

## 命名

```text
<zvp|zvt|zvz>-<win|loss>-<中文流程或分支>-<两位序号>.SC2Replay
```

- 对抗只使用 `zvp`、`zvt`、`zvz`。
- 结果从 Life 的视角记录为 `win` 或 `loss`。
- 流程名使用中文，描述核心兵种或关键科技，不包含地图。
- 同一流程族的序号连续；即使结果不同也不重新编号。

## 样本索引

| 文件 | 地图 | 时长 | 结果 | 流程族 | 关键分类证据 |
| --- | --- | ---: | --- | --- | --- |
| `zvp/zvp-win-女王刺蛇感染-01.SC2Replay` | Rainfall LE | 10:02 | 胜 | `ZVP-QHI` | 1:02 基地，3:20 三基地，5:58 二本，7:05 刺蛇塔，7:31 感染塔 |
| `zvt/zvt-win-狗毒爆刺蛇-01.SC2Replay` | Rainfall LE | 09:35 | 胜 | `ZVT-LBH` | 3:27 三基地，4:32 毒爆塔，5:51 刺蛇塔，6:25 首批刺蛇 |
| `zvt/zvt-loss-狗毒爆刺蛇-02.SC2Replay` | Washout LE | 22:10 | 负 | `ZVT-LBH` | 2:59 三基地，5:02 毒爆塔，6:03 刺蛇塔，6:58 首批刺蛇 |
| `zvt/zvt-win-飞龙狗毒爆-01.SC2Replay` | Sanctuary III LE | 09:41 | 胜 | `ZVT-MLB` | 3:01 三基地，4:38 二本，5:36 飞龙塔，6:46 首批飞龙 |
| `zvt/zvt-loss-飞龙狗毒爆-02.SC2Replay` | Sanctuary III LE | 12:58 | 负 | `ZVT-MLB` | 3:23 三基地，4:06 二本，5:04 飞龙塔，6:49 首批飞龙 |
| `zvt/zvt-win-女王狗毒爆-01.SC2Replay` | Sanctuary III LE | 10:53 | 胜 | `ZVT-QLB` | 3:16 三基地，多女王小狗防守，6:06 毒爆塔，7:36 感染塔 |
| `zvt/zvt-win-女王狗毒爆-02.SC2Replay` | Washout LE | 10:18 | 胜 | `ZVT-QLB` | 3:12 三基地，多女王小狗防守，5:21 毒爆塔，7:52 感染塔 |
| `zvt/zvt-loss-女王狗毒爆-快三本雷兽-03.SC2Replay` | Sanctuary III LE | 12:46 | 负 | `ZVT-QLB/FHU` | 5:52 感染塔，6:30 三本，7:43 牛塔；是 `ZVT-QLB` 的快三本分支 |
| `zvz/zvz-win-血池优先转蟑螂-01.SC2Replay` | At Eternity's Edge LE | 11:28 | 胜 | `ZVZ-PFR` | 0:34 血池，1:47 基地，4:16 蟑螂房，4:48 二本 |
| `zvz/zvz-win-血池优先转蟑螂-02.SC2Replay` | Blackrock LE | 08:07 | 胜 | `ZVZ-PFR` | 0:33 血池，1:48 基地，4:13 蟑螂房，4:54 二本 |
| `zvz/zvz-win-快二本蟑螂-血池优先-01.SC2Replay` | Sanctuary III LE | 07:51 | 胜 | `ZVZ-FLR` | 血池优先，3:31 二本，3:53 蟑螂房，4:33 蟑螂速度 |
| `zvz/zvz-win-快二本蟑螂-基地优先-02.SC2Replay` | Sanctuary III LE | 07:03 | 胜 | `ZVZ-FLR` | 基地优先，3:17 二本，3:42 蟑螂房，4:25 蟑螂速度 |
| `zvz/zvz-win-狗毒爆转潜地蟑螂-01.SC2Replay` | Blackrock LE | 21:42 | 胜 | `ZVZ-LBR` | 1:15 基地，3:10 毒爆塔，5:27 蟑螂房，7:32 潜地移动，7:33 潜地 |

> 表中时间均为 Replay 报告中的下令时间。重复的建筑命令可能包含取消、重下或解析映射，不能据此直接声称多个建筑已经完成。

## Replay 身份校验

需要确认文件未被替换时，使用解析报告中的 Replay ID，而不是地图或文件名。当前 13 个 Replay 的版本均为 `5.0.15.97579`。

## 配套文档映射

每个 Replay 使用同一个基础文件名映射三层证据，不需要重新猜文件：

```text
replay/<对抗>/<名称>.SC2Replay
parsed/<对抗>/<名称>-客观解析.md
reviews/<对抗>/<名称>-虫族复盘.md
builds/<对抗>/<名称>-流程提取.md
```

详细标准流程和流程内局势判断位于 `standards/<对抗>/`。客观解析只保存事实；复盘、流程提取和标准判断不得写回 `parsed/`。
