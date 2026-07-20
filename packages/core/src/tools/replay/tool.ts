import { stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

import { parseReplayFile } from "./index.ts";

export interface ParseReplayToolInput {
  replayFile: string;
  force?: boolean;
}

export interface ParseReplayToolResult {
  replayPath: string;
  reportPath: string;
  parsed: boolean;
  message: string;
}

function validateReplayFileName(replayFile: string): void {
  if (
    basename(replayFile) !== replayFile ||
    replayFile.includes("/") ||
    replayFile.includes("\\")
  ) {
    throw new Error("replayFile must be a file name without a directory");
  }

  if (extname(replayFile).toLowerCase() !== ".sc2replay") {
    throw new Error("replayFile must have the .SC2Replay extension");
  }
}

async function fileStat(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    throw error;
  }
}

export async function runReplayParserTool(
  workspaceRoot: string,
  input: ParseReplayToolInput,
): Promise<ParseReplayToolResult> {
  validateReplayFileName(input.replayFile);

  const root = resolve(workspaceRoot);
  const replayPath = join(root, "replay", input.replayFile);
  const reportFile = `${basename(input.replayFile, extname(input.replayFile))}.md`;
  const reportPath = join(root, "replay_md", reportFile);
  const replayInfo = await fileStat(replayPath);

  if (!replayInfo?.isFile()) {
    throw new Error(`Replay does not exist: replay/${input.replayFile}`);
  }

  const reportInfo = await fileStat(reportPath);
  const shouldParse =
    input.force === true ||
    !reportInfo?.isFile() ||
    reportInfo.mtimeMs < replayInfo.mtimeMs;

  if (shouldParse) {
    await parseReplayFile(replayPath, reportPath);

    const generated = await fileStat(reportPath);
    if (!generated?.isFile()) {
      throw new Error("Replay parser completed without creating the Markdown report");
    }
  }

  return {
    replayPath: `replay/${input.replayFile}`,
    reportPath: `replay_md/${reportFile}`,
    parsed: shouldParse,
    message: shouldParse
      ? `Parsed replay/${input.replayFile} into replay_md/${reportFile}`
      : `Reused current report replay_md/${reportFile}`,
  };
}
