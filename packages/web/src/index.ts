import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";

import {
  runCoachAgent,
  type CoachProgressEvent,
} from "@sc2-ai-coach/core/agent";

const packageRoot = join(import.meta.dir, "..");
const dataRoot = resolve(
  Bun.env.SC2_WEB_DATA_ROOT ?? join(packageRoot, "data", "jobs"),
);
const codexRoot = resolve(
  Bun.env.SC2_CODEX_ROOT ?? join(packageRoot, "..", "codex"),
);
const port = Number(Bun.env.PORT ?? 3087);
const maximumReplayBytes = 32 * 1024 * 1024;
const modelRequestTimeoutMs = 10 * 60 * 1000;

interface JobMetadata {
  id: string;
  replayFile: string;
  replaySha256?: string;
  targetPlayer?: string;
  summary: string;
  reviewPath: string;
  optimizationPath: string;
  createdAt: string;
  documentRoot?: "job" | "codex";
  reused?: boolean;
}

interface AnalysisDocuments {
  reviewPath: string;
  optimizationPath: string;
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function safeSegment(value: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(value);
}

function formString(form: { get(name: string): unknown }, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function sanitizeReplayName(fileName: string): string {
  const name = basename(fileName).replace(/[^\p{L}\p{N}._()\- ]/gu, "_");
  if (!name || extname(name).toLowerCase() !== ".sc2replay") {
    throw new Error("只支持 .SC2Replay 文件");
  }
  return name;
}

async function sha256(value: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await value.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function fileSha256(path: string): Promise<string> {
  return sha256(Bun.file(path));
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];

  async function visit(directory: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return;
      }
      throw error;
    }

    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
    }
  }

  await visit(root);
  return files;
}

async function findReplayByHash(
  uploadedReplay: File,
  replayFile: string,
  replaySha256: string,
): Promise<string | null> {
  const replayRoot = join(codexRoot, "replay");
  const files = (await listFiles(replayRoot)).filter(
    (path) => extname(path).toLowerCase() === ".sc2replay",
  );
  files.sort((left, right) =>
    basename(left) === replayFile ? -1 : basename(right) === replayFile ? 1 : 0,
  );

  for (const path of files) {
    const info = await stat(path);
    if (info.size !== uploadedReplay.size) continue;
    if ((await fileSha256(path)) === replaySha256) return basename(path);
  }

  return null;
}

function analysisPairKey(path: string, marker: "复盘" | "流程优化"): string {
  return path.replace(`-${marker}`, "");
}

function normalizePlayerName(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/^<[^>]+>\s*/, "")
    .trim();
}

async function findTargetPlayerName(
  replayFile: string,
  targetPlayer: "loser" | "winner",
): Promise<string | null> {
  const reportFile = `${basename(replayFile, extname(replayFile))}.md`;
  const report = Bun.file(join(codexRoot, "replay_md", reportFile));
  if (!(await report.exists())) return null;
  const expectedResult = targetPlayer === "winner" ? "胜利" : "失败";

  for (const line of (await report.text()).split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells[3] === expectedResult && cells[1]) {
      return normalizePlayerName(cells[1]);
    }
  }

  return null;
}

async function findAnalysisDocuments(
  replayFile: string,
  targetPlayer: "loser" | "winner",
): Promise<AnalysisDocuments | null> {
  const replayName = basename(replayFile, extname(replayFile));
  const belongsToReplay = (path: string): boolean => {
    const fileName = basename(path);
    if (!fileName.startsWith(replayName)) return false;
    const separator = fileName[replayName.length];
    return separator === "-" || separator === "(";
  };
  const targetPlayerName = await findTargetPlayerName(replayFile, targetPlayer);
  if (!targetPlayerName) return null;
  const analysisRoot = join(codexRoot, "analysis");
  const files = (await listFiles(analysisRoot))
    .filter((path) => extname(path).toLowerCase() === ".md")
    .map((path) => relative(codexRoot, path).replaceAll("\\", "/"));
  const optimizationByKey = new Map(
    files
      .filter((path) => belongsToReplay(path) && path.includes("-流程优化"))
      .map((path) => [analysisPairKey(path, "流程优化"), path]),
  );
  const pairedCandidates = files
    .filter((path) => belongsToReplay(path) && path.includes("-复盘"))
    .map((reviewPath) => ({
      reviewPath,
      optimizationPath: optimizationByKey.get(analysisPairKey(reviewPath, "复盘")),
    }))
    .filter(
      (candidate): candidate is AnalysisDocuments =>
        typeof candidate.optimizationPath === "string",
    );
  const candidates: AnalysisDocuments[] = [];
  for (const candidate of pairedCandidates) {
    const firstLine = (await readFile(join(codexRoot, candidate.reviewPath), "utf8"))
      .split(/\r?\n/, 1)[0] ?? "";
    if (normalizePlayerName(firstLine).includes(targetPlayerName)) {
      candidates.push(candidate);
    }
  }

  if (candidates.length === 0) return null;
  const dated = await Promise.all(
    candidates.map(async (candidate) => ({
      ...candidate,
      modifiedAt: Math.max(
        (await stat(join(codexRoot, candidate.reviewPath))).mtimeMs,
        (await stat(join(codexRoot, candidate.optimizationPath))).mtimeMs,
      ),
    })),
  );
  dated.sort((left, right) => right.modifiedAt - left.modifiedAt);
  return dated[0] ?? null;
}

async function chooseReplayFileName(
  replayFile: string,
  replaySha256: string,
): Promise<string> {
  const replayRoot = join(codexRoot, "replay");
  const originalPath = join(replayRoot, replayFile);
  if (!(await Bun.file(originalPath).exists())) return replayFile;
  if ((await fileSha256(originalPath)) === replaySha256) return replayFile;

  const extension = extname(replayFile);
  const name = basename(replayFile, extension);
  return `${name}-${replaySha256.slice(0, 12)}${extension}`;
}

function jobPayload(metadata: JobMetadata) {
  return {
    type: "complete",
    ...metadata,
    reviewUrl: `/api/jobs/${metadata.id}/documents/review`,
    optimizationUrl: `/api/jobs/${metadata.id}/documents/optimization`,
    reviewDownloadUrl: `/api/jobs/${metadata.id}/documents/review?download=1`,
    optimizationDownloadUrl: `/api/jobs/${metadata.id}/documents/optimization?download=1`,
  };
}

async function createCoachJob(request: Request): Promise<Response> {
  const form = await request.formData();
  const replay = form.get("replay");
  const baseUrl = formString(form, "baseUrl");
  const apiKey = formString(form, "apiKey");
  const model = formString(form, "model");
  const targetPlayer = formString(form, "targetPlayer");

  if (!(replay instanceof File))
    return json({ error: "缺少 Replay 文件" }, 400);
  if (replay.size === 0 || replay.size > maximumReplayBytes) {
    return json({ error: "Replay 文件必须在 1B 到 32MB 之间" }, 400);
  }
  if (targetPlayer && targetPlayer !== "loser" && targetPlayer !== "winner") {
    return json({ error: "目标玩家只能选择败者或胜者" }, 400);
  }

  let replayFile: string;
  try {
    replayFile = sanitizeReplayName(replay.name);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      400,
    );
  }

  const selectedTarget = (targetPlayer || "loser") as "loser" | "winner";
  const replaySha256 = await sha256(replay);
  const historicalReplay = await findReplayByHash(
    replay,
    replayFile,
    replaySha256,
  );
  const historicalDocuments = historicalReplay
    ? await findAnalysisDocuments(historicalReplay, selectedTarget)
    : null;
  const id = crypto.randomUUID();
  const jobRoot = join(dataRoot, id);
  await mkdir(jobRoot, { recursive: true });

  if (historicalReplay && historicalDocuments) {
    const metadata: JobMetadata = {
      id,
      replayFile: historicalReplay,
      replaySha256,
      targetPlayer: selectedTarget,
      summary: "该 Replay 已有完整历史复盘，已直接复用，没有再次执行解析或 AI 分析。",
      ...historicalDocuments,
      createdAt: new Date().toISOString(),
      documentRoot: "codex",
      reused: true,
    };
    await Bun.write(join(jobRoot, "job.json"), JSON.stringify(metadata, null, 2));
    const events = [
      {
        type: "progress",
        phase: "complete",
        progress: 100,
        message: "检测到该 Replay 的历史复盘，已停止重复分析",
      },
      jobPayload(metadata),
    ];
    return new Response(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  }

  if (!baseUrl || !apiKey || !model) {
    return json({ error: "URL、Key 和 Model 均为必填项" }, 400);
  }

  replayFile = await chooseReplayFileName(replayFile, replaySha256);
  await mkdir(join(codexRoot, "replay"), { recursive: true });
  await Bun.write(join(codexRoot, "replay", replayFile), replay);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let streamOpen = true;
      const send = (event: Record<string, unknown>): void => {
        if (!streamOpen) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          streamOpen = false;
        }
      };
      const progress = (event: CoachProgressEvent): void =>
        send({ type: "progress", ...event });
      const heartbeat = setInterval(
        () => send({ type: "heartbeat", at: new Date().toISOString() }),
        8_000,
      );

      send({
        type: "progress",
        phase: "preparing",
        progress: 1,
        message: "Replay 已上传，正在创建分析任务",
      });

      void (async () => {
        try {
          const result = await runCoachAgent({
            workspaceRoot: codexRoot,
            replayFile,
            targetPlayer: selectedTarget,
            provider: {
              baseUrl,
              apiKey,
              model,
              timeoutMs: modelRequestTimeoutMs,
            },
            onProgress: progress,
          });

          const metadata: JobMetadata = {
            id,
            replayFile,
            replaySha256,
            targetPlayer: selectedTarget,
            summary: result.summary,
            reviewPath: result.reviewPath,
            optimizationPath: result.optimizationPath,
            createdAt: new Date().toISOString(),
            documentRoot: "codex",
            reused: false,
          };
          await Bun.write(
            join(jobRoot, "job.json"),
            JSON.stringify(metadata, null, 2),
          );

          send(jobPayload(metadata));
        } catch (error) {
          send({
            type: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          clearInterval(heartbeat);
          if (streamOpen) controller.close();
        }
      })();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

async function readJobMetadata(id: string): Promise<JobMetadata | null> {
  if (!safeSegment(id)) return null;
  try {
    return JSON.parse(
      await readFile(join(dataRoot, id, "job.json"), "utf8"),
    ) as JobMetadata;
  } catch {
    return null;
  }
}

async function serveDocument(
  request: Request,
  id: string,
  kind: "review" | "optimization",
): Promise<Response> {
  const metadata = await readJobMetadata(id);
  if (!metadata) return json({ error: "任务不存在" }, 404);

  const relativePath =
    kind === "review" ? metadata.reviewPath : metadata.optimizationPath;
  const documentRoot =
    metadata.documentRoot === "codex" ? codexRoot : join(dataRoot, id);
  const document = Bun.file(join(documentRoot, relativePath));
  if (!(await document.exists())) return json({ error: "文档不存在" }, 404);

  const fileName = basename(relativePath);
  const headers = new Headers({
    "Content-Type": "text/markdown; charset=utf-8",
  });
  if (new URL(request.url).searchParams.get("download") === "1") {
    headers.set(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
  }
  return new Response(document, { headers });
}

const homePage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SC2 AI Coach</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, "Microsoft YaHei", sans-serif; background: #0b1020; color: #e7ebf3; }
    body { margin: 0; }
    main { width: min(1120px, calc(100% - 32px)); margin: 36px auto; }
    .panel { background: #121a2d; border: 1px solid #26334f; border-radius: 14px; padding: 24px; }
    h1 { margin-top: 0; }
    #coach-form, .provider-form { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    label { display: grid; gap: 6px; color: #b9c3d8; }
    label.wide { grid-column: 1 / -1; }
    input, select, button, a.button { box-sizing: border-box; border-radius: 8px; padding: 10px 12px; }
    input, select { width: 100%; border: 1px solid #34425e; background: #0a1120; color: white; }
    button, a.button { border: 0; background: #4f7cff; color: white; cursor: pointer; text-decoration: none; }
    button.secondary { background: #26334f; }
    button.danger { background: #a43d4f; }
    .provider-controls { display: flex; align-items: end; gap: 10px; }
    dialog { width: min(640px, calc(100% - 32px)); border: 1px solid #34425e; border-radius: 14px; padding: 0; background: #121a2d; color: #e7ebf3; }
    dialog::backdrop { background: rgb(2 6 16 / 78%); }
    .dialog-body { padding: 24px; }
    .dialog-title { margin: 0 0 16px; }
    .dialog-actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; gap: 10px; margin-top: 6px; }
    #delete-provider { margin-right: auto; }
    #status { margin: 16px 0; color: #aab6cf; }
    .progress-panel { margin: 18px 0; padding: 16px; border: 1px solid #2d3b5b; border-radius: 10px; background: #0d1527; }
    .progress-heading { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 10px; color: #dce4f5; }
    progress { display: block; width: 100%; height: 12px; accent-color: #4f7cff; }
    #progress-log { min-height: 150px; max-height: 300px; margin: 12px 0 0; color: #bfcbea; font-size: 13px; line-height: 1.55; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
    pre { min-height: 260px; max-height: 62vh; overflow: auto; white-space: pre-wrap; background: #080d18; border-radius: 10px; padding: 18px; }
    @media (max-width: 720px) {
      #coach-form, .provider-form { grid-template-columns: 1fr; }
      label.wide, .dialog-actions { grid-column: auto; }
      .provider-controls { align-items: stretch; }
    }
  </style>
</head>
<body>
  <main>
    <section class="panel">
      <h1>SC2 AI Coach Web</h1>
      <p>Web 只负责交互；Replay Tool、Skill、知识库和分析 Agent 均来自 core。</p>
      <p>URL、Key、Model 使用浏览器 Web Crypto 加密后保存在本机，不写入服务端任务记录。</p>
      <form id="coach-form">
        <label class="wide">Replay<input name="replay" type="file" accept=".SC2Replay" required /></label>
        <label>模型配置<select id="provider-select" required></select></label>
        <div class="provider-controls">
          <button id="add-provider" type="button">新增配置</button>
          <button id="edit-provider" class="secondary" type="button">编辑配置</button>
        </div>
        <label class="wide">目标玩家<select name="targetPlayer"><option value="loser" selected>败者</option><option value="winner">胜者</option></select></label>
        <button id="submit-job" class="wide" type="submit">上传并分析</button>
      </form>
      <div id="status">等待提交</div>
      <section class="progress-panel" id="progress-panel" hidden>
        <div class="progress-heading"><span>AI 分析进度</span><strong id="progress-text">0%</strong></div>
        <progress id="progress-bar" max="100" value="0"></progress>
        <pre id="progress-log" role="log" aria-live="polite"></pre>
      </section>
      <div class="actions" id="actions" hidden>
        <button id="show-review" type="button">查看复盘</button>
        <button id="show-optimization" type="button">查看流程优化</button>
        <a class="button" id="download-review">下载复盘</a>
        <a class="button" id="download-optimization">下载流程优化</a>
      </div>
      <pre id="preview">分析文档将在这里显示。</pre>
    </section>
  </main>
  <dialog id="provider-dialog">
    <div class="dialog-body">
      <h2 class="dialog-title" id="provider-dialog-title">模型配置</h2>
      <form id="provider-form" class="provider-form">
        <input name="id" type="hidden" />
        <label class="wide">配置名称<input name="name" placeholder="例如：OpenAI" required /></label>
        <label class="wide">API URL<input name="baseUrl" type="url" placeholder="https://api.example.com/v1" required /></label>
        <label>Model<input name="model" placeholder="model-name" required /></label>
        <label>API Key<input name="apiKey" type="password" autocomplete="off" required /></label>
        <div class="dialog-actions">
          <button id="delete-provider" class="danger" type="button">删除</button>
          <button id="cancel-provider" class="secondary" type="button">取消</button>
          <button type="submit">保存配置</button>
        </div>
      </form>
    </div>
  </dialog>
  <script>
    const form = document.querySelector('#coach-form');
    const status = document.querySelector('#status');
    const submitJob = document.querySelector('#submit-job');
    const progressPanel = document.querySelector('#progress-panel');
    const progressBar = document.querySelector('#progress-bar');
    const progressText = document.querySelector('#progress-text');
    const progressLog = document.querySelector('#progress-log');
    const preview = document.querySelector('#preview');
    const actions = document.querySelector('#actions');
    const showReview = document.querySelector('#show-review');
    const showOptimization = document.querySelector('#show-optimization');
    const downloadReview = document.querySelector('#download-review');
    const downloadOptimization = document.querySelector('#download-optimization');
    const providerSelect = document.querySelector('#provider-select');
    const providerDialog = document.querySelector('#provider-dialog');
    const providerDialogTitle = document.querySelector('#provider-dialog-title');
    const providerForm = document.querySelector('#provider-form');
    const addProvider = document.querySelector('#add-provider');
    const editProvider = document.querySelector('#edit-provider');
    const cancelProvider = document.querySelector('#cancel-provider');
    const deleteProvider = document.querySelector('#delete-provider');
    const providerStorageKey = 'sc2-ai-coach-provider-v1';
    let current = null;
    let providers = [];
    function openKeyDatabase() {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open('sc2-ai-coach-local-keys', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('keys');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    async function localCryptoKey() {
      const database = await openKeyDatabase();
      const existing = await new Promise((resolve, reject) => {
        const request = database.transaction('keys').objectStore('keys').get('provider');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (existing) return existing;
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('keys', 'readwrite');
        transaction.objectStore('keys').put(key, 'provider');
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      return key;
    }
    function toBase64(bytes) {
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    }
    function fromBase64(value) {
      const binary = atob(value);
      return Uint8Array.from(binary, character => character.charCodeAt(0));
    }
    async function saveProvidersLocally() {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        await localCryptoKey(),
        new TextEncoder().encode(JSON.stringify(providers)),
      );
      localStorage.setItem(providerStorageKey, JSON.stringify({
        iv: toBase64(iv),
        data: toBase64(new Uint8Array(encrypted)),
      }));
    }
    async function loadProvidersLocally() {
      const stored = localStorage.getItem(providerStorageKey);
      if (!stored) return [];
      try {
        const payload = JSON.parse(stored);
        const decrypted = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: fromBase64(payload.iv) },
          await localCryptoKey(),
          fromBase64(payload.data),
        );
        const parsed = JSON.parse(new TextDecoder().decode(decrypted));
        if (Array.isArray(parsed)) return parsed;
        if (parsed && parsed.baseUrl && parsed.apiKey && parsed.model) {
          return [{ id: crypto.randomUUID(), name: '默认配置', baseUrl: parsed.baseUrl, apiKey: parsed.apiKey, model: parsed.model }];
        }
      } catch {
        localStorage.removeItem(providerStorageKey);
      }
      return [];
    }
    function renderProviders(selectedId) {
      providerSelect.replaceChildren();
      for (const provider of providers) {
        const option = document.createElement('option');
        option.value = provider.id;
        option.textContent = provider.name + ' · ' + provider.model;
        providerSelect.append(option);
      }
      if (selectedId && providers.some(provider => provider.id === selectedId)) providerSelect.value = selectedId;
      providerSelect.disabled = providers.length === 0;
      editProvider.disabled = providers.length === 0;
    }
    function selectedProvider() {
      return providers.find(provider => provider.id === providerSelect.value) || null;
    }
    function openProviderDialog(provider, required) {
      providerForm.reset();
      providerForm.elements.namedItem('id').value = provider ? provider.id : '';
      providerForm.elements.namedItem('name').value = provider ? provider.name : '';
      providerForm.elements.namedItem('baseUrl').value = provider ? provider.baseUrl : '';
      providerForm.elements.namedItem('apiKey').value = provider ? provider.apiKey : '';
      providerForm.elements.namedItem('model').value = provider ? provider.model : '';
      providerDialogTitle.textContent = provider ? '编辑模型配置' : '新增模型配置';
      providerDialog.dataset.required = required ? 'true' : 'false';
      cancelProvider.hidden = Boolean(required);
      deleteProvider.hidden = !provider;
      providerDialog.showModal();
    }
    async function initializeProviders() {
      providers = await loadProvidersLocally();
      renderProviders();
      if (providers.length === 0) openProviderDialog(null, true);
      else await saveProvidersLocally();
    }
    async function show(url) { const response = await fetch(url); preview.textContent = await response.text(); }
    providerForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const id = providerForm.elements.namedItem('id').value || crypto.randomUUID();
      const provider = {
        id,
        name: providerForm.elements.namedItem('name').value.trim(),
        baseUrl: providerForm.elements.namedItem('baseUrl').value.trim().replace(/\\\/$/, ''),
        apiKey: providerForm.elements.namedItem('apiKey').value.trim(),
        model: providerForm.elements.namedItem('model').value.trim(),
      };
      const existingIndex = providers.findIndex(item => item.id === id);
      if (existingIndex >= 0) providers[existingIndex] = provider;
      else providers.push(provider);
      await saveProvidersLocally();
      renderProviders(id);
      providerDialog.close();
      status.textContent = '模型配置已保存在本机';
    });
    addProvider.addEventListener('click', () => openProviderDialog(null, false));
    editProvider.addEventListener('click', () => {
      const provider = selectedProvider();
      if (provider) openProviderDialog(provider, false);
    });
    cancelProvider.addEventListener('click', () => providerDialog.close());
    providerDialog.addEventListener('cancel', event => {
      if (providerDialog.dataset.required === 'true') event.preventDefault();
    });
    deleteProvider.addEventListener('click', async () => {
      const id = providerForm.elements.namedItem('id').value;
      const provider = providers.find(item => item.id === id);
      if (!provider || !confirm('确定删除配置“' + provider.name + '”吗？')) return;
      providers = providers.filter(item => item.id !== id);
      await saveProvidersLocally();
      renderProviders();
      providerDialog.close();
      if (providers.length === 0) openProviderDialog(null, true);
    });
    function appendProgress(event) {
      const phaseNames = {
        preparing: '准备',
        model: 'Agent',
        tool: '工具',
        writing: '写文档',
        complete: '完成',
      };
      const percent = Math.max(0, Math.min(100, Number(event.progress) || 0));
      progressBar.value = percent;
      progressText.textContent = Math.round(percent) + '%';
      status.textContent = event.message || '正在分析';
      const heading = '[' + (phaseNames[event.phase] || '进度') + '] ' + event.message;
      const entry = event.detail ? heading + '\\n' + event.detail : heading;
      progressLog.textContent += (progressLog.textContent ? '\\n\\n' : '') + entry;
      progressLog.scrollTop = progressLog.scrollHeight;
    }
    async function readJobStream(response) {
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || '分析失败');
      }
      if (!response.body) throw new Error('浏览器不支持流式进度响应');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let completed = null;

      function processLine(line) {
        if (!line.trim()) return;
        const event = JSON.parse(line);
        if (event.type === 'progress') appendProgress(event);
        else if (event.type === 'complete') completed = event;
        else if (event.type === 'error') throw new Error(event.error || '分析失败');
      }

      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split('\\n');
        buffer = lines.pop() || '';
        for (const line of lines) processLine(line);
      }
      buffer += decoder.decode();
      processLine(buffer);
      if (!completed) throw new Error('分析连接提前结束');
      return completed;
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const provider = selectedProvider();
      if (!provider) {
        status.textContent = '请先填写模型配置';
        openProviderDialog(null, true);
        return;
      }
      actions.hidden = true;
      progressPanel.hidden = false;
      progressBar.value = 0;
      progressText.textContent = '0%';
      progressLog.textContent = '';
      submitJob.disabled = true;
      status.textContent = 'Core Agent 正在解析和分析，可能需要几分钟…';
      preview.textContent = '';
      try {
        const requestData = new FormData(form);
        requestData.append('baseUrl', provider.baseUrl);
        requestData.append('apiKey', provider.apiKey);
        requestData.append('model', provider.model);
        const response = await fetch('/api/jobs', { method: 'POST', body: requestData });
        const result = await readJobStream(response);
        current = result;
        downloadReview.href = result.reviewDownloadUrl;
        downloadOptimization.href = result.optimizationDownloadUrl;
        actions.hidden = false;
        status.textContent = result.summary || '分析完成';
        await show(result.reviewUrl);
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
        progressLog.textContent += (progressLog.textContent ? '\\n\\n' : '') + '[错误] ' + status.textContent;
      } finally {
        submitJob.disabled = false;
      }
    });
    showReview.addEventListener('click', () => current && show(current.reviewUrl));
    showOptimization.addEventListener('click', () => current && show(current.optimizationUrl));
    initializeProviders().catch(error => {
      status.textContent = '无法读取本地模型配置：' + (error instanceof Error ? error.message : String(error));
      renderProviders();
      openProviderDialog(null, true);
    });
  </script>
</body>
</html>`;

const server = Bun.serve({
  port,
  idleTimeout: 255,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return new Response(homePage, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ status: "ok", service: "sc2-ai-coach-web" });
    }
    if (request.method === "POST" && url.pathname === "/api/jobs") {
      try {
        return await createCoachJob(request);
      } catch (error) {
        return json(
          { error: error instanceof Error ? error.message : String(error) },
          500,
        );
      }
    }
    const match = url.pathname.match(
      /^\/api\/jobs\/([^/]+)\/documents\/(review|optimization)$/,
    );
    if (request.method === "GET" && match?.[1] && match?.[2]) {
      return serveDocument(
        request,
        match[1],
        match[2] as "review" | "optimization",
      );
    }
    return json({ error: "Not Found" }, 404);
  },
});

console.log(`SC2 AI Coach Web: ${server.url}`);
