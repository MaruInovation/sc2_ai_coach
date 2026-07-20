import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { runCoachAgent } from "../src/agent/coach-agent.ts";

const workspaceRoot = await mkdtemp(join(tmpdir(), "sc2-agent-smoke-"));
const repositoryRoot = resolve(import.meta.dir, "../../..");
let requestCount = 0;

const mockServer = Bun.serve({
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/chat/completions") {
      return new Response("Not Found", { status: 404 });
    }

    await request.json();
    requestCount += 1;

    if (requestCount === 1) {
      return Response.json({
        id: "chatcmpl-parse",
        object: "chat.completion",
        created: 1,
        model: "mock-model",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "parse-1",
                  type: "function",
                  function: {
                    name: "parse_replay",
                    arguments: JSON.stringify({ replayFile: "smoke.SC2Replay" }),
                  },
                },
              ],
            },
          },
        ],
      });
    }

    if (requestCount === 2) {
      return Response.json({
        id: "chatcmpl-write",
        object: "chat.completion",
        created: 2,
        model: "mock-model",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "write-review",
                  type: "function",
                  function: {
                    name: "write_analysis",
                    arguments: JSON.stringify({
                      path: "analysis/zvp/smoke-player-复盘.md",
                      content: "# Smoke Review\n",
                    }),
                  },
                },
                {
                  id: "write-optimization",
                  type: "function",
                  function: {
                    name: "write_analysis",
                    arguments: JSON.stringify({
                      path: "analysis/zvp/smoke-player-流程优化.md",
                      content: "# Smoke Optimization\n",
                    }),
                  },
                },
              ],
            },
          },
        ],
      });
    }

    return Response.json({
      id: "chatcmpl-final",
      object: "chat.completion",
      created: 3,
      model: "mock-model",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: "Smoke analysis complete." },
        },
      ],
    });
  },
});

try {
  await mkdir(join(workspaceRoot, "replay"), { recursive: true });
  await mkdir(join(workspaceRoot, "replay_md"), { recursive: true });
  await copyFile(
    join(repositoryRoot, "packages", "codex", "replay", "sc_demo3.SC2Replay"),
    join(workspaceRoot, "replay", "smoke.SC2Replay"),
  );
  await copyFile(
    join(repositoryRoot, "packages", "codex", "replay_md", "sc_demo3.md"),
    join(workspaceRoot, "replay_md", "smoke.md"),
  );

  const result = await runCoachAgent({
    workspaceRoot,
    replayFile: "smoke.SC2Replay",
    provider: {
      baseUrl: new URL("v1", mockServer.url).toString().replace(/\/$/, ""),
      apiKey: "local-smoke-key",
      model: "mock-model",
    },
    maxTurns: 4,
  });

  if (result.summary !== "Smoke analysis complete.") {
    throw new Error("Unexpected agent summary");
  }
  await readFile(join(workspaceRoot, result.reviewPath), "utf8");
  await readFile(join(workspaceRoot, result.optimizationPath), "utf8");
  console.log(JSON.stringify({ requestCount, ...result }));
} finally {
  mockServer.stop(true);
  await rm(workspaceRoot, { recursive: true, force: true });
}
