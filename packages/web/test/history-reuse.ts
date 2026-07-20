import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const temporaryRoot = await mkdtemp(join(tmpdir(), "sc2-web-history-"));
const codexRoot = join(temporaryRoot, "codex");
const jobsRoot = join(temporaryRoot, "jobs");
const repositoryRoot = resolve(import.meta.dir, "../../..");
const sourceCodexRoot = join(repositoryRoot, "packages", "codex");
const replayFile = "sc_demo3.SC2Replay";
const reportFile = "sc_demo3.md";
const reviewFile = "sc_demo3(zvp)-疯狂的二大爷-复盘.md";
const optimizationFile = "sc_demo3(zvp)-疯狂的二大爷-流程优化.md";
let server: ReturnType<typeof Bun.spawn> | null = null;

try {
  await mkdir(join(codexRoot, "replay"), { recursive: true });
  await mkdir(join(codexRoot, "replay_md"), { recursive: true });
  await mkdir(join(codexRoot, "analysis", "zvp"), { recursive: true });
  await Promise.all([
    copyFile(
      join(sourceCodexRoot, "replay", replayFile),
      join(codexRoot, "replay", replayFile),
    ),
    copyFile(
      join(sourceCodexRoot, "replay_md", reportFile),
      join(codexRoot, "replay_md", reportFile),
    ),
    copyFile(
      join(sourceCodexRoot, "analysis", "zvp", reviewFile),
      join(codexRoot, "analysis", "zvp", reviewFile),
    ),
    copyFile(
      join(sourceCodexRoot, "analysis", "zvp", optimizationFile),
      join(codexRoot, "analysis", "zvp", optimizationFile),
    ),
  ]);

  server = Bun.spawn(
    [process.execPath, "run", join(repositoryRoot, "packages", "web", "src", "index.ts")],
    {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        PORT: "0",
        SC2_CODEX_ROOT: codexRoot,
        SC2_WEB_DATA_ROOT: jobsRoot,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  if (!(server.stdout instanceof ReadableStream)) {
    throw new Error("Web server stdout is not readable");
  }
  const reader = server.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let serverUrl = "";
  while (!serverUrl) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`Web server exited before startup: ${output}`);
    output += decoder.decode(chunk.value, { stream: true });
    serverUrl = output.match(/SC2 AI Coach Web: (https?:\/\/\S+)/)?.[1] ?? "";
  }
  reader.releaseLock();

  const form = new FormData();
  form.set("replay", Bun.file(join(sourceCodexRoot, "replay", replayFile)), replayFile);
  form.set("targetPlayer", "loser");
  const response = await fetch(new URL("/api/jobs", serverUrl), {
    method: "POST",
    body: form,
  });
  if (!response.ok) throw new Error(await response.text());

  const events = (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const completed = events.find((event) => event.type === "complete");
  if (completed?.reused !== true) {
    throw new Error("Expected the existing Replay analysis to be reused");
  }

  for (const key of ["reviewUrl", "optimizationUrl"] as const) {
    const path = completed[key];
    if (typeof path !== "string") throw new Error(`Missing ${key}`);
    const documentResponse = await fetch(new URL(path, serverUrl));
    if (!documentResponse.ok || !(await documentResponse.text()).trim()) {
      throw new Error(`Historical ${key} is not available`);
    }
  }

  console.log(
    JSON.stringify({
      reused: completed.reused,
      replayFile: completed.replayFile,
      reviewPath: completed.reviewPath,
      optimizationPath: completed.optimizationPath,
    }),
  );
} finally {
  server?.kill();
  await rm(temporaryRoot, { recursive: true, force: true });
}
