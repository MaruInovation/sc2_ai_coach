import { createRequire } from "node:module";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";

import * as sc2reader from "@replaysremastered/sc2readerjs";

import type {
  BuildCommand,
  Engagement,
  EngagementLoss,
  ReplayResult,
} from "@replaysremastered/sc2readerjs";

const {
  loadBuildCommands,
  loadEcoTimeline,
  loadEngagements,
  loadReplaySummary,
} = sc2reader;

interface TrackerEvent {
  gameloop: number;
  eventType: string;
  payload: Record<string, unknown> | null;
}

interface ReplayDecodeContext {
  details?: { m_playerList?: unknown[] };
  header?: {
    m_useScaledTime?: boolean;
    m_version?: { m_baseBuild?: number };
  };
  protocol: {
    iterateTrackerEvents(
      contents: Uint8Array,
      options: { decode: "full"; eventTypes: string[] },
    ): Iterable<TrackerEvent>;
    iterateGameEvents(
      contents: Uint8Array,
      options: { decode: "full"; eventTypes: string[] },
    ): Iterable<TrackerEvent & { userId?: number }>;
  };
  readFile(name: string): Promise<Uint8Array>;
  close(): Promise<void>;
}

const require = createRequire(import.meta.url);
const { decodeReplay } = require(
  "@replaysremastered/sc2readerjs/src/replay/decode.js",
) as {
  decodeReplay(replayPath: string): Promise<ReplayDecodeContext>;
};
const { buildEventUserIdToPlayerIndexMap } = require(
  "@replaysremastered/sc2readerjs/src/replay/playerMapping.js",
) as {
  buildEventUserIdToPlayerIndexMap(
    context: ReplayDecodeContext,
    playerCount: number,
  ): Promise<Map<number, number>>;
};

/**
 * SC2 标准对战中的建筑产品名称。
 *
 * 解析库有时会因为 Ability 名称以 Build 开头，
 * 将 SiegeTank、Thor、Hellion 等单位判断成 building。
 *
 * 因此展示中文动作时，优先根据产品名称判断是否真的是建筑。
 */
const BUILDING_PRODUCTS = new Set([
  // Terran
  "Armory",
  "Barracks",
  "BarracksReactor",
  "BarracksTechLab",
  "Bunker",
  "CommandCenter",
  "EngineeringBay",
  "Factory",
  "FactoryReactor",
  "FactoryTechLab",
  "FusionCore",
  "GhostAcademy",
  "MissileTurret",
  "OrbitalCommand",
  "PlanetaryFortress",
  "Reactor",
  "Refinery",
  "SensorTower",
  "Starport",
  "StarportReactor",
  "StarportTechLab",
  "SupplyDepot",
  "TechLab",

  // Protoss
  "Assimilator",
  "CyberneticsCore",
  "DarkShrine",
  "FleetBeacon",
  "Forge",
  "Gateway",
  "Nexus",
  "PhotonCannon",
  "Pylon",
  "RoboticsBay",
  "RoboticsFacility",
  "ShieldBattery",
  "Stargate",
  "TemplarArchive",
  "TwilightCouncil",
  "WarpGate",

  // Zerg
  "BanelingNest",
  "CreepTumor",
  "EvolutionChamber",
  "Extractor",
  "GreaterSpire",
  "Hatchery",
  "Hive",
  "HydraliskDen",
  "InfestationPit",
  "Lair",
  "LurkerDen",
  "LurkerDenMP",
  "NydusNetwork",
  "NydusWorm",
  "RoachWarren",
  "SpawningPool",
  "SpineCrawler",
  "Spire",
  "SporeCrawler",
  "UltraliskCavern",
]);

/**
 * 这些异虫单位不是直接从幼虫孵化，
 * 而是由已有单位变形而来。
 */
const ZERG_UNIT_MORPHS = new Set([
  "Baneling",
  "BroodLord",
  "Lurker",
  "LurkerMP",
  "Overseer",
  "Ravager",
]);

interface ResourceSample {
  gameloop: number;
  mineralIncome: number;
  mineralBank: number;
  mineralSpent: number;
  vespeneIncome: number;
  vespeneBank: number;
  vespeneSpent: number;
}

interface ResourceTotals {
  minerals: number;
  vespene: number;
}

interface PlayerResourceBaseline {
  bank: ResourceTotals;
  accounted: ResourceTotals;
}

interface UnitInfo {
  is_army?: boolean;
  is_worker?: boolean;
  is_building?: boolean;
  minerals?: number;
  vespene?: number;
  supply?: number;
}

interface UnitState {
  unitTypeName: string | null;
  controlPlayerId: number | null;
  upkeepPlayerId: number | null;
  x: number | null;
  y: number | null;
  creatorAbilityName: string | null;
}

type PlayerArmyComposition = Map<number, Map<string, number>>;

interface TrackerTimelineEntry {
  gameloop: number;
  seconds: number;
  action: string;
  name: string;
  x: number | null;
  y: number | null;
  detail: string | null;
}

interface TrackerLossDetail {
  userId: number;
  seconds: number;
  unitTypeName: string;
  unitKind: "army" | "worker" | "building" | "other";
  minerals: number;
  vespene: number;
  supply: number;
  x: number;
  y: number;
  killerUserId: number | null;
  hallucination: boolean;
}

interface DetailedEngagement extends Engagement {
  localComposition: PlayerArmyComposition;
  allMapComposition: PlayerArmyComposition;
  lossDetails: Map<number, TrackerLossDetail[]>;
}

interface TrackerAnalysis {
  startingByPlayer: Array<Map<string, number>>;
  timelineByPlayer: TrackerTimelineEntry[][];
  tacticalEventsByPlayer: TrackerTimelineEntry[][];
  engagements: DetailedEngagement[];
  positionHistoryByTag: Map<
    string,
    Array<{ gameloop: number; x: number; y: number }>
  >;
  unitTypeNameByTag: Map<string, string>;
  unitTypeHistoryByTag: Map<
    string,
    Array<{ gameloop: number; unitTypeName: string }>
  >;
  unitOwnerByTag: Map<string, number>;
  unitBornGameloopByTag: Map<string, number>;
  unitDiedGameloopByTag: Map<string, number>;
}

type VisionConfidence = 1 | 2 | 3;

interface VisionPosition {
  x: number;
  y: number;
  confidence: VisionConfidence;
  source: "tracker" | "interpolation" | "last-known" | "command" | "static";
}

interface VisionTimelineSample {
  seconds: number;
  sourceUnits: number;
  highUnits: number;
  mediumUnits: number;
  lowUnits: number;
  unknownUnits: number;
  highCoverage: number;
  mediumCoverage: number;
  lowCoverage: number;
  totalCoverage: number;
}

interface EstimatedFirstSeen {
  unitTypeName: string;
  seconds: number;
  confidence: VisionConfidence;
}

interface PlayerVisionAnalysis {
  timeline: VisionTimelineSample[];
  firstSeen: EstimatedFirstSeen[];
  heatmapFileName: string;
  knownSightUnits: number;
  defaultSightUnits: number;
}

interface EstimatedVisionAnalysis {
  players: PlayerVisionAnalysis[];
  mapWidth: number;
  mapHeight: number;
  gridSize: number;
  sampleIntervalSeconds: number;
}

interface TargetContactSummary {
  count: number;
  first: TrackerTimelineEntry | null;
  last: TrackerTimelineEntry | null;
  targetUserIds: number[];
}

type CommandCategory =
  | "攻击"
  | "移动与阵型"
  | "生产与科技"
  | "经济与集结"
  | "技能与变形"
  | "基础目标指令"
  | "其他";

interface PlayerCommandEntry extends TrackerTimelineEntry {
  abilityLink: number | null;
  commandIndex: number | null;
  abilityName: string | null;
  commandName: string | null;
  category: CommandCategory;
  queued: boolean;
  targetKind: string;
  selectedTags: number[];
}

interface CameraSample {
  gameloop: number;
  seconds: number;
  x: number;
  y: number;
}

interface CameraWindow {
  startSeconds: number;
  endSeconds: number;
  samples: number;
  averageX: number;
  averageY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  pathDistance: number;
}

interface ControlGroupUsage {
  set: number;
  add: number;
  recall: number;
  other: number;
}

interface CommandAnalysis {
  commandsByPlayer: PlayerCommandEntry[][];
  contactsByPlayer: TargetContactSummary[];
  selectionEventsByPlayer: number[];
  controlGroupsByPlayer: Array<Map<number, ControlGroupUsage>>;
  cameraSamplesByPlayer: CameraSample[][];
  cameraWindowsByPlayer: CameraWindow[][];
  targetPointUpdatesByPlayer: number[];
  targetUnitUpdatesByPlayer: number[];
  baseBuild: number | null;
  abilityDataBuild: number | null;
}

function isDetailedEngagement(
  engagement: Engagement | DetailedEngagement,
): engagement is DetailedEngagement {
  return (
    "localComposition" in engagement &&
    engagement.localComposition instanceof Map &&
    "allMapComposition" in engagement &&
    engagement.allMapComposition instanceof Map &&
    "lossDetails" in engagement &&
    engagement.lossDetails instanceof Map
  );
}

const unitInfoByRace = require(
  "@replaysremastered/sc2readerjs/src/data/units/unit_info.json",
) as Record<string, Record<string, UnitInfo>>;

const unitInfo = new Map<string, UnitInfo>();

for (const raceUnits of Object.values(unitInfoByRace)) {
  for (const [unitName, info] of Object.entries(raceUnits)) {
    unitInfo.set(unitName.toLowerCase(), info);
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) {
    return "00:00";
  }

  const totalSeconds = Math.max(0, Math.floor(seconds));

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return [hours, minutes, secs]
      .map((value) => String(value).padStart(2, "0"))
      .join(":");
  }

  return [minutes, secs]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

/**
 * 将 replay 中的 UTC 时间转换成本机时区。
 */
function formatLocalDateTime(value: string | null): string {
  if (!value) {
    return "未知";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const formatted = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: timezone,
  }).format(date);

  return `${formatted}（${timezone}）`;
}

/**
 * 避免玩家名中的尖括号、星号等符号
 * 被 Markdown 当成 HTML 或格式标记。
 */
function escapeMarkdown(value: unknown): string {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\*/g, "\\*")
    .replace(/_/g, "\\_")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r?\n/g, " ");
}

function formatResult(result: ReplayResult | null): string {
  const labels: Record<ReplayResult, string> = {
    win: "胜利",
    loss: "失败",
    tie: "平局",
    undecided: "未决定",
    unknown: "未知",
  };

  return result ? labels[result] : "未知";
}

/**
 * SC2 tracker 中的 FoodUsed 和 FoodMade，
 * 在部分协议中使用 1/4096 定点数。
 *
 * 例如：
 *
 * 32768 / 4096 = 8
 * 53248 / 4096 = 13
 *
 * 同时兼容未来解析库已经归一化过的数值。
 */
function normalizeSupply(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  const normalized = Math.abs(value) >= 4096 ? value / 4096 : value;

  return Number(normalized.toFixed(1));
}

function numberFromStats(
  stats: Record<string, unknown>,
  field: string,
): number {
  const value = Number(stats[field] ?? 0);

  return Number.isFinite(value) ? value : 0;
}

/**
 * SC2 没有直接记录“累计消耗”，这里通过资源统计字段计算：
 * 当前已投入 + 正在投入 + 已损失 - 开局已有资产。
 *
 * 累计收入遵循资源守恒：当前存款 + 累计消耗 - 开局存款。
 */
function getAccountedResources(
  stats: Record<string, unknown>,
): ResourceTotals {
  const categories = ["Army", "Economy", "Technology"];
  const stages = ["UsedCurrent", "UsedInProgress", "Lost"];

  const sum = (resource: "Minerals" | "Vespene") =>
    stages.reduce(
      (stageTotal, stage) =>
        stageTotal +
        categories.reduce(
          (categoryTotal, category) =>
            categoryTotal +
            numberFromStats(
              stats,
              `m_scoreValue${resource}${stage}${category}`,
            ),
          0,
        ),
      0,
    );

  return {
    minerals: sum("Minerals"),
    vespene: sum("Vespene"),
  };
}

/**
 * 公共 API 的经济时间线暂未暴露资源字段，
 * 因此从同一份 SPlayerStatsEvent 中补充读取。
 */
async function loadResourceTimeline(
  replayPath: string,
): Promise<Array<Map<number, ResourceSample>>> {
  const context = await decodeReplay(replayPath);

  try {
    const trackerEvents = await context.readFile("replay.tracker.events");
    const playerCount = context.details?.m_playerList?.length ?? 0;
    const timeline = Array.from(
      { length: playerCount },
      () => new Map<number, ResourceSample>(),
    );
    const baselines = new Map<number, PlayerResourceBaseline>();
    const playerStatsEvent = "NNet.Replay.Tracker.SPlayerStatsEvent";

    for (const event of context.protocol.iterateTrackerEvents(trackerEvents, {
      decode: "full",
      eventTypes: [playerStatsEvent],
    })) {
      if (event.eventType !== playerStatsEvent || !event.payload) continue;

      const playerId = Number(event.payload.m_playerId ?? -1);
      const userId = playerId - 1;
      const playerTimeline = timeline[userId];
      const stats = event.payload.m_stats;

      if (!playerTimeline || !stats || typeof stats !== "object") continue;

      const typedStats = stats as Record<string, unknown>;
      const bank = {
        minerals: numberFromStats(
          typedStats,
          "m_scoreValueMineralsCurrent",
        ),
        vespene: numberFromStats(typedStats, "m_scoreValueVespeneCurrent"),
      };
      const accounted = getAccountedResources(typedStats);
      const baseline = baselines.get(userId) ?? { bank, accounted };

      baselines.set(userId, baseline);

      const mineralSpent = Math.max(
        0,
        accounted.minerals - baseline.accounted.minerals,
      );
      const vespeneSpent = Math.max(
        0,
        accounted.vespene - baseline.accounted.vespene,
      );

      playerTimeline.set(event.gameloop, {
        gameloop: event.gameloop,
        mineralIncome: Math.max(
          0,
          bank.minerals + mineralSpent - baseline.bank.minerals,
        ),
        mineralBank: bank.minerals,
        mineralSpent,
        vespeneIncome: Math.max(
          0,
          bank.vespene + vespeneSpent - baseline.bank.vespene,
        ),
        vespeneBank: bank.vespene,
        vespeneSpent,
      });
    }

    return timeline;
  } finally {
    await context.close();
  }
}

function decodeUnitTypeName(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }

  if (!(value instanceof Uint8Array)) {
    return null;
  }

  const bytes = Buffer.from(value);
  const nulIndex = bytes.indexOf(0);

  return bytes.subarray(0, nulIndex >= 0 ? nulIndex : undefined).toString("utf8");
}

function getUnitTag(payload: Record<string, unknown>): string | null {
  const tagIndex = Number(payload.m_unitTagIndex ?? -1);
  const tagRecycle = Number(payload.m_unitTagRecycle ?? -1);

  if (!Number.isFinite(tagIndex) || tagIndex < 0) return null;
  if (!Number.isFinite(tagRecycle) || tagRecycle < 0) return null;

  return `${tagIndex}:${tagRecycle}`;
}

function emptyEngagementLoss(): EngagementLoss {
  return { count: 0, minerals: 0, vespene: 0, supply: 0 };
}

function addEngagementLoss(
  target: EngagementLoss,
  detail: TrackerLossDetail,
): void {
  target.count += 1;
  target.minerals += detail.minerals;
  target.vespene += detail.vespene;
  target.supply += detail.supply;
}

function getUnitKind(info: UnitInfo | undefined): TrackerLossDetail["unitKind"] {
  if (info?.is_worker) return "worker";
  if (info?.is_building) return "building";
  if (info?.is_army) return "army";
  return "other";
}

function isHallucination(unit: UnitState): boolean {
  return unit.creatorAbilityName?.startsWith("Hallucination") ?? false;
}

function isTemporaryAbility(abilityName: string | null): boolean {
  if (!abilityName) return false;

  return [
    "Hallucination",
    "CalldownMULE",
    "KD8Charge",
    "ForceField",
    "AdeptPhaseShift",
    "AutoTurret",
    "SpawnChangeling",
    "SpawnLocust",
  ].some((prefix) => abilityName.startsWith(prefix));
}

function gameLoopsToSeconds(gameloop: number, useScaledTime: boolean): number {
  return gameloop / (useScaledTime ? 22.4 : 16);
}

function getOwnerUserId(unit: UnitState): number | null {
  const playerId = unit.upkeepPlayerId ?? unit.controlPlayerId;

  return playerId != null && playerId > 0 ? playerId - 1 : null;
}

async function loadAbilityNames(baseBuild: number): Promise<{
  names: Map<number, string>;
  dataBuild: number | null;
}> {
  const abilitiesRoot = join(
    import.meta.dir,
    "node_modules",
    "@replaysremastered",
    "sc2readerjs",
    "src",
    "data",
    "abilities",
  );
  const buildsDirectory = join(abilitiesRoot, "builds");
  const parse = async (path: string) => {
    const result = new Map<number, string>();
    const text = await readFile(path, "utf8");

    for (const line of text.split(/\r?\n/)) {
      const comma = line.indexOf(",");

      if (comma <= 0) continue;

      const id = Number(line.slice(0, comma));
      const name = line.slice(comma + 1);

      if (Number.isFinite(id) && name) result.set(id, name);
    }

    return result;
  };
  const result = await parse(join(buildsDirectory, "base.csv"));
  const builds = (await readdir(buildsDirectory))
    .map((name) => Number(name.match(/^(\d+)\.csv$/)?.[1] ?? NaN))
    .filter((build) => Number.isFinite(build) && build <= baseBuild)
    .sort((a, b) => b - a);
  const fallbackBuild = builds[0];

  if (fallbackBuild != null) {
    const overlay = await parse(join(buildsDirectory, `${fallbackBuild}.csv`));

    for (const [id, name] of overlay) result.set(id, name);
  }

  return { names: result, dataBuild: fallbackBuild ?? null };
}

async function loadAbilityCommands(): Promise<Map<string, string[]>> {
  const path = join(
    import.meta.dir,
    "node_modules",
    "@replaysremastered",
    "sc2readerjs",
    "src",
    "data",
    "abilities",
    "lookup.csv",
  );
  const result = new Map<string, string[]>();
  const text = await readFile(path, "utf8");

  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;

    const fields = line.split(",");
    const abilityName = fields.shift();

    if (abilityName) result.set(abilityName, fields);
  }

  return result;
}

function decodeCommandTarget(data: unknown): {
  x: number | null;
  y: number | null;
  detail: string | null;
  targetUserId: number | null;
  kind: string;
} {
  if (!data || typeof data !== "object") {
    return {
      x: null,
      y: null,
      detail: null,
      targetUserId: null,
      kind: "None",
    };
  }

  const record = data as Record<string, unknown>;
  const kind = Object.keys(record)[0];
  const rawValue = kind ? record[kind] : null;
  const value =
    rawValue && typeof rawValue === "object"
      ? (rawValue as Record<string, unknown>)
      : null;

  if (!kind || !value) {
    return {
      x: null,
      y: null,
      detail: null,
      targetUserId: null,
      kind: kind ?? "None",
    };
  }

  const pointValue =
    kind === "TargetUnit" && value.m_snapshotPoint
      ? (value.m_snapshotPoint as Record<string, unknown>)
      : value;
  const rawX = Number(pointValue.x ?? NaN);
  const rawY = Number(pointValue.y ?? NaN);
  const x = Number.isFinite(rawX) ? rawX / 4096 : null;
  const y = Number.isFinite(rawY) ? rawY / 4096 : null;

  if (kind === "TargetUnit") {
    const targetPlayerId = Number(
      value.m_snapshotUpkeepPlayerId ?? value.m_snapshotControlPlayerId ?? NaN,
    );
    const encodedTag = Number(value.m_tag ?? NaN);
    const target = [
      Number.isFinite(targetPlayerId) && targetPlayerId > 0
        ? `目标玩家ID ${targetPlayerId}`
        : null,
      Number.isFinite(encodedTag) ? `目标Tag ${encodedTag}` : null,
    ].filter((item): item is string => item != null);

    return {
      x,
      y,
      detail: target.join("，") || "单位目标",
      targetUserId:
        Number.isFinite(targetPlayerId) && targetPlayerId > 0
          ? targetPlayerId - 1
          : null,
      kind,
    };
  }

  return {
    x,
    y,
    detail: kind === "TargetPoint" ? "地点目标" : kind,
    targetUserId: null,
    kind,
  };
}

function classifyCommand(
  abilityName: string | null,
  commandName: string | null,
  targetKind: string,
): CommandCategory {
  const combined = `${abilityName ?? ""} ${commandName ?? ""}`.toLowerCase();

  if (/attack|scanmove|focusfire|yoink|abduct|blindingcloud/.test(combined)) {
    return "攻击";
  }

  if (/move|patrol|holdposition|stop|turn/.test(combined)) {
    return "移动与阵型";
  }

  if (/train|build|warpin|research|evolve|upgrade/.test(combined)) {
    return "生产与科技";
  }

  if (/harvest|gather|returncargo|rally|setworker|mule/.test(combined)) {
    return "经济与集结";
  }

  if (abilityName || commandName) {
    return "技能与变形";
  }

  if (targetKind === "TargetPoint" || targetKind === "TargetUnit") {
    return "基础目标指令";
  }

  return "其他";
}

function applySelectionDelta(
  current: number[],
  delta: Record<string, unknown>,
): number[] {
  const removeMask = delta.m_removeMask;
  let selected = [...current];

  if (removeMask && typeof removeMask === "object") {
    const mask = removeMask as Record<string, unknown>;
    const kind = Object.keys(mask)[0];
    const value = kind ? mask[kind] : null;

    if (kind === "ZeroIndices" && Array.isArray(value)) {
      const keep = new Set(value.map(Number));
      selected = selected.filter((_, index) => keep.has(index));
    } else if (kind === "OneIndices" && Array.isArray(value)) {
      const remove = new Set(value.map(Number));
      selected = selected.filter((_, index) => !remove.has(index));
    } else if (kind === "Mask" && value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const length = Number(record.length ?? 0);
      const data = BigInt(record.data as bigint | number | string);

      selected = selected.filter((_, index) => {
        if (index >= length) return true;
        // BitPacked decoder keeps the first mask bit in the most-significant
        // position, so selection index 0 maps to bit (length - 1).
        return ((data >> BigInt(length - 1 - index)) & 1n) === 0n;
      });
    }
  }

  const added = Array.isArray(delta.m_addUnitTags)
    ? delta.m_addUnitTags.map(Number).filter(Number.isFinite)
    : [];

  for (const tag of added) {
    if (!selected.includes(tag)) selected.push(tag);
  }

  return selected;
}

function buildCameraWindows(
  samples: CameraSample[],
  intervalSeconds = 30,
): CameraWindow[] {
  const groups = new Map<number, CameraSample[]>();

  for (const sample of samples) {
    const bucket = Math.floor(sample.seconds / intervalSeconds);
    const group = groups.get(bucket) ?? [];
    group.push(sample);
    groups.set(bucket, group);
  }

  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bucket, group]) => {
      let pathDistance = 0;

      for (let index = 1; index < group.length; index += 1) {
        const previous = group[index - 1];
        const current = group[index];

        if (!previous || !current) continue;
        pathDistance += Math.hypot(current.x - previous.x, current.y - previous.y);
      }

      const xs = group.map((sample) => sample.x);
      const ys = group.map((sample) => sample.y);

      return {
        startSeconds: bucket * intervalSeconds,
        endSeconds: (bucket + 1) * intervalSeconds,
        samples: group.length,
        averageX: xs.reduce((sum, value) => sum + value, 0) / xs.length,
        averageY: ys.reduce((sum, value) => sum + value, 0) / ys.length,
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        pathDistance,
      };
    });
}

/**
 * 完整读取玩家操作流。基础命令、生产、技能、选中、编队和镜头均保留，
 * 不再用“战术”白名单丢弃 Move/Attack/Smart 等常见操作。
 */
async function loadPlayerOperations(
  replayPath: string,
  playerCount: number,
): Promise<CommandAnalysis> {
  const context = await decodeReplay(replayPath);

  try {
    const baseBuild = Number(context.header?.m_version?.m_baseBuild ?? NaN);

    if (!Number.isFinite(baseBuild)) {
      return {
        commandsByPlayer: Array.from({ length: playerCount }, () => []),
        contactsByPlayer: Array.from({ length: playerCount }, () => ({
          count: 0,
          first: null,
          last: null,
          targetUserIds: [],
        })),
        selectionEventsByPlayer: Array(playerCount).fill(0),
        controlGroupsByPlayer: Array.from({ length: playerCount }, () => new Map()),
        cameraSamplesByPlayer: Array.from({ length: playerCount }, () => []),
        cameraWindowsByPlayer: Array.from({ length: playerCount }, () => []),
        targetPointUpdatesByPlayer: Array(playerCount).fill(0),
        targetUnitUpdatesByPlayer: Array(playerCount).fill(0),
        baseBuild: null,
        abilityDataBuild: null,
      };
    }

    const [abilityData, abilityCommands, playerMapping, gameEvents] =
      await Promise.all([
        loadAbilityNames(baseBuild),
        loadAbilityCommands(),
        buildEventUserIdToPlayerIndexMap(context, playerCount),
        context.readFile("replay.game.events"),
      ]);
    const commandsByPlayer = Array.from(
      { length: playerCount },
      (): PlayerCommandEntry[] => [],
    );
    const contactsByPlayer = Array.from(
      { length: playerCount },
      (): TargetContactSummary => ({
        count: 0,
        first: null,
        last: null,
        targetUserIds: [],
      }),
    );
    const commandEvent = "NNet.Game.SCmdEvent";
    const selectionEvent = "NNet.Game.SSelectionDeltaEvent";
    const controlGroupEvent = "NNet.Game.SControlGroupUpdateEvent";
    const cameraEvent = "NNet.Game.SCameraUpdateEvent";
    const targetPointUpdateEvent = "NNet.Game.SCmdUpdateTargetPointEvent";
    const targetUnitUpdateEvent = "NNet.Game.SCmdUpdateTargetUnitEvent";
    const wantedTypes = [
      commandEvent,
      selectionEvent,
      controlGroupEvent,
      cameraEvent,
      targetPointUpdateEvent,
      targetUnitUpdateEvent,
    ];
    const useScaledTime = Boolean(context.header?.m_useScaledTime);
    const selections = Array.from({ length: playerCount }, (): number[] => []);
    const controlGroupSelections = Array.from(
      { length: playerCount },
      (): Map<number, number[]> => new Map(),
    );
    const selectionEventsByPlayer = Array(playerCount).fill(0) as number[];
    const controlGroupsByPlayer = Array.from(
      { length: playerCount },
      (): Map<number, ControlGroupUsage> => new Map(),
    );
    const cameraSamplesByPlayer = Array.from(
      { length: playerCount },
      (): CameraSample[] => [],
    );
    const targetPointUpdatesByPlayer = Array(playerCount).fill(0) as number[];
    const targetUnitUpdatesByPlayer = Array(playerCount).fill(0) as number[];

    for (const event of context.protocol.iterateGameEvents(gameEvents, {
      decode: "full",
      eventTypes: wantedTypes,
    })) {
      if (!event.payload || event.userId == null) continue;

      const playerIndex = playerMapping.get(event.userId);

      if (playerIndex == null) continue;

      if (event.eventType === selectionEvent) {
        selectionEventsByPlayer[playerIndex] =
          (selectionEventsByPlayer[playerIndex] ?? 0) + 1;
        const groupId = Number(event.payload.m_controlGroupId ?? 10);
        const delta = event.payload.m_delta;

        if (!delta || typeof delta !== "object") continue;
        const current = groupId === 10
          ? (selections[playerIndex] ?? [])
          : (controlGroupSelections[playerIndex]?.get(groupId) ?? []);
        const updated = applySelectionDelta(
          current,
          delta as Record<string, unknown>,
        );

        if (groupId === 10) selections[playerIndex] = updated;
        else controlGroupSelections[playerIndex]?.set(groupId, updated);
        continue;
      }

      if (event.eventType === controlGroupEvent) {
        const groupId = Number(event.payload.m_controlGroupIndex ?? -1);
        const updateType = Number(event.payload.m_controlGroupUpdate ?? -1);

        if (!Number.isFinite(groupId) || groupId < 0) continue;
        const usageMap = controlGroupsByPlayer[playerIndex];
        const usage = usageMap?.get(groupId) ?? {
          set: 0,
          add: 0,
          recall: 0,
          other: 0,
        };
        const affectedSelection = applySelectionDelta(
          selections[playerIndex] ?? [],
          {
            m_removeMask: event.payload.m_mask,
            m_addUnitTags: [],
          },
        );

        if (updateType === 0) {
          usage.set += 1;
          controlGroupSelections[playerIndex]?.set(
            groupId,
            affectedSelection,
          );
        } else if (updateType === 1) {
          usage.add += 1;
          const existing = controlGroupSelections[playerIndex]?.get(groupId) ?? [];
          const merged = [...new Set([...existing, ...affectedSelection])];
          controlGroupSelections[playerIndex]?.set(groupId, merged);
        } else if (updateType === 2) {
          usage.recall += 1;
          selections[playerIndex] = [
            ...(controlGroupSelections[playerIndex]?.get(groupId) ?? []),
          ];
        } else {
          usage.other += 1;
        }

        usageMap?.set(groupId, usage);
        continue;
      }

      if (event.eventType === cameraEvent) {
        const point = event.payload.m_target;

        if (!point || typeof point !== "object") continue;
        const target = point as Record<string, unknown>;
        const rawX = Number(target.x ?? NaN);
        const rawY = Number(target.y ?? NaN);

        if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;
        cameraSamplesByPlayer[playerIndex]?.push({
          gameloop: event.gameloop,
          seconds: gameLoopsToSeconds(event.gameloop, useScaledTime),
          x: rawX / 256,
          y: rawY / 256,
        });
        continue;
      }

      if (event.eventType === targetPointUpdateEvent) {
        targetPointUpdatesByPlayer[playerIndex] =
          (targetPointUpdatesByPlayer[playerIndex] ?? 0) + 1;
        continue;
      }

      if (event.eventType === targetUnitUpdateEvent) {
        targetUnitUpdatesByPlayer[playerIndex] =
          (targetUnitUpdatesByPlayer[playerIndex] ?? 0) + 1;
        continue;
      }

      if (event.eventType !== commandEvent) continue;

      const ability = event.payload.m_abil;
      const typedAbility =
        ability && typeof ability === "object"
          ? (ability as Record<string, unknown>)
          : null;
      const rawAbilityLink = Number(typedAbility?.m_abilLink ?? NaN);
      const rawCommandIndex = Number(typedAbility?.m_abilCmdIndex ?? NaN);
      const abilityLink = Number.isFinite(rawAbilityLink) ? rawAbilityLink : null;
      const commandIndex = Number.isFinite(rawCommandIndex) ? rawCommandIndex : null;
      const abilityName = abilityLink == null
        ? null
        : (abilityData.names.get(abilityLink) ?? null);
      const commandName = abilityName && commandIndex != null
        ? (abilityCommands.get(abilityName)?.[commandIndex] ?? null)
        : null;

      const target = decodeCommandTarget(event.payload.m_data);
      const seconds = gameLoopsToSeconds(event.gameloop, useScaledTime);
      const cmdFlags = Number(event.payload.m_cmdFlags ?? 0);
      const fallbackName = target.kind === "TargetUnit"
        ? "基础单位目标指令（Ability 未记录）"
        : target.kind === "TargetPoint"
          ? "基础地点目标指令（Ability 未记录）"
          : "基础指令（Ability 未记录）";
      const name = commandName ?? abilityName ?? fallbackName;
      const entry: PlayerCommandEntry = {
        gameloop: event.gameloop,
        seconds,
        action: "玩家指令",
        name,
        x: target.x,
        y: target.y,
        detail: target.detail,
        abilityLink,
        commandIndex,
        abilityName,
        commandName,
        category: classifyCommand(abilityName, commandName, target.kind),
        queued: (cmdFlags & 0x2) !== 0,
        targetKind: target.kind,
        selectedTags: [...(selections[playerIndex] ?? [])],
      };

      commandsByPlayer[playerIndex]?.push(entry);

      if (
        target.targetUserId != null &&
        target.targetUserId !== playerIndex &&
        target.targetUserId >= 0 &&
        target.targetUserId < playerCount
      ) {
        const contact = contactsByPlayer[playerIndex];
        const contactEntry: TrackerTimelineEntry = {
          gameloop: event.gameloop,
          seconds,
          action: "对敌方单位目标指令",
          name,
          x: target.x,
          y: target.y,
          detail: target.detail,
        };

        if (contact) {
          contact.count += 1;
          contact.first ??= contactEntry;
          contact.last = contactEntry;
          if (!contact.targetUserIds.includes(target.targetUserId)) {
            contact.targetUserIds.push(target.targetUserId);
          }
        }
      }
    }

    const cameraWindowsByPlayer = cameraSamplesByPlayer.map((samples) =>
      buildCameraWindows(samples)
    );

    return {
      commandsByPlayer,
      contactsByPlayer,
      selectionEventsByPlayer,
      controlGroupsByPlayer,
      cameraSamplesByPlayer,
      cameraWindowsByPlayer,
      targetPointUpdatesByPlayer,
      targetUnitUpdatesByPlayer,
      baseBuild,
      abilityDataBuild: abilityData.dataBuild,
    };
  } finally {
    await context.close();
  }
}

/**
 * Tracker 事件补充三类公共 API 没有直接暴露的信息：
 * 1. 实际单位出生、建筑开工/完工、升级完成和召唤事件；
 * 2. 交战开始时基于最近位置采样的附近/全图部队组成；
 * 3. 逐单位死亡、击杀方和正确造价，并排除幻象的虚假资源价值。
 */
async function loadTrackerAnalysis(
  replayPath: string,
  rawEngagements: Engagement[],
  playerCount: number,
): Promise<TrackerAnalysis> {
  const context = await decodeReplay(replayPath);

  try {
    const trackerEvents = await context.readFile("replay.tracker.events");
    const useScaledTime = Boolean(context.header?.m_useScaledTime);
    const unitBorn = "NNet.Replay.Tracker.SUnitBornEvent";
    const unitInit = "NNet.Replay.Tracker.SUnitInitEvent";
    const unitDone = "NNet.Replay.Tracker.SUnitDoneEvent";
    const unitTypeChange = "NNet.Replay.Tracker.SUnitTypeChangeEvent";
    const unitOwnerChange = "NNet.Replay.Tracker.SUnitOwnerChangeEvent";
    const unitDied = "NNet.Replay.Tracker.SUnitDiedEvent";
    const unitPositions = "NNet.Replay.Tracker.SUnitPositionsEvent";
    const upgrade = "NNet.Replay.Tracker.SUpgradeEvent";
    const wantedTypes = [
      unitBorn,
      unitInit,
      unitDone,
      unitTypeChange,
      unitOwnerChange,
      unitDied,
      unitPositions,
      upgrade,
    ];
    const events = Array.from(
      context.protocol.iterateTrackerEvents(trackerEvents, {
        decode: "full",
        eventTypes: wantedTypes,
      }),
    ).filter((event) => event.payload && wantedTypes.includes(event.eventType));
    const timelineByPlayer = Array.from(
      { length: playerCount },
      (): TrackerTimelineEntry[] => [],
    );
    const startingByPlayer = Array.from(
      { length: playerCount },
      (): Map<string, number> => new Map(),
    );
    const tacticalEventsByPlayer = Array.from(
      { length: playerCount },
      (): TrackerTimelineEntry[] => [],
    );
    const deaths: TrackerLossDetail[] = [];
    const units = new Map<string, UnitState>();
    const currentTagByIndex = new Map<number, string>();
    const positionHistoryByTag = new Map<
      string,
      Array<{ gameloop: number; x: number; y: number }>
    >();
    const unitTypeNameByTag = new Map<string, string>();
    const unitTypeHistoryByTag = new Map<
      string,
      Array<{ gameloop: number; unitTypeName: string }>
    >();
    const unitOwnerByTag = new Map<string, number>();
    const unitBornGameloopByTag = new Map<string, number>();
    const unitDiedGameloopByTag = new Map<string, number>();

    const recordPosition = (
      tag: string,
      gameloop: number,
      x: number | null,
      y: number | null,
    ) => {
      if (x == null || y == null) return;

      const history = positionHistoryByTag.get(tag) ?? [];
      const last = history.at(-1);

      if (!last || last.gameloop !== gameloop || last.x !== x || last.y !== y) {
        history.push({ gameloop, x, y });
        positionHistoryByTag.set(tag, history);
      }
    };

    const addTimeline = (
      userId: number | null,
      entry: TrackerTimelineEntry,
      tactical = false,
    ) => {
      if (userId == null || userId < 0 || userId >= playerCount) return;

      const destination = tactical
        ? tacticalEventsByPlayer[userId]
        : timelineByPlayer[userId];

      destination?.push(entry);
    };

    const updateUnit = (
      payload: Record<string, unknown>,
      gameloop: number,
    ): UnitState | null => {
      const tag = getUnitTag(payload);

      if (!tag) return null;

      const existing = units.get(tag) ?? {
        unitTypeName: null,
        controlPlayerId: null,
        upkeepPlayerId: null,
        x: null,
        y: null,
        creatorAbilityName: null,
      };
      const unitTypeName = decodeUnitTypeName(payload.m_unitTypeName);
      const creatorAbilityName = decodeUnitTypeName(payload.m_creatorAbilityName);
      const creatorTagIndex = Number(payload.m_creatorUnitTagIndex ?? NaN);
      const creatorTagRecycle = Number(payload.m_creatorUnitTagRecycle ?? NaN);
      const creator =
        Number.isFinite(creatorTagIndex) && Number.isFinite(creatorTagRecycle)
          ? units.get(`${creatorTagIndex}:${creatorTagRecycle}`)
          : null;
      const controlPlayerId = Number(payload.m_controlPlayerId ?? NaN);
      const upkeepPlayerId = Number(payload.m_upkeepPlayerId ?? NaN);
      const x = Number(payload.m_x ?? NaN);
      const y = Number(payload.m_y ?? NaN);
      const state: UnitState = {
        unitTypeName: unitTypeName ?? existing.unitTypeName,
        controlPlayerId: Number.isFinite(controlPlayerId) && controlPlayerId > 0
          ? controlPlayerId
          : (creator?.controlPlayerId ?? existing.controlPlayerId),
        upkeepPlayerId: Number.isFinite(upkeepPlayerId) && upkeepPlayerId > 0
          ? upkeepPlayerId
          : (creator?.upkeepPlayerId ?? existing.upkeepPlayerId),
        x: Number.isFinite(x) ? x : existing.x,
        y: Number.isFinite(y) ? y : existing.y,
        creatorAbilityName:
          creatorAbilityName ?? existing.creatorAbilityName,
      };

      units.set(tag, state);

      if (state.unitTypeName) {
        unitTypeNameByTag.set(tag, state.unitTypeName);
        const history = unitTypeHistoryByTag.get(tag) ?? [];
        const last = history.at(-1);

        if (!last || last.unitTypeName !== state.unitTypeName) {
          history.push({ gameloop, unitTypeName: state.unitTypeName });
          unitTypeHistoryByTag.set(tag, history);
        }
      }

      const ownerUserId = getOwnerUserId(state);

      if (ownerUserId != null) unitOwnerByTag.set(tag, ownerUserId);

      const tagIndex = Number(payload.m_unitTagIndex ?? NaN);

      if (Number.isFinite(tagIndex)) currentTagByIndex.set(tagIndex, tag);

      return state;
    };

    const updatePositions = (
      payload: Record<string, unknown>,
      gameloop: number,
      shouldRecord = true,
    ) => {
      let unitIndex = Number(payload.m_firstUnitIndex ?? NaN);
      const items = payload.m_items;

      if (!Number.isFinite(unitIndex) || !Array.isArray(items)) return;

      for (let index = 0; index + 2 < items.length; index += 3) {
        unitIndex += Number(items[index] ?? 0);

        const x = Number(items[index + 1] ?? NaN);
        const y = Number(items[index + 2] ?? NaN);
        const tag = currentTagByIndex.get(unitIndex);
        const unit = tag ? units.get(tag) : null;

        if (!unit || !Number.isFinite(x) || !Number.isFinite(y)) continue;

        unit.x = x;
        unit.y = y;

        if (tag && shouldRecord) recordPosition(tag, gameloop, x, y);
      }
    };

    for (const event of events) {
      const payload = event.payload;

      if (!payload) continue;

      const seconds = gameLoopsToSeconds(event.gameloop, useScaledTime);

      if (event.eventType === unitPositions) {
        updatePositions(payload, event.gameloop);
        continue;
      }

      if (event.eventType === upgrade) {
        const playerId = Number(payload.m_playerId ?? -1);
        const upgradeName = decodeUnitTypeName(payload.m_upgradeTypeName);

        if (upgradeName && !upgradeName.startsWith("Spray")) {
          addTimeline(playerId > 0 ? playerId - 1 : null, {
            gameloop: event.gameloop,
            seconds,
            action: "升级完成",
            name: upgradeName,
            x: null,
            y: null,
            detail: null,
          });
        }

        continue;
      }

      const tag = getUnitTag(payload);
      const previous = tag ? units.get(tag) : null;

      if (event.eventType === unitDied) {
        if (!tag || !previous?.unitTypeName) continue;

        unitDiedGameloopByTag.set(tag, event.gameloop);

        const userId = getOwnerUserId(previous);
        const x = Number(payload.m_x ?? previous.x ?? NaN);
        const y = Number(payload.m_y ?? previous.y ?? NaN);
        const info = unitInfo.get(previous.unitTypeName.toLowerCase());
        const hallucination = isHallucination(previous);
        const killerPlayerId = Number(payload.m_killerPlayerId ?? NaN);

        if (userId != null && Number.isFinite(x) && Number.isFinite(y)) {
          recordPosition(tag, event.gameloop, x, y);
          deaths.push({
            userId,
            seconds,
            unitTypeName: previous.unitTypeName,
            unitKind: getUnitKind(info),
            minerals: hallucination ? 0 : Number(info?.minerals ?? 0),
            vespene: hallucination ? 0 : Number(info?.vespene ?? 0),
            supply: hallucination ? 0 : Number(info?.supply ?? 0),
            x,
            y,
            killerUserId:
              Number.isFinite(killerPlayerId) && killerPlayerId > 0
                ? killerPlayerId - 1
                : null,
            hallucination,
          });
        }

        units.delete(tag);

        const tagIndex = Number(payload.m_unitTagIndex ?? NaN);

        if (Number.isFinite(tagIndex)) currentTagByIndex.delete(tagIndex);

        continue;
      }

      const state = updateUnit(payload, event.gameloop);

      if (!state?.unitTypeName) continue;

      if (
        tag &&
        (event.eventType === unitBorn || event.eventType === unitInit) &&
        !unitBornGameloopByTag.has(tag)
      ) {
        unitBornGameloopByTag.set(tag, event.gameloop);
      }

      const userId = getOwnerUserId(state);
      const info = unitInfo.get(state.unitTypeName.toLowerCase());
      const position = {
        x: state.x,
        y: state.y,
      };

      if (tag) recordPosition(tag, event.gameloop, state.x, state.y);

      if (event.eventType === unitBorn && event.gameloop === 0 && info) {
        const startingUnits = userId == null ? null : startingByPlayer[userId];

        if (startingUnits) {
          startingUnits.set(
            state.unitTypeName,
            (startingUnits.get(state.unitTypeName) ?? 0) + 1,
          );
        }
      }

      if (event.eventType === unitInit && info?.is_building) {
        addTimeline(userId, {
          gameloop: event.gameloop,
          seconds,
          action: "开始建造",
          name: state.unitTypeName,
          ...position,
          detail: null,
        });
      } else if (event.eventType === unitBorn && event.gameloop > 0) {
        const temporary = isTemporaryAbility(state.creatorAbilityName);
        const entry: TrackerTimelineEntry = {
          gameloop: event.gameloop,
          seconds,
          action: temporary ? "技能生成" : "单位完成",
          name: state.unitTypeName,
          ...position,
          detail: state.creatorAbilityName,
        };

        if (info || state.creatorAbilityName) addTimeline(userId, entry);
        if (temporary) addTimeline(userId, entry, true);
      } else if (event.eventType === unitDone && info?.is_building) {
        addTimeline(userId, {
          gameloop: event.gameloop,
          seconds,
          action: "建筑完成",
          name: state.unitTypeName,
          ...position,
          detail: null,
        });
      } else if (event.eventType === unitTypeChange) {
        addTimeline(userId, {
          gameloop: event.gameloop,
          seconds,
          action: "变形完成",
          name: state.unitTypeName,
          ...position,
          detail: null,
        });
      }
    }

    const correctedEngagements: DetailedEngagement[] = [];

    for (const raw of rawEngagements) {
      const matchedDeaths = deaths.filter((death) => {
        if (death.seconds < raw.startSeconds || death.seconds > raw.endSeconds) {
          return false;
        }

        const dx = death.x - raw.center.x;
        const dy = death.y - raw.center.y;

        return dx * dx + dy * dy <= raw.radius * raw.radius;
      });
      const players = Array.from({ length: playerCount }, (_, userId) => ({
        userId,
        army: emptyEngagementLoss(),
        workers: emptyEngagementLoss(),
        buildings: emptyEngagementLoss(),
        total: emptyEngagementLoss(),
      }));
      const lossDetails = new Map<number, TrackerLossDetail[]>();
      let totalArmyDeaths = 0;
      let totalValue = 0;

      for (const death of matchedDeaths) {
        const details = lossDetails.get(death.userId) ?? [];

        details.push(death);
        lossDetails.set(death.userId, details);

        if (death.hallucination || death.unitKind === "other") continue;

        const player = players[death.userId];

        if (!player) continue;

        if (death.unitKind === "army") {
          addEngagementLoss(player.army, death);
          totalArmyDeaths += 1;
        } else if (death.unitKind === "worker") {
          addEngagementLoss(player.workers, death);
        } else if (death.unitKind === "building") {
          addEngagementLoss(player.buildings, death);
        }

        addEngagementLoss(player.total, death);
        totalValue += death.minerals + death.vespene;
      }

      const participants = players.filter((player) => player.total.count > 0);

      if (participants.length < 2 || totalArmyDeaths < 1 || totalValue < 250) {
        continue;
      }

      const winnerUserId = [...participants].sort(
        (a, b) =>
          a.total.minerals +
          a.total.vespene -
          (b.total.minerals + b.total.vespene),
      )[0]?.userId ?? null;

      correctedEngagements.push({
        ...raw,
        id: correctedEngagements.length + 1,
        players,
        totalValue,
        winnerUserId,
        localComposition: new Map(),
        allMapComposition: new Map(),
        lossDetails,
      });
    }

    // 第二次遍历：在每场交战开始前截取最新单位状态与位置。
    units.clear();
    currentTagByIndex.clear();

    const targets = [...correctedEngagements].sort(
      (a, b) => a.startGameloop - b.startGameloop,
    );
    let targetIndex = 0;

    const capture = (engagement: DetailedEngagement) => {
      const localComposition: PlayerArmyComposition = new Map();
      const allMapComposition: PlayerArmyComposition = new Map();

      for (const [tag, unit] of units.entries()) {
        if (!unit.unitTypeName) continue;

        const info = unitInfo.get(unit.unitTypeName.toLowerCase());

        if (!info?.is_army) continue;

        const userId = getOwnerUserId(unit);

        if (userId == null) continue;

        const label = isHallucination(unit)
          ? `${unit.unitTypeName}（幻象）`
          : unit.unitTypeName;
        const allUnits = allMapComposition.get(userId) ?? new Map();

        allUnits.set(label, (allUnits.get(label) ?? 0) + 1);
        allMapComposition.set(userId, allUnits);

        const nearestPosition = positionHistoryByTag
          .get(tag)
          ?.reduce<
            { gameloop: number; x: number; y: number } | undefined
          >((nearest, position) => {
            if (!nearest) return position;

            return Math.abs(position.gameloop - engagement.startGameloop) <
              Math.abs(nearest.gameloop - engagement.startGameloop)
              ? position
              : nearest;
          }, undefined);
        const maxSampleDistance = 22.4 * 15;
        const hasNearbySample =
          nearestPosition != null &&
          Math.abs(nearestPosition.gameloop - engagement.startGameloop) <=
            maxSampleDistance;
        const x = hasNearbySample ? nearestPosition.x : unit.x;
        const y = hasNearbySample ? nearestPosition.y : unit.y;

        if (x == null || y == null) continue;

        const dx = x - engagement.center.x;
        const dy = y - engagement.center.y;

        if (dx * dx + dy * dy > engagement.radius * engagement.radius) {
          continue;
        }

        const nearbyUnits = localComposition.get(userId) ?? new Map();

        nearbyUnits.set(label, (nearbyUnits.get(label) ?? 0) + 1);
        localComposition.set(userId, nearbyUnits);
      }

      engagement.localComposition = localComposition;
      engagement.allMapComposition = allMapComposition;
    };

    for (const event of events) {
      const payload = event.payload;

      if (!payload) continue;

      while (true) {
        const target = targets[targetIndex];

        if (!target || target.startGameloop >= event.gameloop) break;

        capture(target);
        targetIndex += 1;
      }

      if (event.eventType === unitPositions) {
        updatePositions(payload, event.gameloop, false);
      } else if (event.eventType === unitDied) {
        const tag = getUnitTag(payload);

        if (tag) units.delete(tag);

        const tagIndex = Number(payload.m_unitTagIndex ?? NaN);

        if (Number.isFinite(tagIndex)) currentTagByIndex.delete(tagIndex);
      } else if (event.eventType !== upgrade) {
        updateUnit(payload, event.gameloop);
      }

      while (true) {
        const target = targets[targetIndex];

        if (!target || target.startGameloop !== event.gameloop) break;

        capture(target);
        targetIndex += 1;
      }
    }

    while (targets[targetIndex]) {
      capture(targets[targetIndex]!);
      targetIndex += 1;
    }

    for (const timeline of timelineByPlayer) {
      timeline.sort((a, b) => a.gameloop - b.gameloop);
    }
    for (const timeline of tacticalEventsByPlayer) {
      timeline.sort((a, b) => a.gameloop - b.gameloop);
    }

    return {
      startingByPlayer,
      timelineByPlayer,
      tacticalEventsByPlayer,
      engagements: correctedEngagements,
      positionHistoryByTag,
      unitTypeNameByTag,
      unitTypeHistoryByTag,
      unitOwnerByTag,
      unitBornGameloopByTag,
      unitDiedGameloopByTag,
    };
  } finally {
    await context.close();
  }
}

function formatArmyComposition(
  units: Map<string, number> | undefined,
): string {
  if (!units || units.size === 0) {
    return "未识别到作战单位";
  }

  return [...units.entries()]
    .sort(([nameA, countA], [nameB, countB]) =>
      countB === countA ? nameA.localeCompare(nameB) : countB - countA,
    )
    .map(([name, count]) => `${escapeMarkdown(name)} × ${count}`)
    .join("、");
}

function formatTrackerPosition(x: number | null, y: number | null): string {
  return x == null || y == null ? "位置未知" : `(${x.toFixed(1)}, ${y.toFixed(1)})`;
}

function encodedUnitTagToKey(encodedTag: number): string {
  const tagIndex = Math.floor(encodedTag / 262144);
  const tagRecycle = encodedTag % 262144;

  return `${tagIndex}:${tagRecycle}`;
}

function getCommandSelectionContext(
  command: PlayerCommandEntry,
  trackerAnalysis: TrackerAnalysis | null,
): {
  typeSummary: string;
  sampledCount: number;
  x: number | null;
  y: number | null;
} {
  if (command.selectedTags.length === 0 || !trackerAnalysis) {
    return { typeSummary: "未恢复", sampledCount: 0, x: null, y: null };
  }

  const typeCounts = new Map<string, number>();
  const positions: Array<{ x: number; y: number }> = [];
  const maxAgeGameloops = 22.4 * 15;

  for (const encodedTag of command.selectedTags) {
    const tag = encodedUnitTagToKey(encodedTag);
    const typeName = [...(trackerAnalysis.unitTypeHistoryByTag.get(tag) ?? [])]
      .reverse()
      .find((sample) => sample.gameloop <= command.gameloop)
      ?.unitTypeName ?? trackerAnalysis.unitTypeNameByTag.get(tag) ?? "未知单位";
    typeCounts.set(typeName, (typeCounts.get(typeName) ?? 0) + 1);

    const history = trackerAnalysis.positionHistoryByTag.get(tag) ?? [];
    const position = [...history]
      .reverse()
      .find(
        (sample) =>
          sample.gameloop <= command.gameloop &&
          command.gameloop - sample.gameloop <= maxAgeGameloops,
      );

    if (position) positions.push(position);
  }

  const typeSummary = [...typeCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name}×${count}`)
    .join("、");

  if (positions.length === 0) {
    return { typeSummary, sampledCount: 0, x: null, y: null };
  }

  return {
    typeSummary,
    sampledCount: positions.length,
    x: positions.reduce((sum, point) => sum + point.x, 0) / positions.length,
    y: positions.reduce((sum, point) => sum + point.y, 0) / positions.length,
  };
}

function formatCommandTarget(command: PlayerCommandEntry): string {
  if (command.x != null && command.y != null) {
    const kind = command.targetKind === "TargetUnit" ? "单位目标" : "地点目标";
    return `${kind} (${command.x.toFixed(1)}, ${command.y.toFixed(1)})` +
      `${command.detail ? `；${command.detail}` : ""}`;
  }

  return command.targetKind === "None" ? "无显式目标" : command.targetKind;
}

const SIGHT_RANGE_OVERRIDES = new Map<string, number>([
  // Terran
  ["scv", 8], ["marine", 9], ["marauder", 10], ["reaper", 9],
  ["ghost", 11], ["hellion", 10], ["helliontank", 10], ["widowmine", 7],
  ["siegetank", 11], ["siegetanksieged", 11], ["cyclone", 11], ["thor", 11],
  ["vikingfighter", 10], ["vikingassault", 10], ["medivac", 11],
  ["banshee", 10], ["raven", 11], ["battlecruiser", 12],
  ["commandcenter", 11], ["orbitalcommand", 11], ["planetaryfortress", 11],
  ["missileturret", 11], ["sensortower", 10], ["bunker", 10],

  // Protoss
  ["probe", 8], ["zealot", 9], ["stalker", 10], ["sentry", 10],
  ["adept", 9], ["hightemplar", 10], ["darktemplar", 8], ["archon", 9],
  ["immortal", 9], ["colossus", 10], ["disruptor", 9], ["observer", 11],
  ["observerphased", 13], ["warpprism", 10], ["warpprismphasing", 10],
  ["phoenix", 10], ["voidray", 10], ["oracle", 10], ["tempest", 12],
  ["carrier", 12], ["mothership", 14], ["nexus", 11], ["photoncannon", 11],

  // Zerg
  ["drone", 8], ["zergling", 8], ["baneling", 8], ["roach", 9],
  ["ravager", 9], ["hydralisk", 9], ["lurker", 10], ["lurkermp", 10],
  ["queen", 9], ["infestor", 10], ["swarmhostmp", 10], ["ultralisk", 9],
  ["mutalisk", 11], ["corruptor", 10], ["broodlord", 12], ["viper", 11],
  ["overlord", 11], ["overseer", 13], ["overseeroversightmode", 15],
  ["hatchery", 12], ["lair", 12], ["hive", 12], ["sporecrawler", 11],
  ["spinecrawler", 10], ["creeptumor", 11], ["creeptumorburrowed", 11],
]);

const SPEED_OVERRIDES = new Map<string, number>([
  ["overlord", 0.9], ["overseer", 2.6], ["queen", 1.3], ["siegetanksieged", 0],
  ["widowmineburrowed", 0], ["observerphased", 0], ["warpprismphasing", 0],
  ["zergling", 4.1], ["reaper", 3.8], ["hellion", 4.2], ["medivac", 3.5],
  ["viper", 4.1], ["mutalisk", 5.6], ["banshee", 3.9], ["raven", 4.1],
]);

const NON_VISION_UNIT_TYPES = new Set([
  "larva",
  "egg",
  "banelingcocoon",
  "broodlordcocoon",
  "lurkercocoonmp",
  "overlordcocoon",
  "ravagercocoon",
  "transportoverlordcocoon",
  "forcefield",
  "kd8charge",
]);

function getUnitTypeAtGameloop(
  tracker: TrackerAnalysis,
  tag: string,
  gameloop: number,
): string | null {
  return [...(tracker.unitTypeHistoryByTag.get(tag) ?? [])]
    .reverse()
    .find((sample) => sample.gameloop <= gameloop)
    ?.unitTypeName ?? tracker.unitTypeNameByTag.get(tag) ?? null;
}

function getSightRange(unitTypeName: string): {
  radius: number;
  documented: boolean;
} {
  const normalized = unitTypeName.toLowerCase();
  const overridden = SIGHT_RANGE_OVERRIDES.get(normalized);

  if (overridden != null) return { radius: overridden, documented: true };

  const info = unitInfo.get(normalized);

  if (info?.is_worker) return { radius: 8, documented: false };
  if (info?.is_building) return { radius: 10, documented: false };
  if (info?.is_army) return { radius: 9, documented: false };
  return { radius: 8, documented: false };
}

function isVisionRelevantUnit(unitTypeName: string): boolean {
  const normalized = unitTypeName.toLowerCase();
  if (NON_VISION_UNIT_TYPES.has(normalized)) return false;
  return SIGHT_RANGE_OVERRIDES.has(normalized) || unitInfo.has(normalized);
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatVisionConfidence(confidence: VisionConfidence): string {
  if (confidence === 3) return "高";
  if (confidence === 2) return "中";
  return "低";
}

async function estimateVision(
  replayPath: string,
  outputPath: string,
  durationSeconds: number,
  useScaledTime: boolean,
  playerNames: string[],
  tracker: TrackerAnalysis,
  operations: CommandAnalysis,
): Promise<EstimatedVisionAnalysis> {
  const loopsPerSecond = useScaledTime ? 22.4 : 16;
  const sampleIntervalSeconds = 15;
  const gridSize = 2;
  const allCoordinates: Array<{ x: number; y: number }> = [];

  for (const history of tracker.positionHistoryByTag.values()) {
    allCoordinates.push(...history);
  }
  for (const samples of operations.cameraSamplesByPlayer) {
    allCoordinates.push(...samples);
  }
  for (const commands of operations.commandsByPlayer) {
    for (const command of commands) {
      if (command.x != null && command.y != null) {
        allCoordinates.push({ x: command.x, y: command.y });
      }
    }
  }

  const maxX = Math.max(64, ...allCoordinates.map((point) => point.x));
  const maxY = Math.max(64, ...allCoordinates.map((point) => point.y));
  const mapWidth = Math.ceil((maxX + 8) / 16) * 16;
  const mapHeight = Math.ceil((maxY + 8) / 16) * 16;
  const columns = Math.ceil(mapWidth / gridSize);
  const rows = Math.ceil(mapHeight / gridSize);
  const cellCount = columns * rows;
  const allTags = [...tracker.unitOwnerByTag.keys()];
  const commandsByTag = new Map<number, PlayerCommandEntry[]>();

  for (const commands of operations.commandsByPlayer) {
    for (const command of commands) {
      if (command.x == null || command.y == null) continue;
      if (!(["攻击", "移动与阵型", "基础目标指令"] as CommandCategory[]).includes(command.category)) {
        continue;
      }

      for (const tag of command.selectedTags) {
        const list = commandsByTag.get(tag) ?? [];
        list.push(command);
        commandsByTag.set(tag, list);
      }
    }
  }

  const estimatePosition = (
    tag: string,
    gameloop: number,
    unitTypeName: string,
  ): VisionPosition | null => {
    const history = tracker.positionHistoryByTag.get(tag) ?? [];
    const previous = [...history].reverse().find((sample) => sample.gameloop <= gameloop);
    const next = history.find((sample) => sample.gameloop >= gameloop);
    const info = unitInfo.get(unitTypeName.toLowerCase());
    const normalized = unitTypeName.toLowerCase();
    const mobileBuilding = normalized.endsWith("flying") || normalized.includes("uprooted");

    if (previous && gameloop - previous.gameloop <= loopsPerSecond * 2) {
      return { x: previous.x, y: previous.y, confidence: 3, source: "tracker" };
    }

    if (info?.is_building && !mobileBuilding && previous) {
      return { x: previous.x, y: previous.y, confidence: 3, source: "static" };
    }

    if (
      previous &&
      next &&
      next.gameloop > previous.gameloop &&
      next.gameloop - previous.gameloop <= loopsPerSecond * 30
    ) {
      const ratio = (gameloop - previous.gameloop) /
        (next.gameloop - previous.gameloop);
      return {
        x: previous.x + (next.x - previous.x) * ratio,
        y: previous.y + (next.y - previous.y) * ratio,
        confidence: 2,
        source: "interpolation",
      };
    }

    if (previous && gameloop - previous.gameloop <= loopsPerSecond * 15) {
      return { x: previous.x, y: previous.y, confidence: 2, source: "last-known" };
    }

    const encodedTag = Number(
      BigInt(tag.split(":")[0] ?? 0) * 262144n + BigInt(tag.split(":")[1] ?? 0),
    );
    const command = [...(commandsByTag.get(encodedTag) ?? [])]
      .reverse()
      .find(
        (entry) =>
          entry.gameloop <= gameloop &&
          gameloop - entry.gameloop <= loopsPerSecond * 45,
      );

    if (command && command.x != null && command.y != null) {
      const origin = [...history]
        .reverse()
        .find((sample) => sample.gameloop <= command.gameloop) ?? previous;

      if (origin) {
        const speed = SPEED_OVERRIDES.get(normalized) ?? 3.15;
        const elapsed = (gameloop - command.gameloop) / loopsPerSecond;
        const distance = Math.hypot(command.x - origin.x, command.y - origin.y);
        const ratio = distance <= 0 ? 1 : Math.min(1, (elapsed * speed) / distance);

        return {
          x: origin.x + (command.x - origin.x) * ratio,
          y: origin.y + (command.y - origin.y) * ratio,
          confidence: 1,
          source: "command",
        };
      }
    }

    if (previous && gameloop - previous.gameloop <= loopsPerSecond * 45) {
      return { x: previous.x, y: previous.y, confidence: 1, source: "last-known" };
    }

    return null;
  };

  const assetDirectory = join(dirname(outputPath), "assets");
  await mkdir(assetDirectory, { recursive: true });
  const safeReplayName = basename(replayPath, extname(replayPath))
    .replace(/[^a-zA-Z0-9_-]+/g, "-");
  const players: PlayerVisionAnalysis[] = [];

  for (let playerIndex = 0; playerIndex < playerNames.length; playerIndex += 1) {
    const heat = new Float64Array(cellCount);
    const timeline: VisionTimelineSample[] = [];
    const firstSeenByType = new Map<string, EstimatedFirstSeen>();
    const knownSightTags = new Set<string>();
    const defaultSightTags = new Set<string>();
    const sampleCount = Math.ceil(durationSeconds / sampleIntervalSeconds) + 1;

    for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
      const seconds = Math.min(durationSeconds, sampleIndex * sampleIntervalSeconds);
      const gameloop = seconds * loopsPerSecond;
      const positions = new Map<string, VisionPosition>();
      const activeTags: string[] = [];

      for (const tag of allTags) {
        const born = tracker.unitBornGameloopByTag.get(tag) ??
          tracker.unitTypeHistoryByTag.get(tag)?.[0]?.gameloop ??
          tracker.positionHistoryByTag.get(tag)?.[0]?.gameloop;
        const died = tracker.unitDiedGameloopByTag.get(tag) ?? Number.POSITIVE_INFINITY;

        if (born == null || gameloop < born || gameloop >= died) continue;
        const typeName = getUnitTypeAtGameloop(tracker, tag, gameloop);
        if (!typeName) continue;
        activeTags.push(tag);
        const position = estimatePosition(tag, gameloop, typeName);
        if (position) positions.set(tag, position);
      }

      const bestConfidence = new Uint8Array(cellCount);
      const sourceCircles: Array<{
        x: number;
        y: number;
        radius: number;
        confidence: VisionConfidence;
      }> = [];
      let sourceUnits = 0;
      let highUnits = 0;
      let mediumUnits = 0;
      let lowUnits = 0;
      let unknownUnits = 0;

      for (const tag of activeTags) {
        if (tracker.unitOwnerByTag.get(tag) !== playerIndex) continue;
        const typeName = getUnitTypeAtGameloop(tracker, tag, gameloop);
        const position = positions.get(tag);

        if (!typeName || !isVisionRelevantUnit(typeName)) continue;
        sourceUnits += 1;

        if (!position) {
          unknownUnits += 1;
          continue;
        }

        const sight = getSightRange(typeName);
        let confidence = position.confidence;

        if (!sight.documented && confidence === 3) confidence = 2;
        if (sight.documented) knownSightTags.add(tag);
        else defaultSightTags.add(tag);

        if (confidence === 3) highUnits += 1;
        else if (confidence === 2) mediumUnits += 1;
        else lowUnits += 1;

        sourceCircles.push({
          x: position.x,
          y: position.y,
          radius: sight.radius,
          confidence,
        });

        const minColumn = Math.max(0, Math.floor((position.x - sight.radius) / gridSize));
        const maxColumn = Math.min(columns - 1, Math.floor((position.x + sight.radius) / gridSize));
        const minRow = Math.max(0, Math.floor((position.y - sight.radius) / gridSize));
        const maxRow = Math.min(rows - 1, Math.floor((position.y + sight.radius) / gridSize));

        for (let row = minRow; row <= maxRow; row += 1) {
          for (let column = minColumn; column <= maxColumn; column += 1) {
            const cellX = (column + 0.5) * gridSize;
            const cellY = (row + 0.5) * gridSize;

            if (Math.hypot(cellX - position.x, cellY - position.y) > sight.radius) {
              continue;
            }

            const cellIndex = row * columns + column;
            bestConfidence[cellIndex] = Math.max(
              bestConfidence[cellIndex] ?? 0,
              confidence,
            );
          }
        }
      }

      let highCells = 0;
      let mediumCells = 0;
      let lowCells = 0;

      for (let index = 0; index < bestConfidence.length; index += 1) {
        const confidence = bestConfidence[index] ?? 0;
        if (confidence === 3) highCells += 1;
        else if (confidence === 2) mediumCells += 1;
        else if (confidence === 1) lowCells += 1;
        heat[index] = (heat[index] ?? 0) + confidence / 3;
      }

      const asPercent = (cells: number) => (cells / cellCount) * 100;
      timeline.push({
        seconds,
        sourceUnits,
        highUnits,
        mediumUnits,
        lowUnits,
        unknownUnits,
        highCoverage: asPercent(highCells),
        mediumCoverage: asPercent(mediumCells),
        lowCoverage: asPercent(lowCells),
        totalCoverage: asPercent(highCells + mediumCells + lowCells),
      });

      for (const tag of activeTags) {
        const owner = tracker.unitOwnerByTag.get(tag);
        if (owner == null || owner === playerIndex) continue;
        const typeName = getUnitTypeAtGameloop(tracker, tag, gameloop);
        const targetPosition = positions.get(tag);
        if (
          !typeName ||
          !isVisionRelevantUnit(typeName) ||
          !targetPosition ||
          firstSeenByType.has(typeName)
        ) continue;

        let seenConfidence: VisionConfidence | null = null;
        for (const circle of sourceCircles) {
          if (
            Math.hypot(targetPosition.x - circle.x, targetPosition.y - circle.y) <=
              circle.radius
          ) {
            const confidence = Math.min(
              circle.confidence,
              targetPosition.confidence,
            ) as VisionConfidence;
            seenConfidence = seenConfidence == null
              ? confidence
              : Math.max(seenConfidence, confidence) as VisionConfidence;
          }
        }

        if (seenConfidence != null) {
          firstSeenByType.set(typeName, {
            unitTypeName: typeName,
            seconds,
            confidence: seenConfidence,
          });
        }
      }
    }

    const plotSize = 640;
    const margin = 50;
    const width = plotSize + margin * 2;
    const height = plotSize + margin * 2 + 45;
    const maxHeat = Math.max(1, ...heat);
    const rectangles: string[] = [];

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const value = heat[row * columns + column] ?? 0;
        if (value <= 0) continue;
        const ratio = Math.min(1, value / maxHeat);
        const hue = 220 * (1 - ratio);
        const x = margin + (column / columns) * plotSize;
        const y = margin + ((rows - row - 1) / rows) * plotSize;
        const cellWidth = plotSize / columns + 0.2;
        const cellHeight = plotSize / rows + 0.2;
        rectangles.push(
          `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" ` +
            `width="${cellWidth.toFixed(2)}" height="${cellHeight.toFixed(2)}" ` +
            `fill="hsl(${hue.toFixed(1)} 90% 55%)" opacity="${(0.2 + ratio * 0.8).toFixed(2)}"/>`,
        );
      }
    }

    const heatmapFileName = `${safeReplayName}-vision-player-${playerIndex + 1}.svg`;
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `<rect width="100%" height="100%" fill="#07111f"/>`,
      `<text x="${margin}" y="28" fill="#f1f5f9" font-size="18" font-family="Segoe UI, sans-serif">${escapeXml(playerNames[playerIndex] ?? `玩家 ${playerIndex}`)} · 估算视野热力图</text>`,
      `<rect x="${margin}" y="${margin}" width="${plotSize}" height="${plotSize}" fill="#0f1f33" stroke="#6b7f99"/>`,
      ...rectangles,
      `<text x="${margin}" y="${margin + plotSize + 24}" fill="#a8b6c8" font-size="13" font-family="Segoe UI, sans-serif">X: 0-${mapWidth}，Y: 0-${mapHeight}；蓝→红表示估算可见频率由低到高</text>`,
      `<text x="${margin}" y="${margin + plotSize + 43}" fill="#7f91a8" font-size="12" font-family="Segoe UI, sans-serif">基于 Tracker、位置插值和指令轨迹；不含高低地及地图遮挡，不代表真实战争迷雾</text>`,
      `</svg>`,
    ].join("\n");

    await Bun.write(join(assetDirectory, heatmapFileName), svg);
    players.push({
      timeline,
      firstSeen: [...firstSeenByType.values()].sort((a, b) => a.seconds - b.seconds),
      heatmapFileName,
      knownSightUnits: knownSightTags.size,
      defaultSightUnits: defaultSightTags.size,
    });
  }

  return {
    players,
    mapWidth,
    mapHeight,
    gridSize,
    sampleIntervalSeconds,
  };
}

function formatLossDetails(
  details: TrackerLossDetail[] | undefined,
  playerMap: Map<number, string>,
): string {
  const relevantDetails = details?.filter(
    (detail) => detail.unitKind !== "other" || detail.hallucination,
  );

  if (!relevantDetails || relevantDetails.length === 0) {
    return "无逐单位明细";
  }

  const grouped = new Map<string, { count: number; value: TrackerLossDetail }>();

  for (const detail of relevantDetails) {
    const killer =
      detail.killerUserId == null
        ? "无击杀方"
        : (playerMap.get(detail.killerUserId) ?? `玩家 ${detail.killerUserId}`);
    const key = [
      detail.unitTypeName,
      detail.hallucination ? "幻象" : "真实单位",
      killer,
      detail.minerals,
      detail.vespene,
    ].join("|");
    const current = grouped.get(key);

    if (current) current.count += 1;
    else grouped.set(key, { count: 1, value: detail });
  }

  return [...grouped.values()]
    .map(({ count, value }) => {
      const temporary = value.hallucination ? "（幻象，不计资源损失）" : "";
      const killer =
        value.killerUserId == null
          ? "无击杀方"
          : (playerMap.get(value.killerUserId) ?? `玩家 ${value.killerUserId}`);

      return (
        `${escapeMarkdown(value.unitTypeName)} × ${count}${temporary}` +
        `，${Math.round(value.minerals * count)} 矿 / ` +
        `${Math.round(value.vespene * count)} 气，击杀方：${escapeMarkdown(killer)}`
      );
    })
    .join("；");
}

function getCommandName(command: BuildCommand): string {
  return (
    command.product ??
    command.commandName ??
    command.abilityName ??
    `Ability ${command.abilityLink}`
  );
}

function isZergRace(race: string | null): boolean {
  const normalized = race?.toLowerCase() ?? "";

  return normalized === "zerg" || normalized === "异虫";
}

function formatCommandAction(
  command: BuildCommand,
  race: string | null,
): string {
  const product = command.product ?? "";

  if (command.action === "upgradeTo") {
    return "升级为";
  }

  if (command.action === "research") {
    return "研究";
  }

  if (command.action === "evolve") {
    return "进化";
  }

  if (command.action === "upgrade") {
    return "升级";
  }

  if (command.action === "warpIn") {
    return "折跃";
  }

  /*
   * 优先根据已知建筑名称判断。
   */
  if (BUILDING_PRODUCTS.has(product)) {
    return "建造";
  }

  /*
   * 异虫单位。
   */
  if (isZergRace(race)) {
    if (ZERG_UNIT_MORPHS.has(product)) {
      return "变形";
    }

    return "孵化";
  }

  /*
   * 某些生产单位的 Ability 名称是 BuildXXX，
   * 库可能因此把它标成 building。
   *
   * 只要产品不在建筑名单里，就按单位训练处理。
   */
  if (command.kind === "building") {
    return "训练";
  }

  if (command.kind === "unit" || command.action === "train") {
    return "训练";
  }

  if (command.action === "morph") {
    return "变形";
  }

  if (command.action === "build") {
    return "建造";
  }

  return "执行";
}

function formatLoss(loss: EngagementLoss): string {
  return (
    `${loss.count} 个单位，` +
    `${Math.round(loss.minerals)} 矿 / ` +
    `${Math.round(loss.vespene)} 气 / ` +
    `${Number(loss.supply.toFixed(1))} 人口`
  );
}

/**
 * 非核心模块解析失败时，
 * 仍然继续生成其他部分。
 */
async function safeLoad<T>(
  sectionName: string,
  loader: () => Promise<T>,
): Promise<T | null> {
  try {
    return await loader();
  } catch (error) {
    console.warn(`[跳过] ${sectionName}解析失败：` + getErrorMessage(error));

    return null;
  }
}

/**
 * 经济数据大约每分钟保留一个采样点。
 */
function selectEcoSamples<
  T extends {
    seconds: number;
  },
>(samples: T[], intervalSeconds = 60): T[] {
  if (samples.length === 0) {
    return [];
  }

  const sorted = [...samples].sort((a, b) => a.seconds - b.seconds);

  const selected: T[] = [];
  let nextSampleAt = 0;

  for (const sample of sorted) {
    if (sample.seconds >= nextSampleAt) {
      selected.push(sample);

      nextSampleAt = sample.seconds + intervalSeconds;
    }
  }

  const last = sorted.at(-1);

  if (last && selected.at(-1) !== last) {
    selected.push(last);
  }

  return selected;
}

export async function replayToMarkdown(
  replayPath: string,
  outputPath: string,
): Promise<string> {
  const [summary, buildCommands, engagements, economy, resources] =
    await Promise.all([
      loadReplaySummary(replayPath, {
        includeApm: true,
      }),

      safeLoad("建造序列", () =>
        loadBuildCommands(replayPath, {
          includeUnresolved: false,
        }),
      ),

      safeLoad("交战记录", () =>
        loadEngagements(replayPath, {
          includeTimeline: false,

          /*
           * 两次死亡事件间隔超过 8 秒，
           * 通常拆分为不同交战。
           */
          maxGapSeconds: 8,

          /*
           * 单位死亡位置距离超过该值，
           * 通常不归到同一次交战。
           */
          maxDistance: 20,

          /*
           * 至少有一个部队单位死亡。
           */
          minArmyDeaths: 1,

          /*
           * 至少损失 250 总资源。
           */
          minTotalValue: 250,
        }),
      ),

      safeLoad("经济时间线", () => loadEcoTimeline(replayPath)),

      safeLoad("资源时间线", () => loadResourceTimeline(replayPath)),
    ]);

  const trackerAnalysis = engagements
    ? await safeLoad("Tracker 补充信息", () =>
        loadTrackerAnalysis(
          replayPath,
          engagements.engagements,
          summary.players.length,
        ),
      )
    : null;
  const operations = await safeLoad("完整玩家操作流", () =>
    loadPlayerOperations(replayPath, summary.players.length),
  );
  const estimatedVision = trackerAnalysis && operations
    ? await safeLoad("估算视野", () =>
        estimateVision(
          replayPath,
          outputPath,
          summary.durationSeconds,
          summary.useScaledTime,
          summary.players.map((player) => player.name ?? "未知玩家"),
          trackerAnalysis,
          operations,
        )
      )
    : null;

  const lines: string[] = [];

  lines.push("# 星际争霸 II Replay 报告", "");

  lines.push(`- 文件：${escapeMarkdown(basename(replayPath))}`);

  lines.push(`- Replay ID：${summary.replayId}`);

  lines.push(`- 地图：${escapeMarkdown(summary.mapTitle ?? "未知")}`);

  lines.push(`- 游戏类型：${escapeMarkdown(summary.gameType ?? "未知")}`);

  lines.push(`- Replay 类型：${escapeMarkdown(summary.replayType ?? "未知")}`);

  lines.push(`- 游戏版本：${summary.patchVersion}`);

  lines.push(`- Build：${summary.build ?? "未知"}`);

  lines.push(`- 游戏时长：${formatTime(summary.durationSeconds)}`);

  lines.push(`- 游戏时间：${formatLocalDateTime(summary.playedAt)}`, "");

  /*
   * 玩家信息
   */
  lines.push("## 玩家", "");

  lines.push("| 队伍 | 玩家 | 种族 | 结果 | APM |");

  lines.push("| ---: | --- | --- | --- | ---: |");

  for (const player of summary.players) {
    /*
     * 库返回的 teamId 从 0 开始，
     * 展示时转换成从 1 开始。
     */
    const team = player.teamId == null ? "-" : String(player.teamId + 1);

    /*
     * 解析不到 APM 时使用横杠，
     * 避免把 0 误解为真实 APM。
     */
    const apm = player.apm > 0 ? String(player.apm) : "-";

    lines.push(
      `| ${team} ` +
        `| ${escapeMarkdown(player.name ?? "未知玩家")} ` +
        `| ${escapeMarkdown(player.race ?? "未知")} ` +
        `| ${formatResult(player.result)} ` +
        `| ${apm} |`,
    );
  }

  lines.push("");

  /*
   * 建造与生产序列
   */
  if (buildCommands) {
    lines.push("## 建造与生产序列", "");

    lines.push("> 时间表示玩家下达指令的时间，不是单位或建筑完成的时间。", "");

    for (const player of buildCommands.players) {
      lines.push(
        `### ${escapeMarkdown(player.name ?? "未知玩家")}（${escapeMarkdown(
          player.race ?? "未知种族",
        )}）`,
        "",
      );

      const commands = [...player.commands].sort(
        (a, b) => a.seconds - b.seconds,
      );

      if (commands.length === 0) {
        lines.push("没有找到可识别的建造或生产指令。", "");

        continue;
      }

      for (const command of commands) {
        const queued = command.queued ? "（队列）" : "";

        const action = formatCommandAction(command, player.race);

        const commandName = getCommandName(command);

        lines.push(
          `- \`${formatTime(command.seconds)}\` ` +
            `${action} ` +
            `${escapeMarkdown(commandName)}` +
            `${queued}`,
        );
      }

      lines.push("");
    }
  }

  /*
   * Tracker 实际事件用于核对指令序列，并识别幻象、召唤单位和完成时间。
   */
  if (trackerAnalysis) {
    lines.push("## 实际生产、完成与技能事件", "");
    lines.push(
      "> 本节来自 Tracker 实际事件。单位时间表示出生/完成，建筑分别记录开工和完工；幻象、MULE、力场等会标明生成技能，不与真实生产混淆。",
      "",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const player = summary.players[index];
      const timeline = trackerAnalysis.timelineByPlayer[index] ?? [];
      const starting = trackerAnalysis.startingByPlayer[index];

      lines.push(
        `### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}（${escapeMarkdown(
          player?.race ?? "未知种族",
        )}）`,
        "",
      );

      lines.push(
        `- 开局资产：${formatArmyComposition(starting)}`,
        "",
      );

      if (timeline.length === 0) {
        lines.push("没有找到实际生产或完成事件。", "");
        continue;
      }

      for (const entry of timeline) {
        const detail = entry.detail
          ? `（来源：${escapeMarkdown(entry.detail)}）`
          : "";

        lines.push(
          `- \`${formatTime(entry.seconds)}\` ${entry.action} ` +
            `${escapeMarkdown(entry.name)}${detail}，` +
            formatTrackerPosition(entry.x, entry.y),
        );
      }

      lines.push("");
    }

    lines.push("## Tracker 确认的临时单位与技能实体", "");
    lines.push(
      "> 这里记录能由 Tracker 生成实体直接确认的技能；不生成实体的技能仍需结合游戏指令或画面复核。",
      "",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const player = summary.players[index];
      const events = trackerAnalysis.tacticalEventsByPlayer[index] ?? [];

      lines.push(`### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}`, "");

      if (events.length === 0) {
        lines.push("没有识别到生成实体的战术技能。", "");
        continue;
      }

      for (const entry of events) {
        lines.push(
          `- \`${formatTime(entry.seconds)}\` ` +
            `${escapeMarkdown(entry.detail ?? "未知技能")} → ` +
            `${escapeMarkdown(entry.name)}，` +
            formatTrackerPosition(entry.x, entry.y),
        );
      }

      lines.push("");
    }

    lines.push("## 侦查与目标接触证据", "");
    lines.push(
      "> Replay 不直接保存逐帧战争迷雾。本节汇总玩家对敌方单位下达的 TargetUnit 指令，可证明目标曾被获取，但不能替代完整视野覆盖图。",
      "",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const player = summary.players[index];
      const contact = operations?.contactsByPlayer[index];

      lines.push(`### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}`, "");

      if (!contact || contact.count === 0 || !contact.first || !contact.last) {
        lines.push("没有识别到对敌方单位的目标指令。", "");
        continue;
      }

      const targetNames = contact.targetUserIds.map(
        (userId) => summary.players[userId]?.name ?? `玩家 ${userId}`,
      );

      lines.push(
        `- 对敌方单位目标指令：${contact.count} 次`,
        `- 涉及目标玩家：${targetNames.map(escapeMarkdown).join("、")}`,
        `- 首次：\`${formatTime(contact.first.seconds)}\` ` +
          `${escapeMarkdown(contact.first.name)}，` +
          formatTrackerPosition(contact.first.x, contact.first.y),
        `- 最后：\`${formatTime(contact.last.seconds)}\` ` +
          `${escapeMarkdown(contact.last.name)}，` +
          formatTrackerPosition(contact.last.x, contact.last.y),
        "",
      );
    }
  }

  if (estimatedVision) {
    lines.push("## 估算视野、置信度与热力图", "");
    lines.push(
      "> 本节不是 SC2 客户端导出的真实战争迷雾。它按单位生命周期、视野半径、Tracker 位置、位置插值和玩家指令轨迹估算；不模拟高低地、视野遮挡、精确寻路和所有临时视野效果。所有结论必须连同置信度使用。",
      "",
    );
    lines.push(
      `- 估算坐标范围：0-${estimatedVision.mapWidth} × 0-${estimatedVision.mapHeight}`,
      `- 网格精度：${estimatedVision.gridSize} × ${estimatedVision.gridSize} 游戏坐标单位`,
      `- 时间采样间隔：${estimatedVision.sampleIntervalSeconds} 秒`,
      "- 高置信度：单位位置来自临近 Tracker 样本或静态建筑，且视野半径有明确覆盖值。",
      "- 中置信度：单位位置来自插值/近期已知位置，或视野半径使用类型默认值。",
      "- 低置信度：单位位置主要根据最后已知点与 Move/Attack/基础目标指令轨迹推算。",
      "- 未知：该时刻无法获得足够位置证据；这些单位不会强行加入覆盖率。",
      "",
    );

    for (let index = 0; index < estimatedVision.players.length; index += 1) {
      const player = summary.players[index];
      const vision = estimatedVision.players[index];

      if (!vision) continue;
      lines.push(`### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}`, "");
      lines.push(
        `![${escapeMarkdown(player?.name ?? `玩家 ${index}`)} 估算视野热力图](assets/${vision.heatmapFileName})`,
        "",
        `- 使用明确视野半径的单位：${vision.knownSightUnits}`,
        `- 使用类型默认视野半径的单位：${vision.defaultSightUnits}`,
        "",
        "| 时间 | 存活视野源 | 高/中/低位置 | 位置未知 | 高置信覆盖 | 中置信覆盖 | 低置信覆盖 | 估算总覆盖 |",
        "| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |",
      );

      const selectedTimeline = vision.timeline.filter(
        (sample, sampleIndex, timeline) =>
          sampleIndex % 2 === 0 || sampleIndex === timeline.length - 1,
      );

      for (const sample of selectedTimeline) {
        lines.push(
          `| ${formatTime(sample.seconds)} ` +
            `| ${sample.sourceUnits} ` +
            `| ${sample.highUnits}/${sample.mediumUnits}/${sample.lowUnits} ` +
            `| ${sample.unknownUnits} ` +
            `| ${sample.highCoverage.toFixed(1)}% ` +
            `| ${sample.mediumCoverage.toFixed(1)}% ` +
            `| ${sample.lowCoverage.toFixed(1)}% ` +
            `| ${sample.totalCoverage.toFixed(1)}% |`,
        );
      }

      lines.push("", "#### 估算首次看见的敌方类型", "");

      if (vision.firstSeen.length === 0) {
        lines.push("没有形成可报告的估算首次接触。", "");
      } else {
        lines.push(
          "| 敌方类型 | 估算首次看见 | 置信度 |",
          "| --- | --- | --- |",
        );
        for (const seen of vision.firstSeen) {
          lines.push(
            `| ${escapeMarkdown(seen.unitTypeName)} ` +
              `| ${formatTime(seen.seconds)} ` +
              `| ${formatVisionConfidence(seen.confidence)} |`,
          );
        }
        lines.push("");
      }
    }
  }

  if (operations) {
    lines.push("## 玩家操作覆盖概览", "");
    lines.push(
      "> 本节直接读取 replay.game.events。SCmdEvent 是已下达指令；SCmdUpdateTargetPoint/Unit 是瞄准过程更新，只计数，不冒充已执行指令。",
      "",
    );

    if (
      operations.baseBuild != null &&
      operations.abilityDataBuild != null &&
      operations.baseBuild > operations.abilityDataBuild
    ) {
      lines.push(
        `> 协议兼容提醒：Replay Base Build 为 ${operations.baseBuild}，` +
          `当前 Ability 名称表最高为 ${operations.abilityDataBuild}。事件结构已成功解码，` +
          `但少量新 Ability 可能只能显示数字 ID。`,
        "",
      );
    }

    lines.push(
      "| 玩家 | 已下达指令 | 选中变化 | 编队操作 | 镜头事件 | 地点瞄准更新 | 单位瞄准更新 |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const groups = operations.controlGroupsByPlayer[index];
      const groupCount = [...(groups?.values() ?? [])].reduce(
        (sum, usage) => sum + usage.set + usage.add + usage.recall + usage.other,
        0,
      );

      lines.push(
        `| ${escapeMarkdown(summary.players[index]?.name ?? `玩家 ${index}`)} ` +
          `| ${operations.commandsByPlayer[index]?.length ?? 0} ` +
          `| ${operations.selectionEventsByPlayer[index] ?? 0} ` +
          `| ${groupCount} ` +
          `| ${operations.cameraSamplesByPlayer[index]?.length ?? 0} ` +
          `| ${operations.targetPointUpdatesByPlayer[index] ?? 0} ` +
          `| ${operations.targetUnitUpdatesByPlayer[index] ?? 0} |`,
      );
    }

    lines.push("");

    lines.push("## 镜头轨迹与关注区域", "");
    lines.push(
      "> 镜头坐标表示玩家当时查看的地图中心，不等于完整视野。每 30 秒汇总一次，范围为该时间窗内镜头中心的最小/最大坐标。",
      "",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const player = summary.players[index];
      const windows = operations.cameraWindowsByPlayer[index] ?? [];

      lines.push(`### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}`, "");
      lines.push(
        "| 时间窗 | 镜头事件 | 平均中心 | X 范围 | Y 范围 | 窗内移动距离 |",
        "| --- | ---: | --- | --- | --- | ---: |",
      );

      if (windows.length === 0) {
        lines.push("| - | 0 | - | - | - | - |");
      } else {
        for (const window of windows) {
          lines.push(
            `| ${formatTime(window.startSeconds)}-${formatTime(window.endSeconds)} ` +
              `| ${window.samples} ` +
              `| (${window.averageX.toFixed(1)}, ${window.averageY.toFixed(1)}) ` +
              `| ${window.minX.toFixed(1)}-${window.maxX.toFixed(1)} ` +
              `| ${window.minY.toFixed(1)}-${window.maxY.toFixed(1)} ` +
              `| ${window.pathDistance.toFixed(1)} |`,
          );
        }
      }

      lines.push("");
    }

    lines.push("## 选中与编队使用", "");
    lines.push(
      "> 选中状态按 SelectionDelta 的增删掩码重建；编队操作区分设置、追加和调用。完整指令流会附带下令时恢复到的选中单位。",
      "",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const player = summary.players[index];
      const groups = [...(operations.controlGroupsByPlayer[index]?.entries() ?? [])]
        .sort((a, b) => a[0] - b[0]);

      lines.push(`### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}`, "");
      lines.push(`- 选中变化事件：${operations.selectionEventsByPlayer[index] ?? 0} 次`);

      if (groups.length === 0) {
        lines.push("- 没有编队操作。", "");
        continue;
      }

      lines.push("", "| 编队 | 设置 | 追加 | 调用 | 其他 |", "| ---: | ---: | ---: | ---: | ---: |");

      for (const [groupId, usage] of groups) {
        lines.push(
          `| ${groupId} | ${usage.set} | ${usage.add} | ${usage.recall} | ${usage.other} |`,
        );
      }

      lines.push("");
    }

    lines.push("## 完整玩家指令流", "");
    lines.push(
      "> 保留所有 SCmdEvent，包括移动、攻击、Smart/基础目标、生产、科技、经济、技能和无显式目标指令。`目标` 是命令指向的位置；`执行单位位置` 是选中单位在命令前 15 秒内 Tracker 采样的质心估算，两者不能混为一谈。",
      "",
    );

    for (let index = 0; index < summary.players.length; index += 1) {
      const player = summary.players[index];
      const commands = operations.commandsByPlayer[index] ?? [];
      const categoryCounts = new Map<CommandCategory, number>();

      for (const command of commands) {
        categoryCounts.set(
          command.category,
          (categoryCounts.get(command.category) ?? 0) + 1,
        );
      }

      lines.push(`### ${escapeMarkdown(player?.name ?? `玩家 ${index}`)}`, "");
      lines.push(
        `- 指令总数：${commands.length}`,
        `- 分类：${[...categoryCounts.entries()]
          .map(([category, count]) => `${category} ${count}`)
          .join("；") || "无"}`,
        "",
      );

      for (const command of commands) {
        const selection = getCommandSelectionContext(command, trackerAnalysis);
        const selected = command.selectedTags.length > 0
          ? `；选中 ${command.selectedTags.length}：${selection.typeSummary}`
          : "；选中上下文未恢复";
        const executionPosition = selection.x != null && selection.y != null
          ? `；执行单位位置估算 (${selection.x.toFixed(1)}, ${selection.y.toFixed(1)})` +
            `（${selection.sampledCount}/${command.selectedTags.length} 个单位有近15秒采样）`
          : "";
        const ability = command.abilityLink == null
          ? "Ability 未记录"
          : `Ability ${command.abilityLink}:${command.commandIndex ?? 0}`;

        lines.push(
          `- \`${formatTime(command.seconds)}\` **${command.category}** ` +
            `${escapeMarkdown(command.name)}` +
            `${command.queued ? "（队列）" : ""}` +
            `；${escapeMarkdown(ability)}` +
            `；目标：${escapeMarkdown(formatCommandTarget(command))}` +
            `${selected}${executionPosition}`,
        );
      }

      lines.push("");
    }
  }

  /*
   * 主要交战
   */
  if (engagements) {
    lines.push("## 主要交战", "");

    lines.push(
      "> 交战主体仍按单位死亡的时间与位置聚类；同时关联交战前 15 秒至结束时、目标落在附近的攻击类指令作为开火前奏证据。“较少损失方”仅按损失资源判断，不等同于真实团战胜负。",
      "",
    );

    const playerMap = new Map(
      engagements.players.map((player) => [
        player.userId,
        player.name ?? `玩家 ${player.userId}`,
      ]),
    );

    const engagementList = trackerAnalysis?.engagements ?? engagements.engagements;

    if (engagementList.length === 0) {
      lines.push("没有识别到符合条件的主要交战。", "");
    } else {
      for (const engagement of engagementList) {
        const lowerLossPlayer =
          engagement.winnerUserId == null
            ? "无法判断"
            : (playerMap.get(engagement.winnerUserId) ??
              `玩家 ${engagement.winnerUserId}`);

        lines.push(
          `### 交战 ${engagement.id}：` +
            `${formatTime(engagement.startSeconds)} - ` +
            `${formatTime(engagement.endSeconds)}`,
          "",
        );

        lines.push(
          `- 位置：(` +
            `${engagement.center.x.toFixed(1)}, ` +
            `${engagement.center.y.toFixed(1)})`,
        );

        const attackEvidence = (operations?.commandsByPlayer ?? [])
          .flat()
          .filter((command) => {
            if (command.category !== "攻击") return false;
            if (command.x == null || command.y == null) return false;
            if (
              command.seconds < engagement.startSeconds - 15 ||
              command.seconds > engagement.endSeconds
            ) {
              return false;
            }

            return Math.hypot(
              command.x - engagement.center.x,
              command.y - engagement.center.y,
            ) <= engagement.radius + 12;
          })
          .sort((a, b) => a.gameloop - b.gameloop);

        if (attackEvidence.length > 0) {
          const firstAttack = attackEvidence[0];

          lines.push(
            `- 附近攻击指令证据：${attackEvidence.length} 条；` +
              `最早 \`${formatTime(firstAttack?.seconds ?? engagement.startSeconds)}\` ` +
              `${escapeMarkdown(firstAttack?.name ?? "未知攻击指令")}，` +
              formatTrackerPosition(firstAttack?.x ?? null, firstAttack?.y ?? null),
          );
        } else {
          lines.push("- 附近攻击指令证据：未识别到；本条仅由死亡聚类确认。");
        }

        lines.push(`- 聚类半径：` + engagement.radius.toFixed(1));

        lines.push(
          `- 损失资源总值（矿物 + 瓦斯）：` + Math.round(engagement.totalValue),
        );

        lines.push(`- 较少损失方：${escapeMarkdown(lowerLossPlayer)}`);

        const detailed = isDetailedEngagement(engagement) ? engagement : null;

        if (detailed) {
          lines.push(
            `- 开战时交战附近部队组成（距开战最近的 ±15秒位置采样，距中心 ≤ ${engagement.radius.toFixed(1)}）：`,
          );

          for (const playerLoss of engagement.players) {
            const name =
              playerMap.get(playerLoss.userId) ?? `玩家 ${playerLoss.userId}`;

            lines.push(
              `  - ${escapeMarkdown(name)}：` +
                formatArmyComposition(
                  detailed.localComposition.get(playerLoss.userId),
                ),
            );
          }

          lines.push("- 开战时全图部队组成：");
        } else {
          lines.push("- 开战时全图部队组成：");
        }

        for (const playerLoss of engagement.players) {
          const name =
            playerMap.get(playerLoss.userId) ?? `玩家 ${playerLoss.userId}`;

          lines.push(
            `  - ${escapeMarkdown(name)}：` +
              formatArmyComposition(
                detailed?.allMapComposition.get(playerLoss.userId),
              ),
          );
        }

        for (const playerLoss of engagement.players) {
          if (playerLoss.total.count === 0) {
            continue;
          }

          const name =
            playerMap.get(playerLoss.userId) ?? `玩家 ${playerLoss.userId}`;

          lines.push(
            `- ${escapeMarkdown(name)}：总损失 ` + formatLoss(playerLoss.total),
          );

          if (playerLoss.army.count > 0) {
            lines.push(`  - 部队：${formatLoss(playerLoss.army)}`);
          }

          if (playerLoss.workers.count > 0) {
            lines.push(`  - 工人：${formatLoss(playerLoss.workers)}`);
          }

          if (playerLoss.buildings.count > 0) {
            lines.push(`  - 建筑：${formatLoss(playerLoss.buildings)}`);
          }

          if (detailed) {
            lines.push(
              `  - 逐单位：` +
                formatLossDetails(
                  detailed.lossDetails.get(playerLoss.userId),
                  playerMap,
                ),
            );
          }
        }

        lines.push("");
      }
    }
  }

  /*
   * 经济时间线
   */
  if (economy) {
    lines.push("## 经济时间线", "");

    lines.push(
      "> 每隔约 60 秒采样一次，最后一个时间点始终保留。收入和消耗均为开局后的累计值；消耗包含当前投入、正在投入及已损失的资源。“近似非工人人口”=已用人口-工人，只用于快速比较，不等同于精确军队人口。",
      "",
    );

    for (let index = 0; index < economy.players.length; index += 1) {
      const player = economy.players[index];

      if (!player) continue;

      const samples = selectEcoSamples(economy.timeline[index] ?? []);
      const resourceSamples = resources?.[index];

      lines.push(
        `### ${escapeMarkdown(
          player.name ?? `玩家 ${player.userId}`,
        )}（${escapeMarkdown(player.race ?? "未知种族")}）`,
        "",
      );

      lines.push(
        "| 时间 | 工人 | 近似非工人人口 | 人口 | 人口上限 | 基地 | 扩张 | 晶体矿收入 | 晶体矿存款 | 晶体矿消耗 | 气矿收入 | 气矿存款 | 气矿消耗 |",
      );

      lines.push(
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      );

      if (samples.length === 0) {
        lines.push("| - | - | - | - | - | - | - | - | - | - | - | - | - |");
      } else {
        for (const sample of samples) {
          const supplyUsed = normalizeSupply(sample.supplyUsed);

          const supplyCap = normalizeSupply(sample.supplyCap);
          const approximateNonWorkerSupply = Math.max(
            0,
            supplyUsed - Math.round(sample.workers),
          );
          const resource = resourceSamples?.get(sample.gameloop);
          const resourceValue = (value: number | undefined) =>
            value == null ? "-" : String(Math.round(value));

          lines.push(
            `| ${formatTime(sample.seconds)} ` +
              `| ${Math.round(sample.workers)} ` +
              `| ${approximateNonWorkerSupply} ` +
              `| ${supplyUsed} ` +
              `| ${supplyCap} ` +
              `| ${Math.round(sample.bases)} ` +
              `| ${Math.round(sample.expansions)} ` +
              `| ${resourceValue(resource?.mineralIncome)} ` +
              `| ${resourceValue(resource?.mineralBank)} ` +
              `| ${resourceValue(resource?.mineralSpent)} ` +
              `| ${resourceValue(resource?.vespeneIncome)} ` +
              `| ${resourceValue(resource?.vespeneBank)} ` +
              `| ${resourceValue(resource?.vespeneSpent)} |`,
          );
        }
      }

      const resourceAlerts: string[] = [];

      for (const sample of samples) {
        const resource = resourceSamples?.get(sample.gameloop);

        if (!resource) continue;

        const highMinerals = resource.mineralBank >= 500;
        const highVespene = resource.vespeneBank >= 300;

        if (!highMinerals && !highVespene) continue;

        const mineralAvailable = resource.mineralIncome + 50;
        const mineralUsage =
          mineralAvailable > 0
            ? (resource.mineralSpent / mineralAvailable) * 100
            : 0;
        const vespeneUsage =
          resource.vespeneIncome > 0
            ? (resource.vespeneSpent / resource.vespeneIncome) * 100
            : 0;
        const reasons = [
          highMinerals ? `余矿 ${Math.round(resource.mineralBank)}` : null,
          highVespene ? `余气 ${Math.round(resource.vespeneBank)}` : null,
        ].filter((value): value is string => value != null);

        resourceAlerts.push(
          `- \`${formatTime(sample.seconds)}\` ${reasons.join("、")}；` +
            `累计矿物使用率约 ${mineralUsage.toFixed(1)}%，` +
            `瓦斯使用率约 ${vespeneUsage.toFixed(1)}%。`,
        );
      }

      const supplyAlerts = samples
        .filter((sample) => {
          const used = normalizeSupply(sample.supplyUsed);
          const cap = normalizeSupply(sample.supplyCap);

          return cap < 200 && used >= cap;
        })
        .map(
          (sample) =>
            `- \`${formatTime(sample.seconds)}\` 人口达到 ` +
            `${normalizeSupply(sample.supplyUsed)}/${normalizeSupply(sample.supplyCap)}，` +
            `该采样点存在卡人口风险。`,
        );

      lines.push("#### 资源与人口提醒", "");

      if (resourceAlerts.length === 0 && supplyAlerts.length === 0) {
        lines.push("未在采样点发现余矿≥500、余气≥300或人口封顶。", "");
      } else {
        lines.push(...resourceAlerts, ...supplyAlerts, "");
      }

      lines.push("");
    }
  }

  lines.push("## 数据覆盖说明", "");
  lines.push(
    "- 建造与生产序列来自玩家指令；实际生产、完成与技能事件来自 Tracker，可用于识别指令映射遗漏和幻象/召唤单位。",
    "- 完整玩家指令流保留全部 SCmdEvent；Move、Attack、基础目标、生产、科技和无目标指令均不再过滤。SCmdUpdateTargetPoint/Unit 仅是瞄准过程更新，因此只统计数量。",
    "- 选中与编队由 SelectionDelta 和 ControlGroupUpdate 重建；每条指令附带当时的选中单位 Tag，并在有 Tracker 近15秒位置样本时估算执行部队质心。",
    "- 镜头轨迹来自 CameraUpdate，表示玩家关注区域而非视野；报告按30秒窗口完整覆盖全局镜头活动。",
    "- 估算视野每15秒采样一次：优先使用 Tracker/静态建筑位置，其次使用插值和近期已知位置，最后才使用指令轨迹；未知位置不会强行纳入覆盖率。热力图表示估算可见频率，不是客户端真实战争迷雾。",
    "- 交战损失已列出具体单位、击杀方和资源价值；幻象不计资源与人口损失，MULE等免费临时单位按资料表记为0。",
    "- 交战附近编制使用距首个死亡最近的前后15秒位置采样估算；攻击指令可提供开火前奏证据，但纯文件解析没有逐帧血量，不能保证捕获零死亡交火。全图编制是首个死亡时仍存活的单位快照。",
    "- 余矿≥500、余气≥300和人口封顶会在经济时间线下自动提示；累计资源使用率用于辅助判断资源转化效率。",
    "- Replay 文件不直接保存逐帧战争迷雾；报告提供对敌方单位的目标指令、技能目标、镜头和位置采样作为侦查证据，但不声称是精确视野覆盖图。精确可见性需要使用匹配版本的 SC2 客户端 Replay API 重放。",
    "- 玩家主观意图、未形成游戏事件的普通鼠标移动，以及没有 Tracker 位置样本的单位连续轨迹不能从 Replay 文件可靠恢复。",
    "",
  );

  return lines.join("\n");
}

export async function parseReplayFile(
  replayPath: string,
  outputPath: string,
): Promise<void> {
  const markdown = await replayToMarkdown(replayPath, outputPath);

  await mkdir(dirname(outputPath), { recursive: true });
  await Bun.write(outputPath, markdown);
}

async function main(): Promise<void> {
  /*
   * Bun.argv：
   *
   * 0 = Bun 程序路径
   * 1 = 当前脚本路径
   * 2 = 第一个用户参数
   * 3 = 第二个用户参数
   */
  const inputArgument = Bun.argv[2];

  const outputArgument = Bun.argv[3];

  if (!inputArgument) {
    console.error("用法：bun run index.ts <录像.SC2Replay> [输出.md]");

    process.exitCode = 1;
    return;
  }

  const replayPath = resolve(inputArgument);

  const replayFile = Bun.file(replayPath);

  if (!(await replayFile.exists())) {
    console.error(`录像文件不存在：${replayPath}`);

    process.exitCode = 1;
    return;
  }

  if (extname(replayPath).toLowerCase() !== ".sc2replay") {
    console.warn("警告：输入文件扩展名不是 .SC2Replay");
  }

  const replayDirectory = dirname(replayPath);
  const defaultOutputDirectory =
    basename(replayDirectory).toLowerCase() === "replay"
      ? join(dirname(replayDirectory), "replay_md")
      : join(process.cwd(), "replay_md");
  const outputPath = outputArgument
    ? resolve(outputArgument)
    : join(
        defaultOutputDirectory,
        `${basename(replayPath, extname(replayPath))}.md`,
      );

  try {
    console.log(`正在解析：${replayPath}`);

    await parseReplayFile(replayPath, outputPath);

    console.log(`转换完成：${outputPath}`);
  } catch (error) {
    console.error(`转换失败：${getErrorMessage(error)}`);

    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
