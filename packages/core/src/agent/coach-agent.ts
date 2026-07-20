import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";

import OpenAI from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";

import { runReplayParserTool } from "../tools/replay/tool.ts";

export interface CoachProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export interface RunCoachAgentInput {
  workspaceRoot: string;
  replayFile: string;
  targetPlayer?: string;
  provider: CoachProviderConfig;
  maxTurns?: number;
  onProgress?: (event: CoachProgressEvent) => void;
}

export interface CoachProgressEvent {
  phase: "preparing" | "model" | "tool" | "writing" | "complete";
  progress: number;
  message: string;
  detail?: string;
  turn?: number;
}

export interface CoachAgentResult {
  summary: string;
  reviewPath: string;
  optimizationPath: string;
}

function reportProgress(
  input: RunCoachAgentInput,
  event: CoachProgressEvent,
): void {
  try {
    input.onProgress?.(event);
  } catch {
    // Progress reporting must never interrupt Replay analysis.
  }
}

function toolProgressMessage(toolCall: ToolCall): {
  message: string;
  detail?: string;
} {
  const args = parseArguments(toolCall);
  switch (toolCall.function.name) {
    case "parse_replay":
      return { message: "正在解析 Replay", detail: String(args.replayFile ?? "") };
    case "list_files":
      return { message: "正在读取历史分析目录", detail: String(args.path ?? "") };
    case "read_text_file":
      return { message: "正在读取分析资料", detail: String(args.path ?? "") };
    case "search_knowledge":
      return { message: "正在检索知识库", detail: String(args.query ?? "") };
    case "write_analysis":
      return { message: "正在生成 Markdown 文档", detail: String(args.path ?? "") };
    default:
      return { message: `正在执行工具 ${toolCall.function.name}` };
  }
}

interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

type FileArea = "workspace" | "core";

const coreRoot = resolve(import.meta.dir, "../..");

const toolDefinitions: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "parse_replay",
      description:
        "Parse a Replay from workspaceRoot/replay into workspaceRoot/replay_md.",
      parameters: {
        type: "object",
        properties: {
          replayFile: { type: "string" },
          force: { type: "boolean", default: false },
        },
        required: ["replayFile"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description:
        "List files under an allowed workspace or core directory. Use it for Replay reports, matchup history, prompts, and knowledge samples.",
      parameters: {
        type: "object",
        properties: {
          area: { type: "string", enum: ["workspace", "core"] },
          path: { type: "string" },
        },
        required: ["area", "path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_text_file",
      description:
        "Read a line range from an allowed Markdown or JSON text file. Paginate until the complete Replay report and required rules have been read.",
      parameters: {
        type: "object",
        properties: {
          area: { type: "string", enum: ["workspace", "core"] },
          path: { type: "string" },
          startLine: { type: "integer", minimum: 1, default: 1 },
          maxLines: {
            type: "integer",
            minimum: 1,
            maximum: 1000,
            default: 400,
          },
        },
        required: ["area", "path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_knowledge",
      description:
        "Search Markdown files in core/knowledge-base, including version, pro, high-level, and vs-ai categories.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          categories: {
            type: "array",
            items: {
              type: "string",
              enum: ["version", "pro", "high-level", "vs-ai"],
            },
          },
          maxMatches: {
            type: "integer",
            minimum: 1,
            maximum: 80,
            default: 30,
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_analysis",
      description:
        "Write one final Markdown document under workspaceRoot/analysis. Use once for the review and once for the optimization document.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
];

function ensureInside(base: string, candidate: string): string {
  const root = resolve(base);
  const target = resolve(root, candidate);

  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error(`Path escapes allowed root: ${candidate}`);
  }

  return target;
}

function allowedAreaPath(
  workspaceRoot: string,
  area: FileArea,
  path: string,
): string {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const first = normalized.split("/")[0];
  const allowed =
    area === "workspace"
      ? new Set(["replay_md", "analysis"])
      : new Set(["prompts", "knowledge-base", "skills"]);

  if (!first || !allowed.has(first)) {
    throw new Error(`Path is not allowed in ${area}: ${path}`);
  }

  return ensureInside(area === "workspace" ? workspaceRoot : coreRoot, normalized);
}

async function listFiles(root: string, limit = 300): Promise<string[]> {
  const result: string[] = [];

  async function visit(current: string): Promise<void> {
    if (result.length >= limit) return;

    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return;
      }
      throw error;
    }

    for (const entry of entries) {
      if (result.length >= limit) return;
      const path = resolve(current, entry.name);

      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile()) {
        result.push(path);
      }
    }
  }

  await visit(root);
  return result;
}

function parseArguments(toolCall: ToolCall): Record<string, unknown> {
  try {
    return JSON.parse(toolCall.function.arguments) as Record<string, unknown>;
  } catch {
    throw new Error(`Invalid JSON arguments for ${toolCall.function.name}`);
  }
}

function requireString(
  args: Record<string, unknown>,
  key: string,
): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value;
}

async function executeTool(
  workspaceRoot: string,
  toolCall: ToolCall,
  writtenDocuments: Set<string>,
): Promise<string> {
  const args = parseArguments(toolCall);

  switch (toolCall.function.name) {
    case "parse_replay": {
      return JSON.stringify(
        await runReplayParserTool(workspaceRoot, {
          replayFile: requireString(args, "replayFile"),
          force: args.force === true,
        }),
      );
    }

    case "list_files": {
      const area = requireString(args, "area") as FileArea;
      if (area !== "workspace" && area !== "core") {
        throw new Error("area must be workspace or core");
      }
      const directory = allowedAreaPath(
        workspaceRoot,
        area,
        requireString(args, "path"),
      );
      const files = await listFiles(directory);
      const base = area === "workspace" ? resolve(workspaceRoot) : coreRoot;
      return JSON.stringify(files.map((file) => relative(base, file).replaceAll("\\", "/")));
    }

    case "read_text_file": {
      const area = requireString(args, "area") as FileArea;
      if (area !== "workspace" && area !== "core") {
        throw new Error("area must be workspace or core");
      }
      const path = allowedAreaPath(
        workspaceRoot,
        area,
        requireString(args, "path"),
      );
      if (!new Set([".md", ".json", ".txt"]).has(extname(path).toLowerCase())) {
        throw new Error("read_text_file only supports Markdown, JSON, or text files");
      }
      const lines = (await readFile(path, "utf8")).split(/\r?\n/);
      const startLine =
        typeof args.startLine === "number" ? Math.max(1, args.startLine) : 1;
      const maxLines =
        typeof args.maxLines === "number"
          ? Math.min(1000, Math.max(1, args.maxLines))
          : 400;
      const selected = lines.slice(startLine - 1, startLine - 1 + maxLines);
      return JSON.stringify({
        startLine,
        endLine: startLine + selected.length - 1,
        totalLines: lines.length,
        content: selected.join("\n"),
      });
    }

    case "search_knowledge": {
      const query = requireString(args, "query").toLowerCase();
      const requested = Array.isArray(args.categories)
        ? args.categories.filter((value): value is string => typeof value === "string")
        : ["version", "pro", "high-level", "vs-ai"];
      const categories = requested.filter((value) =>
        new Set(["version", "pro", "high-level", "vs-ai"]).has(value),
      );
      const maxMatches =
        typeof args.maxMatches === "number"
          ? Math.min(80, Math.max(1, args.maxMatches))
          : 30;
      const matches: Array<{
        path: string;
        line: number;
        context: string;
      }> = [];

      for (const category of categories) {
        const categoryRoot = resolve(coreRoot, "knowledge-base", category);
        for (const file of await listFiles(categoryRoot)) {
          if (extname(file).toLowerCase() !== ".md") continue;
          const lines = (await readFile(file, "utf8")).split(/\r?\n/);
          for (let index = 0; index < lines.length; index += 1) {
            if (!lines[index]?.toLowerCase().includes(query)) continue;
            matches.push({
              path: relative(coreRoot, file).replaceAll("\\", "/"),
              line: index + 1,
              context: lines
                .slice(Math.max(0, index - 2), Math.min(lines.length, index + 3))
                .join("\n"),
            });
            if (matches.length >= maxMatches) return JSON.stringify(matches);
          }
        }
      }

      return JSON.stringify(matches);
    }

    case "write_analysis": {
      const relativePath = requireString(args, "path").replaceAll("\\", "/");
      const content = requireString(args, "content");

      if (!relativePath.startsWith("analysis/") || extname(relativePath) !== ".md") {
        throw new Error("Analysis path must be a Markdown file under analysis/");
      }

      const path = ensureInside(workspaceRoot, relativePath);
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, content);
      writtenDocuments.add(relativePath);
      return JSON.stringify({ path: relativePath, bytes: new Blob([content]).size });
    }

    default:
      throw new Error(`Unknown tool: ${toolCall.function.name}`);
  }
}

async function callModel(
  client: OpenAI,
  model: string,
  messages: ChatCompletionMessageParam[],
): Promise<{ content: string; toolCalls: ToolCall[] }> {
  const completion = await client.chat.completions.create({
    model,
    messages,
    tools: toolDefinitions,
    tool_choice: "auto",
  });

  const message = completion.choices[0]?.message;
  if (!message) throw new Error("Model response did not contain a message");

  const toolCalls = (message.tool_calls ?? [])
    .filter((call) => call.type === "function")
    .map((call) => ({
      id: call.id,
      type: "function" as const,
      function: call.function,
    }));

  return {
    content: message.content ?? "",
    toolCalls,
  };
}

export async function runCoachAgent(
  input: RunCoachAgentInput,
): Promise<CoachAgentResult> {
  if (!input.provider.apiKey) throw new Error("Provider apiKey is required");
  if (!input.provider.model) throw new Error("Provider model is required");
  if (!input.provider.baseUrl.trim()) throw new Error("Provider baseUrl is required");

  let currentProgress = 3;
  const advance = (value: number): number => {
    currentProgress = Math.max(currentProgress, Math.min(99, value));
    return currentProgress;
  };
  reportProgress(input, {
    phase: "preparing",
    progress: currentProgress,
    message: "正在准备 Replay 分析环境",
  });

  const workspaceRoot = resolve(input.workspaceRoot);
  const client = new OpenAI({
    apiKey: input.provider.apiKey,
    baseURL: input.provider.baseUrl.trim().replace(/\/$/, ""),
    timeout: input.provider.timeoutMs ?? 180_000,
    maxRetries: 0,
  });
  const [skill, coachingSpecification] = await Promise.all([
    readFile(resolve(coreRoot, "skills", "sc2-replay-coach", "SKILL.md"), "utf8"),
    readFile(resolve(coreRoot, "prompts", "sc2-replay-coach.md"), "utf8"),
  ]);
  reportProgress(input, {
    phase: "preparing",
    progress: advance(8),
    message: "已加载 Coach Skill 与分析规范",
  });
  const writtenDocuments = new Set<string>();
  const targetDescription =
    input.targetPlayer === "winner"
      ? "analyze the winning player"
      : input.targetPlayer === "loser" || !input.targetPlayer?.trim()
        ? "analyze the losing player"
        : input.targetPlayer.trim();
  const messages: ChatCompletionMessageParam[] = [
    {
      role: "system",
      content: [
        "You are the SC2 Replay Coach agent hosted by @sc2-ai-coach/core.",
        "Follow the canonical Skill and coaching specification below.",
        "Use tools for all file access. Call parse_replay before analysis.",
        "Use write_analysis exactly twice for the final review and optimization documents.",
        "Do not expose secrets or include the API key in any output.",
        "\n# Canonical Skill\n",
        skill,
        "\n# Canonical Coaching Specification\n",
        coachingSpecification,
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Analyze Replay: ${input.replayFile}`,
        `Target player: ${targetDescription}`,
        "Generate the complete review and optimization Markdown documents in analysis/.",
      ].join("\n"),
    },
  ];

  for (let turn = 0; turn < (input.maxTurns ?? 24); turn += 1) {
    reportProgress(input, {
      phase: "model",
      progress: advance(12 + turn * 4),
      message: `Agent 正在进行第 ${turn + 1} 轮分析`,
      turn: turn + 1,
    });
    const response = await callModel(client, input.provider.model, messages);
    if (response.content.trim()) {
      reportProgress(input, {
        phase: "model",
        progress: advance(currentProgress + 1),
        message: "Agent 返回了阶段性分析",
        detail: response.content.trim().slice(0, 4000),
        turn: turn + 1,
      });
    }
    messages.push({
      role: "assistant",
      content: response.content,
      tool_calls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
    });

    if (response.toolCalls.length === 0) {
      const reviewPath = [...writtenDocuments].find((path) => path.endsWith("-复盘.md"));
      const optimizationPath = [...writtenDocuments].find((path) =>
        path.endsWith("-流程优化.md"),
      );

      if (reviewPath && optimizationPath) {
        reportProgress(input, {
          phase: "complete",
          progress: 100,
          message: "Replay 分析与文档生成完成",
        });
        return {
          summary: response.content,
          reviewPath,
          optimizationPath,
        };
      }

      messages.push({
        role: "user",
        content:
          "The task is incomplete. Use write_analysis to create both required Markdown documents, then validate them before finishing.",
      });
      continue;
    }

    for (const toolCall of response.toolCalls) {
      const toolStatus = toolProgressMessage(toolCall);
      const isWriting = toolCall.function.name === "write_analysis";
      reportProgress(input, {
        phase: isWriting ? "writing" : "tool",
        progress: advance(
          isWriting ? Math.max(78, currentProgress + 6) : currentProgress + 2,
        ),
        message: toolStatus.message,
        detail: toolStatus.detail,
        turn: turn + 1,
      });
      let result: string;
      try {
        result = await executeTool(workspaceRoot, toolCall, writtenDocuments);
      } catch (error) {
        result = JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        });
      }
      reportProgress(input, {
        phase: isWriting ? "writing" : "tool",
        progress: advance(currentProgress + (isWriting ? 5 : 1)),
        message: `${toolStatus.message}完成`,
        detail: toolStatus.detail,
        turn: turn + 1,
      });
      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: result,
      });
    }
  }

  throw new Error("Coach agent reached its maximum turn limit before completion");
}
