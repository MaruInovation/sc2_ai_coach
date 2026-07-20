import { fileURLToPath } from "node:url";

import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { runReplayParserTool } from "@sc2-ai-coach/core/tools/replay";
import { z } from "zod";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));

const parseReplayInput = z.object({
  replayFile: z
    .string()
    .min(1)
    .describe("File name of a Replay stored directly under replay/"),
  force: z
    .boolean()
    .default(false)
    .describe("Regenerate the Markdown report even when it is current"),
});

const parseReplayOutput = z.object({
  replayPath: z.string(),
  reportPath: z.string(),
  parsed: z.boolean(),
  message: z.string(),
});

const server = new McpServer(
  { name: "sc2-replay", version: "1.0.0" },
  {
    instructions:
      "Use parse_replay before coaching an SC2 Replay. The implementation and workflow are owned by @sc2-ai-coach/core.",
  },
);

server.registerTool(
  "parse_replay",
  {
    title: "Parse StarCraft II Replay",
    description:
      "Parse one .SC2Replay file from replay/ into replay_md/*.md, reusing a current report unless force is true.",
    inputSchema: parseReplayInput,
    outputSchema: parseReplayOutput,
  },
  async ({ replayFile, force }) => {
    try {
      const output = await runReplayParserTool(workspaceRoot, {
        replayFile,
        force,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: error instanceof Error ? error.message : String(error),
          },
        ],
        isError: true,
      };
    }
  },
);

await server.connect(new StdioServerTransport());
