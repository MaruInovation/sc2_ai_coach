# Replay Tool Contract

## `parse_replay`

Use this tool to turn one Replay in the supplied analysis workspace into its objective Markdown report.

Input:

```json
{
  "replayFile": "example.SC2Replay",
  "force": false
}
```

Rules:

- Pass a file name only, never a directory or absolute path.
- The file must exist directly under `workspaceRoot/replay/`.
- The extension must be `.SC2Replay`, compared case-insensitively.
- With `force: false`, the tool reuses `workspaceRoot/replay_md/<name>.md` when it is not older than the Replay.
- With `force: true`, the tool regenerates the report.

Successful output includes the Replay-relative input path, Markdown-relative output path, whether the parser ran, and a short status message.

If the tool fails, report the parser error. Do not fabricate a Replay report or continue with an older report when the Replay is newer.
