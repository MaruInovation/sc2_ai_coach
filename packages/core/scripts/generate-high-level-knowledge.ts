import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

const coreRoot = resolve(import.meta.dir, "..");
const highLevelRoot = join(coreRoot, "knowledge-base", "high-level");
const playerRoot = join(highLevelRoot, "life");
const parsedRoot = join(playerRoot, "parsed");
const replayRoot = join(playerRoot, "replay");
const reviewsRoot = join(playerRoot, "reviews");
const buildsRoot = join(playerRoot, "builds");

const TARGET_MARKER = "大李子军团";

interface Player {
  name: string;
  race: string;
  result: string;
  apm: string;
}

interface Command {
  seconds: number;
  time: string;
  text: string;
}

interface LossSummary {
  units: number;
  minerals: number;
  gas: number;
  supply: number;
  detail: string;
}

interface Engagement {
  heading: string;
  startSeconds: number;
  totalValue: number;
  lowerLossPlayer: string;
  targetLoss: LossSummary | null;
  opponentLoss: LossSummary | null;
  targetLocal: string;
  opponentLocal: string;
}

interface EcoSample {
  time: string;
  workers: string;
  armyApprox: string;
  supply: string;
  cap: string;
  bases: string;
  minerals: string;
  gas: string;
}

interface Family {
  id: string;
  name: string;
  status: "重复流程" | "候选分支";
  summary: string;
}

interface Report {
  matchup: string;
  baseName: string;
  reportPath: string;
  replayPath: string;
  markdown: string;
  metadata: Map<string, string>;
  players: Player[];
  target: Player;
  opponent: Player;
  targetCommands: Command[];
  opponentCommands: Command[];
  targetTracker: string[];
  targetContact: string;
  engagements: Engagement[];
  eco: EcoSample[];
  ecoAlerts: string[];
  family: Family;
}

const families: Array<{ test: RegExp; family: Family }> = [
  {
    test: /^zvz-(?:win|loss)-血池优先转蟑螂-/,
    family: {
      id: "ZVZ-PFR",
      name: "血池优先转蟑螂",
      status: "重复流程",
      summary: "极早血池与小狗取得主动，随后补二基地并转远程升级、蟑螂和二本。",
    },
  },
  {
    test: /^zvz-(?:win|loss)-快二本蟑螂-/,
    family: {
      id: "ZVZ-FLR",
      name: "快二本蟑螂",
      status: "重复流程",
      summary: "开局顺序可以变化，但以快二本、蟑螂房、远程一攻和蟑螂速度构成稳定核心。",
    },
  },
  {
    test: /^zvz-(?:win|loss)-狗毒爆转潜地蟑螂-/,
    family: {
      id: "ZVZ-LBR",
      name: "狗毒爆转潜地蟑螂",
      status: "候选分支",
      summary: "基地优先后用小狗毒爆控场，再转二本、蟑螂和潜地移动。",
    },
  },
  {
    test: /^zvt-(?:win|loss)-狗毒爆刺蛇-/,
    family: {
      id: "ZVT-LBH",
      name: "狗毒爆刺蛇",
      status: "重复流程",
      summary: "三基地小狗毒爆承接前中期，随后用刺蛇补充持续输出和对空。",
    },
  },
  {
    test: /^zvt-(?:win|loss)-飞龙狗毒爆-/,
    family: {
      id: "ZVT-MLB",
      name: "飞龙狗毒爆",
      status: "重复流程",
      summary: "三基地经济接二本飞龙塔，首批飞龙牵制，地面由小狗毒爆承担。",
    },
  },
  {
    test: /^zvt-(?:win|loss)-女王狗毒爆-/,
    family: {
      id: "ZVT-QLB",
      name: "女王狗毒爆",
      status: "重复流程",
      summary: "低气多女王、小狗和菌毯承接前期，再按敌方路线转毒爆、刺蛇、感染或三本。",
    },
  },
  {
    test: /^zvp-(?:win|loss)-女王刺蛇感染-/,
    family: {
      id: "ZVP-QHI",
      name: "女王刺蛇感染",
      status: "候选分支",
      summary: "基地优先三基地、多女王防守，二本后以刺蛇和感染科技承接中期。",
    },
  },
];

const aliases: Record<string, string> = {
  Drone: "农民",
  Overlord: "房子",
  Overseer: "眼虫",
  Queen: "女王",
  Zergling: "小狗",
  Baneling: "毒爆",
  Roach: "蟑螂",
  Ravager: "火蟑螂",
  ToRavager: "火蟑螂",
  Hydralisk: "刺蛇",
  Infestor: "感染虫",
  Viper: "飞蛇",
  Mutalisk: "飞龙",
  Ultralisk: "牛",
  Hatchery: "基地",
  Lair: "二本",
  Hive: "三本",
  Extractor: "气矿",
  SpawningPool: "血池",
  EvolutionChamber: "bv",
  RoachWarren: "蟑螂房",
  BanelingNest: "毒爆塔",
  HydraliskDen: "刺蛇塔",
  InfestationPit: "感染塔",
  Spire: "飞龙塔",
  UltraliskCavern: "牛塔",
  SporeCrawler: "防空",
  SpineCrawler: "地堡",
  CreepTumor: "菌毯瘤",
  MetabolicBoost: "狗速",
  CentrifugalHooks: "毒爆速",
  GlialReconstitution: "蟑螂速度",
  TunnelingClaws: "潜地移动",
  Burrow: "潜地",
  EvolveGroovedSpines: "刺蛇射程",
  EvolveMuscularAugments: "刺蛇速度",
  ZergMissileWeaponsLevel1: "远程一攻",
  ZergMissileWeaponsLevel2: "远程二攻",
  ZergGroundArmorsLevel1: "地面一甲",
  ZergGroundArmorsLevel2: "地面二甲",
  ZergMeleeWeaponsLevel1: "近战一攻",
  ZergMeleeWeaponsLevel2: "近战二攻",
  Marine: "枪兵",
  Ghost: "鬼兵",
  Marauder: "光头",
  Medivac: "运输机",
  SiegeTank: "坦克",
  SiegeTankSieged: "架起坦克",
  Reaper: "死神",
  Hellion: "火车",
  WidowMine: "地雷",
  Thor: "雷神",
  Battlecruiser: "大和",
  CommandCenter: "基地",
  OrbitalCommand: "轨道",
  Barracks: "bb",
  BarracksReactor: "bb反应堆",
  BarracksTechLab: "bb科技实验室",
  Factory: "vf",
  Starport: "vs",
  SupplyDepot: "bs",
  Refinery: "气矿",
  Gateway: "bg",
  Forge: "bf",
  CyberneticsCore: "by",
  RoboticsFacility: "vr",
  Stargate: "vs",
  TwilightCouncil: "vc",
  DarkShrine: "vd",
  Nexus: "基地",
  Zealot: "叉子",
  Stalker: "追猎",
  Adept: "使徒",
  Sentry: "哨兵",
  Archon: "白球",
  DarkTemplar: "隐刀",
  Immortal: "不朽",
  Colossus: "巨像",
  Oracle: "先知",
  VoidRay: "虚空",
};

function decodeHtml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function markdownSafe(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function translate(value: string): string {
  let result = decodeHtml(value);

  for (const [source, target] of Object.entries(aliases).sort(
    (a, b) => b[0].length - a[0].length,
  )) {
    result = result.replaceAll(source, target);
  }

  return markdownSafe(result
    .replaceAll("孵化 ", "生产 ")
    .replaceAll("建造 ", "下 ")
    .replaceAll("升级为 二本", "升级二本")
    .replaceAll("升级为 三本", "升级三本")
    .replaceAll("研究 ", "研究 ")
    .replaceAll("进化 ", "研究 "));
}

function timeToSeconds(value: string): number {
  const parts = value.split(":").map(Number);
  return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
}

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`${heading}\n`);
  if (start < 0) return "";
  const next = markdown.indexOf("\n## ", start + heading.length + 1);
  return markdown.slice(start, next < 0 ? undefined : next);
}

function subsection(markdown: string, headingContains: string): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex(
    (line) => line.startsWith("### ") && decodeHtml(line).includes(headingContains),
  );
  if (start < 0) return "";
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index]?.startsWith("### ")) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function parseMetadata(markdown: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of markdown.split(/\r?\n/).slice(0, 20)) {
    const match = line.match(/^- ([^：]+)：(.+)$/);
    if (match?.[1] && match[2]) values.set(match[1], match[2]);
  }
  return values;
}

function parsePlayers(markdown: string): Player[] {
  const block = section(markdown, "## 玩家");
  const players: Player[] = [];
  for (const line of block.split(/\r?\n/)) {
    const match = line.match(/^\| \d+ \| (.+?) \| (.+?) \| (.+?) \| (.+?) \|$/);
    if (!match?.[1]) continue;
    players.push({
      name: decodeHtml(match[1]),
      race: match[2] ?? "未知",
      result: match[3] ?? "未知",
      apm: match[4] ?? "-",
    });
  }
  return players;
}

function parseCommands(markdown: string, playerMarker: string): Command[] {
  const build = section(markdown, "## 建造与生产序列");
  const player = subsection(build, playerMarker);
  return player
    .split(/\r?\n/)
    .map((line) => line.match(/^- `([0-9]{2}:[0-9]{2})` (.+)$/))
    .filter((match): match is RegExpMatchArray => Boolean(match?.[1] && match[2]))
    .map((match) => ({
      time: match[1]!,
      seconds: timeToSeconds(match[1]!),
      text: match[2]!,
    }));
}

function parseTracker(markdown: string): string[] {
  const tracker = section(markdown, "## 实际生产、完成与技能事件");
  const player = subsection(tracker, TARGET_MARKER);
  const keyPattern =
    /建筑完成 (Hatchery|SpawningPool|RoachWarren|BanelingNest|HydraliskDen|InfestationPit|Spire|UltraliskCavern)|单位完成 (Queen|Zergling|Baneling|Roach|Ravager|Hydralisk|Infestor|Mutalisk|Ultralisk)|升级完成 (MetabolicBoost|CentrifugalHooks|GlialReconstitution|TunnelingClaws|Burrow|EvolveGroovedSpines|EvolveMuscularAugments|ZergMissileWeaponsLevel[12]|ZergGroundArmorsLevel[12]|ZergMeleeWeaponsLevel[12])/;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of player.split(/\r?\n/)) {
    if (!keyPattern.test(line)) continue;
    const key = line.replace(/^- `[^`]+` /, "").replace(/，.*$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(translate(line.replace(/（来源：.*?）/, "")));
  }
  return result.slice(0, 24);
}

function parseLoss(line: string): LossSummary | null {
  const match = decodeHtml(line).match(
    /：总损失 ([\d.]+) 个单位，([\d.]+) 矿 \/ ([\d.]+) 气 \/ ([\d.]+) 人口/,
  );
  if (!match) return null;
  return {
    units: Number(match[1]),
    minerals: Number(match[2]),
    gas: Number(match[3]),
    supply: Number(match[4]),
    detail: translate(decodeHtml(line).replace(/^- /, "")),
  };
}

function parseEngagements(markdown: string, opponentName: string): Engagement[] {
  const block = section(markdown, "## 主要交战");
  const chunks = block.split(/\n(?=### 交战 )/).slice(1);
  return chunks.map((chunk) => {
    const lines = chunk.split(/\r?\n/);
    const heading = lines[0]?.replace(/^### /, "") ?? "交战";
    const time = heading.match(/：([0-9]{2}:[0-9]{2})/i)?.[1] ?? "00:00";
    const totalValue = Number(
      lines
        .find((line) => line.includes("损失资源总值"))
        ?.match(/：([\d.]+)/)?.[1] ?? 0,
    );
    const lowerLossPlayer = decodeHtml(
      lines.find((line) => line.includes("较少损失方"))?.split("：")[1] ?? "无法判断",
    );
    const targetLossLine = lines.find((line) => decodeHtml(line).includes(TARGET_MARKER) && line.includes("总损失"));
    const opponentLossLine = lines.find((line) => decodeHtml(line).includes(opponentName) && line.includes("总损失"));
    const localIndex = lines.findIndex((line) => line.includes("开战时交战附近部队组成"));
    const localLines = localIndex >= 0 ? lines.slice(localIndex + 1, localIndex + 5) : [];
    return {
      heading,
      startSeconds: timeToSeconds(time),
      totalValue,
      lowerLossPlayer,
      targetLoss: targetLossLine ? parseLoss(targetLossLine) : null,
      opponentLoss: opponentLossLine ? parseLoss(opponentLossLine) : null,
      targetLocal: translate(
        decodeHtml(localLines.find((line) => decodeHtml(line).includes(TARGET_MARKER)) ?? "未记录附近编制")
          .replace(/^\s*- /, ""),
      ),
      opponentLocal: translate(
        decodeHtml(localLines.find((line) => decodeHtml(line).includes(opponentName)) ?? "未记录附近编制")
          .replace(/^\s*- /, ""),
      ),
    };
  });
}

function parseEco(markdown: string): { samples: EcoSample[]; alerts: string[] } {
  const eco = section(markdown, "## 经济时间线");
  const player = subsection(eco, TARGET_MARKER);
  const samples: EcoSample[] = [];
  const alerts: string[] = [];
  for (const line of player.split(/\r?\n/)) {
    const columns = line.split("|").map((value) => value.trim());
    if (/^\d{2}:\d{2}$/.test(columns[1] ?? "") && columns.length >= 14) {
      samples.push({
        time: columns[1]!,
        workers: columns[2]!,
        armyApprox: columns[3]!,
        supply: columns[4]!,
        cap: columns[5]!,
        bases: columns[6]!,
        minerals: columns[9]!,
        gas: columns[12]!,
      });
    }
    if (line.startsWith("- `") && (line.includes("余") || line.includes("人口达到"))) {
      alerts.push(line);
    }
  }
  return { samples, alerts };
}

function familyFor(baseName: string): Family {
  const match = families.find((entry) => entry.test.test(baseName));
  if (!match) throw new Error(`No family mapping for ${baseName}`);
  return match.family;
}

function keyCommands(commands: Command[], maxSeconds = 8 * 60): Command[] {
  const important =
    /Hatchery|SpawningPool|Extractor|Queen|Zergling|BanelingNest|RoachWarren|HydraliskDen|InfestationPit|Spire|UltraliskCavern|Lair|Hive|Overseer|MetabolicBoost|CentrifugalHooks|GlialReconstitution|TunnelingClaws|Burrow|Evolve|WeaponsLevel|ArmorsLevel|CommandCenter|OrbitalCommand|Barracks|Factory|Starport|Bunker|EngineeringBay|Armory|FusionCore|GhostAcademy|SupplyDepot|Refinery|Marine|Marauder|Reaper|Hellion|WidowMine|SiegeTank|Medivac|Thor|Battlecruiser|Nexus|Gateway|CyberneticsCore|RoboticsFacility|RoboticsBay|Stargate|TwilightCouncil|DarkShrine|Forge|TemplarArchive|FleetBeacon|Zealot|Stalker|Adept|Sentry|Observer|Immortal|Colossus|Disruptor|Oracle|VoidRay|Phoenix|Carrier|Tempest/;
  return commands.filter((command) => command.seconds <= maxSeconds && important.test(command.text));
}

function bucketCommands(commands: Command[]): Array<{ range: string; content: string }> {
  const buckets: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < 360; start += 30) buckets.push({ start, end: start + 29 });
  for (let start = 360; start < 480; start += 60) buckets.push({ start, end: start + 59 });

  return buckets.map(({ start, end }) => {
    const within = commands.filter((command) => command.seconds >= start && command.seconds <= end);
    const counts = new Map<string, number>();
    for (const command of within) {
      const translated = translate(command.text).replace("（队列）", "");
      counts.set(translated, (counts.get(translated) ?? 0) + 1);
    }
    const content = [...counts.entries()]
      .map(([name, count]) => `${name}${count > 1 ? ` ×${count}` : ""}`)
      .join("；");
    const format = (seconds: number) =>
      `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    return { range: `${format(start)}～${format(end)}`, content: content || "没有记录到生产或科技指令" };
  });
}

function selectEco(samples: EcoSample[]): EcoSample[] {
  if (samples.length <= 6) return samples;
  const wanted = [0, 180, 360, 540, 720, Number.POSITIVE_INFINITY];
  const selected = new Map<string, EcoSample>();
  for (const target of wanted) {
    const candidate = target === Number.POSITIVE_INFINITY
      ? samples.at(-1)
      : samples.reduce((best, sample) =>
          Math.abs(timeToSeconds(sample.time) - target) < Math.abs(timeToSeconds(best.time) - target)
            ? sample
            : best,
        samples[0]!);
    if (candidate) selected.set(candidate.time, candidate);
  }
  return [...selected.values()].sort((a, b) => timeToSeconds(a.time) - timeToSeconds(b.time));
}

function relLink(fromFile: string, toFile: string): string {
  return relative(dirname(fromFile), toFile).replaceAll("\\", "/");
}

async function loadReports(): Promise<Report[]> {
  const reports: Report[] = [];
  for (const matchup of ["zvp", "zvt", "zvz"]) {
    const directory = join(parsedRoot, matchup);
    for (const name of (await readdir(directory)).filter((value) => value.endsWith("-客观解析.md")).sort()) {
      const reportPath = join(directory, name);
      const markdown = await readFile(reportPath, "utf8");
      const baseName = name.replace(/-客观解析\.md$/, "");
      const players = parsePlayers(markdown);
      const target = players.find((player) => player.name.includes(TARGET_MARKER));
      const opponent = players.find((player) => !player.name.includes(TARGET_MARKER));
      if (!target || !opponent) throw new Error(`Player parse failed: ${name}`);
      const eco = parseEco(markdown);
      const replayPath = join(replayRoot, matchup, `${baseName}.SC2Replay`);
      reports.push({
        matchup,
        baseName,
        reportPath,
        replayPath,
        markdown,
        metadata: parseMetadata(markdown),
        players,
        target,
        opponent,
        targetCommands: parseCommands(markdown, TARGET_MARKER),
        opponentCommands: parseCommands(markdown, opponent.name),
        targetTracker: parseTracker(markdown),
        targetContact: translate(subsection(section(markdown, "## 侦查与目标接触证据"), TARGET_MARKER))
          .split(/\r?\n/)
          .filter((line) => line && !line.startsWith("### "))
          .slice(0, 4)
          .join(" "),
        engagements: parseEngagements(markdown, opponent.name),
        eco: eco.samples,
        ecoAlerts: eco.alerts,
        family: familyFor(baseName),
      });
    }
  }
  return reports;
}

function outcomeSummary(report: Report): string {
  const largest = [...report.engagements].sort((a, b) => b.totalValue - a.totalValue)[0];
  if (!largest?.targetLoss || !largest.opponentLoss) {
    return `本局最终${report.target.result}。解析器没有提供足够完整的交战损失，因此不能把结果归因到某一场交换。`;
  }
  const targetValue = largest.targetLoss.minerals + largest.targetLoss.gas;
  const opponentValue = largest.opponentLoss.minerals + largest.opponentLoss.gas;
  const comparison = targetValue > opponentValue ? "虫族付出的资源更多" : "对手付出的资源更多";
  return `本局最终${report.target.result}。最大损失聚类发生在 ${largest.heading.replace(/^交战 \d+：/, "")}，虫族损失约 ${targetValue} 资源、对手约 ${opponentValue} 资源，${comparison}；这是结果解释中最强的交战证据，但仍不能替代 Replay 画面对阵型和撤退时机的复核。`;
}

function historySummary(report: Report, all: Report[]): string {
  const sameMatchup = all.filter((item) => item.matchup === report.matchup && item.baseName !== report.baseName);
  const sameFamily = sameMatchup.filter((item) => item.family.id === report.family.id);
  const reference = sameFamily[0] ?? sameMatchup[0];
  const profile = (item: Report) => {
    const expansion = item.opponentCommands.find((command) => /Hatchery|CommandCenter|Nexus/.test(command.text));
    const technology = item.opponentCommands.find((command) => /BanelingNest|RoachWarren|Lair|Factory|Starport|Stargate|RoboticsFacility|TwilightCouncil|DarkShrine/.test(command.text));
    const unit = item.opponentCommands.find((command) => /Zergling|Roach|Baneling|Reaper|Marine|Hellion|SiegeTank|Medivac|Zealot|Stalker|Adept|Oracle|VoidRay|Immortal/.test(command.text));
    return {
      expansion: expansion ? `${expansion.time} ${translate(expansion.text)}` : "未识别第一扩张",
      technology: technology ? `${technology.time} ${translate(technology.text)}` : "未识别第一科技",
      technologyName: technology ? translate(technology.text).replace(/^.*下 /, "") : "未知",
      technologyTime: technology?.time ?? "未知",
      unit: unit ? `${unit.time} ${translate(unit.text)}` : "未识别首批核心单位",
    };
  };
  const current = profile(report);
  const compared = reference ? profile(reference) : null;
  const sameTech = compared ? current.technologyName === compared.technologyName : false;
  const historyText = reference
    ? `\`${reference.baseName}\`（Life ${reference.target.result}）`
    : "无";
  const divergence = !reference
    ? "没有历史样本可计算分叉"
    : sameTech
      ? `第一科技同类；需从 ${current.technologyTime} 附近继续比较数量、升级与出门时间`
      : `第一科技已经不同：本局 ${current.technology}；历史 ${compared?.technology}`;
  const familyText = sameFamily.length === 0
    ? "该流程族暂无第二个独立样本，只能作为候选分支。"
    : `同流程族共 ${sameFamily.length + 1} 局。`;
  return `- 历史样本：${historyText}；同对抗另有 ${sameMatchup.length} 局。\n- 本局对手开局：${current.expansion}；${current.technology}；${current.unit}。\n- 历史对手开局：${compared ? `${compared.expansion}；${compared.technology}；${compared.unit}` : "无"}。\n- 科技线是否相同：${reference ? (sameTech ? "第一科技同类" : "不同") : "无法比较"}。\n- 首次分叉点：${divergence}。\n- Life 是否改进：仅凭不同对手的单局结果无法确认；应以本页经济和交战证据判断。\n- 重复问题：未把没有目标接触指令直接认定为没侦查；资源、人口或交换问题只在本局证据支持时成立。\n\n${familyText}`;
}

function standardPathFor(report: Report): string {
  const names: Record<string, string> = {
    "ZVZ-PFR": "血池优先转蟑螂.md",
    "ZVZ-FLR": "快二本蟑螂.md",
    "ZVZ-LBR": "狗毒爆转潜地蟑螂.md",
    "ZVT-LBH": "狗毒爆刺蛇.md",
    "ZVT-MLB": "飞龙狗毒爆.md",
    "ZVT-QLB": "女王狗毒爆.md",
    "ZVP-QHI": "女王刺蛇感染.md",
  };
  const name = names[report.family.id];
  if (!name) throw new Error(`No standard path for ${report.family.id}`);
  return join(playerRoot, "standards", report.matchup, name);
}

function engagementRows(report: Report): string {
  const selected = [...report.engagements]
    .sort((a, b) => b.totalValue - a.totalValue)
    .slice(0, 3)
    .sort((a, b) => a.startSeconds - b.startSeconds);
  if (selected.length === 0) return "| - | 未识别到主要交战 | - | - |";
  return selected
    .map((engagement) => {
      const target = engagement.targetLoss
        ? `${engagement.targetLoss.minerals}矿/${engagement.targetLoss.gas}气/${engagement.targetLoss.supply}人口`
        : "未记录";
      const opponent = engagement.opponentLoss
        ? `${engagement.opponentLoss.minerals}矿/${engagement.opponentLoss.gas}气/${engagement.opponentLoss.supply}人口`
        : "未记录";
      return `| ${engagement.heading.replace(/^交战 \d+：/, "")} | ${engagement.targetLocal}<br>${engagement.opponentLocal} | 虫族 ${target}；对手 ${opponent} | ${markdownSafe(engagement.lowerLossPlayer)} |`;
    })
    .join("\n");
}

function milestoneRows(commands: Command[]): string {
  const rows = keyCommands(commands)
    .filter((command, index, array) => {
      const translated = translate(command.text);
      return array.findIndex((candidate) => translate(candidate.text) === translated) === index;
    })
    .slice(0, 24);
  return rows.map((command) => `| ${command.time} | ${translate(command.text)} | 下令时间 |`).join("\n");
}

function opponentRows(report: Report): string {
  const rows = keyCommands(report.opponentCommands, 6 * 60).slice(0, 16);
  if (rows.length === 0) return "| - | 对手关键流程未能从指令序列中识别 |";
  return rows.map((command) => `| ${command.time} | ${translate(command.text)} |`).join("\n");
}

function ecoRows(report: Report): string {
  return selectEco(report.eco)
    .map(
      (sample) =>
        `| ${sample.time} | ${sample.workers} | ${sample.armyApprox} | ${sample.supply}/${sample.cap} | ${sample.bases} | ${sample.minerals}/${sample.gas} |`,
    )
    .join("\n");
}

function reviewMarkdown(report: Report, all: Report[], outputPath: string): string {
  const parsedLink = relLink(outputPath, report.reportPath);
  const replayLink = relLink(outputPath, report.replayPath);
  const buildPath = join(buildsRoot, report.matchup, `${report.baseName}-流程提取.md`);
  const buildLink = relLink(outputPath, buildPath);
  const standardLink = relLink(outputPath, standardPathFor(report));
  const alerts = report.ecoAlerts.length > 0
    ? report.ecoAlerts.slice(0, 8).join("\n")
    : "- 采样点未触发余矿、余气或卡人口提醒。";
  const firstCore = keyCommands(report.targetCommands).slice(-8).map((command) => `${command.time} ${translate(command.text)}`).join("；");

  return `# ${report.baseName}：虫族复盘

## 样本信息

| 项目 | 内容 |
| --- | --- |
| 高玩身份 | Life（虫族） |
| Replay 账号 | ${markdownSafe(report.target.name)}（异虫，${report.target.result}，APM ${report.target.apm}） |
| 对手 | ${markdownSafe(report.opponent.name)}（${report.opponent.race}，${report.opponent.result}） |
| 对抗 | ${report.matchup} |
| 流程族 | ${report.family.id}：${report.family.name}（${report.family.status}） |
| 版本 | ${report.metadata.get("游戏版本") ?? "未知"}，Build ${report.metadata.get("Build") ?? "未知"} |
| 时长 | ${report.metadata.get("游戏时长") ?? "未知"} |
| 证据 | [客观解析](${parsedLink}) · [原始 Replay](${replayLink}) · [流程提取](${buildLink}) · [详细标准与局势判断](${standardLink}) |

## 核心结论

${report.family.summary}${outcomeSummary(report)}

## 同对抗历史对照

${historySummary(report, all)}

### 本局对手前六分钟信号

| 时间 | 对手指令证据 |
| --- | --- |
${opponentRows(report)}

## 关键转折时间线

| 时间 | 开战附近编制 | 损失 | 较少损失方 |
| --- | --- | --- | --- |
${engagementRows(report)}

## 侦查

### 事实

${report.targetContact || "客观报告没有识别到目标接触指令。"}

### 判断标准

- 目标接触只能证明某个敌方单位曾被选为目标，不能证明完整视野。
- 当前样本适合用于比较“何时补科技、何时出第一批核心单位”，不适合凭空补写当时看见了什么。
- 若信息中断，应按同流程标准中的“侦查失败兜底”暂停最贪的扩张或科技，再用房子、眼虫、小狗或菌毯重新确认。

## 运营

| 时间 | 农民 | 近似非工人人口 | 人口 | 基地 | 余矿/余气 |
| --- | ---: | ---: | ---: | ---: | ---: |
${ecoRows(report)}

### 资源与人口提醒

${alerts}

> 经济数据是约 60 秒一次的采样；不能把两个采样点之间的变化说成精确发生在某一秒。

## 兵种搭配

### 问题

- 流程核心：${report.family.name}。
- 八分钟内后段证据：${firstCore || "未识别到关键科技或主力生产指令"}。
- 兵种评价必须结合对手阵容与交战附近编制；不能只因流程名称相同就认为每局兵种比例相同。

### 推荐的即时阵容

沿用本局流程族的核心兵种，但数量和前后排条件必须按[详细标准与局势判断](${standardLink})执行。当前客观报告不能支持脱离对手阵容的固定万能比例。

### 后续转型条件

看到对手第一科技、核心单位或范围伤害后，再按标准中的“信号 → 停止什么 → 补什么 → 转型”处理；信息未知时先走侦查失败兜底。

## 关键交战

本页只保留损失规模最大的三组聚类。逐单位损失、位置和完整交战列表见[客观解析](${parsedLink})。“较少损失方”仅表示该聚类内资源损失更少，不自动等于真正打赢团战。

## 知识库使用结论

1. 本局可作为 \`${report.family.id}\` 的${report.family.status === "重复流程" ? "独立证据" : "候选证据"}。
2. 固定骨架使用[流程提取](${buildLink})中的本局时间；跨局时间窗使用流程族标准。
3. 结果为${report.target.result}，只记录样本结果，不据此宣称流程胜率。
4. 新 Replay 匹配该流程时，应先对齐基地、二本、第一科技和首批核心单位，再比较交战与经济偏差。

## 下一局执行清单

1. 02:30 前确认对手是否正常扩张；没有信息时不默认安全。
2. 03:30～05:00 确认第一生产科技和首批出门单位，再决定最贪的基地或科技是否继续。
3. 按[详细标准与局势判断](${standardLink})检查当前流程的合格条件；不合格就先补最低安全兵力。
4. 主力接触前确认侦测、人口、核心升级、交战面和撤退路线。
5. 交换后先看损失、农民、基地和存款，再决定补兵、恢复经济或转型。

## 数据局限

- Replay 为 5.0.15.97579，版本知识手册为 5.0.16b；属性、造价和科技前置以版本手册为准。
- 解析库对 Build 97579 使用协议回退，完整玩家操作流因能力数据路径缺失未生成。
- 建造与生产序列是下令时间；完成状态以 Tracker 小节为准。
- 精确走位、完整战争迷雾和玩家主观意图需要 Replay 画面复核。
`;
}

function buildMarkdown(report: Report, outputPath: string): string {
  const parsedLink = relLink(outputPath, report.reportPath);
  const reviewPath = join(reviewsRoot, report.matchup, `${report.baseName}-虫族复盘.md`);
  const reviewLink = relLink(outputPath, reviewPath);
  const replayLink = relLink(outputPath, report.replayPath);
  const standardLink = relLink(outputPath, standardPathFor(report));
  const buckets = bucketCommands(report.targetCommands);
  const tracker = report.targetTracker.length > 0 ? report.targetTracker.join("\n") : "- 未提取到关键 Tracker 完成事件。";

  return `# ${report.baseName}：流程提取

## 流程定位

- 对抗：\`${report.matchup}\`
- 流程族：\`${report.family.id}\` ${report.family.name}
- 状态：${report.family.status}
- 目标玩家结果：${report.target.result}
- 说明：本页复原本局实际下令节奏，不把它直接改写成通用标准。
- 证据：[客观解析](${parsedLink}) · [虫族复盘](${reviewLink}) · [原始 Replay](${replayLink}) · [详细标准与局势判断](${standardLink})

## 本局关键里程碑

| 时间 | 动作 | 证据性质 |
| --- | --- | --- |
${milestoneRows(report.targetCommands)}

## 前八分钟逐窗口复原

| 时间窗口 | 本局指令汇总 |
| --- | --- |
${buckets.map((bucket) => `| ${bucket.range} | ${bucket.content} |`).join("\n")}

> 同一窗口内按指令聚合；生产数量来自该窗口实际下令次数。时间仍是下令时间，不是完成时间。

## Tracker 首次确认

${tracker}

## 流程检查点

| 阶段 | 本局必须核对的事实 | 进入下一阶段的条件 | 信息不足时 |
| --- | --- | --- | --- |
| 开局至二基地 | 对手是否正常扩张、是否早气或早兵 | 二基地安全、女王和第一批兵能承接压力 | 暂停最贪的农民，补最低防守并二次侦查 |
| 二至三基地 | 对手第一生产科技、出门时间 | 三基地不被直接打断，菌毯和兵力能连接 | 延后三/四基地或科技，优先补兵 |
| 二本转型 | 本局第一主科技是否按计划完成 | 核心兵种、升级、气矿与基地经济匹配 | 不同时开过多科技；先完成一个可作战兵种 |
| 首次主力交战 | 开战附近真实编制和对手范围伤害 | 有侦测、阵型空间和撤退路线 | 避免在未知坦克/地雷/毒爆/范围伤害前硬接 |

## 与流程族标准的关系

${report.family.summary}本局是该流程族的${report.family.status === "重复流程" ? "组成样本" : "单样本候选"}。标准时间窗应由同族全部样本计算，本页时间不能单独升级为“必须时间”。

## 数据局限

- 完整操作流未生成，因此没有把镜头、编队或全部攻击指令写进流程。
- 重复建筑指令可能包含取消或重下；是否完成必须回查 Tracker。
- 本页只提取 \`<大李子军团> clo\` 的虫族流程；对手流程仅在复盘页用于局势对照。
`;
}

async function main(): Promise<void> {
  const reports = await loadReports();
  for (const matchup of ["zvp", "zvt", "zvz"]) {
    await mkdir(join(reviewsRoot, matchup), { recursive: true });
    await mkdir(join(buildsRoot, matchup), { recursive: true });
  }

  for (const report of reports) {
    const reviewPath = join(reviewsRoot, report.matchup, `${report.baseName}-虫族复盘.md`);
    const buildPath = join(buildsRoot, report.matchup, `${report.baseName}-流程提取.md`);
    await writeFile(reviewPath, reviewMarkdown(report, reports, reviewPath), "utf8");
    await writeFile(buildPath, buildMarkdown(report, buildPath), "utf8");
  }

  console.log(`Generated ${reports.length} reviews and ${reports.length} build extracts.`);
}

await main();
