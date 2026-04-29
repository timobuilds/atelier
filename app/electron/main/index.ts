import { app, BrowserWindow, dialog, ipcMain, net, protocol } from "electron";
import { existsSync, mkdirSync, promises as fsp } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type {
  Concept,
  EngineId,
  EngineInstallEvent,
  EngineState,
  GenerateOptions,
  GenerationEvent,
  GenerationSession,
  GraphLayout,
  HealthResponse,
  Image,
  ImageListOptions,
  ImageMetaPatch,
  IngestEvent,
  IngestSession,
  Project,
  Prompt,
  PromptCreateInput,
  PromptPatch,
  GenRun,
  GlobalSearchHit,
  SearchHit,
  SessionState,
  SystemInfo,
} from "@shared/contract";

import { DB } from "./db";
import { importLegacyManifest } from "./db/legacyImport";
import { GenerationController } from "./generate";
import { IngestController } from "./ingest";
import * as keys from "./keys";
import { Library } from "./library";
import { Session } from "./session";
import { Sidecar } from "./sidecar";

let mainWindow: BrowserWindow | null = null;
let sidecar: Sidecar | null = null;
let sidecarStartError: string | null = null;
let library: Library | null = null;
let db: DB | null = null;
let session: Session | null = null;
let ingest: IngestController | null = null;
let generation: GenerationController | null = null;

function libraryRoot(): string {
  return join(app.getPath("userData"), "library");
}

function modelsRoot(): string {
  return join(app.getPath("userData"), "models");
}

function qdrantRoot(): string {
  return join(app.getPath("userData"), "qdrant");
}

function dbPath(): string {
  return join(app.getPath("userData"), "atelier.db");
}

function resolveSidecarCwd(): string {
  return join(__dirname, "../../../sidecar");
}

/** Recursively sum file sizes under `dir`. Used for the legacy-models size
 *  surfaced in Settings → Storage. Returns 0 if the dir doesn't exist. */
async function computeDirectoryBytes(dir: string): Promise<number> {
  if (!existsSync(dir)) return 0;
  let total = 0;
  async function walk(p: string): Promise<void> {
    const entries = await fsp.readdir(p, { withFileTypes: true });
    for (const e of entries) {
      const child = join(p, e.name);
      if (e.isDirectory()) await walk(child);
      else if (e.isFile()) {
        try {
          const s = await fsp.stat(child);
          total += s.size;
        } catch {
          // skip unreadable files
        }
      }
    }
  }
  await walk(dir);
  return total;
}

function resolveBundledSidecar(): { cwd: string; pythonPath: string } {
  // electron-builder copies sidecar/dist into Resources/sidecar/ via extraResources.
  const root = join(process.resourcesPath, "sidecar");
  return {
    cwd: root,
    pythonPath: join(root, "venv", "bin", "python"),
  };
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "atelier",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

function broadcastIngestEvent(event: IngestEvent) {
  mainWindow?.webContents.send("images.ingestProgress", event);
}

function broadcastGenerationEvent(event: GenerationEvent) {
  mainWindow?.webContents.send("prompts.generationProgress", event);
}

async function ensureStores() {
  const root = libraryRoot();
  if (!existsSync(root)) mkdirSync(root, { recursive: true });

  library = new Library(root);
  db = DB.open(dbPath());

  importLegacyManifest(db, root);

  session = await Session.open(app.getPath("userData"));

  // Self-heal: if the active project no longer exists, fall back to default.
  const projects = db.listProjects();
  const activeId = session.get().activeProjectId;
  if (!projects.find((p) => p.id === activeId)) {
    session.set({ activeProjectId: projects[0]?.id ?? "default" });
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    titleBarStyle: "hiddenInset",
    backgroundColor: "#1a1a1a",
    vibrancy: "sidebar",
    visualEffectState: "active",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    show: false,
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => { mainWindow = null; });

  if (process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

function registerIpcHandlers() {
  // ----- system -----
  ipcMain.handle("system.health", async (): Promise<HealthResponse> => {
    if (sidecarStartError) throw new Error(`sidecar failed to start: ${sidecarStartError}`);
    if (!sidecar?.isRunning()) throw new Error("sidecar not running");
    return sidecar.fetchJson<HealthResponse>("/health");
  });
  ipcMain.handle("system.info", async (): Promise<SystemInfo> => {
    if (sidecarStartError) throw new Error(`sidecar failed to start: ${sidecarStartError}`);
    if (!sidecar?.isRunning()) throw new Error("sidecar not running");
    return sidecar.fetchJson<SystemInfo>("/system/info");
  });
  ipcMain.handle("system.usage", async () => {
    if (!sidecar?.isRunning()) throw new Error("sidecar not running");
    return sidecar.fetchJson("/system/usage");
  });
  ipcMain.handle("system.legacyModelsBytes", async (): Promise<number> => {
    return computeDirectoryBytes(modelsRoot());
  });
  ipcMain.handle("system.deleteLegacyModels", async (): Promise<void> => {
    const root = modelsRoot();
    if (!existsSync(root)) return;
    await fsp.rm(root, { recursive: true, force: true });
    // Recreate the empty directory so anything still expecting the path
    // (e.g. legacy registry constructors) doesn't trip.
    mkdirSync(root, { recursive: true });
  });

  // ----- keys -----
  // Renderer can ask whether a key is set, set/clear keys, but never read
  // the key text back. Mutations restart the sidecar so it picks up the new
  // env on its next spawn.
  ipcMain.handle("keys.status", async () => {
    const status = await keys.statusAll();
    return keys.ALL_PROVIDERS.map((p) => ({ provider: p, present: status[p] }));
  });
  ipcMain.handle(
    "keys.set",
    async (_e, provider: keys.Provider, value: string): Promise<void> => {
      await keys.setKey(provider, value);
      await restartSidecar();
    },
  );
  ipcMain.handle("keys.delete", async (_e, provider: keys.Provider): Promise<void> => {
    await keys.deleteKey(provider);
    await restartSidecar();
  });

  // ----- dialog -----
  ipcMain.handle("dialog.selectFolder", async (): Promise<string | null> => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // ----- session -----
  ipcMain.handle("session.get", async (): Promise<SessionState> => {
    if (!session) throw new Error("session not initialized");
    return session.get();
  });
  ipcMain.handle(
    "session.set",
    async (_e, patch: Partial<SessionState>): Promise<SessionState> => {
      if (!session) throw new Error("session not initialized");
      return session.set(patch);
    },
  );

  // ----- projects -----
  ipcMain.handle("project.list", async (): Promise<Project[]> => requireDb().listProjects());
  ipcMain.handle("project.listSummaries", async () => requireDb().listProjectSummaries());
  ipcMain.handle("project.create", async (_e, name: string): Promise<Project> => {
    return requireDb().createProject(name);
  });
  ipcMain.handle(
    "project.rename",
    async (_e, id: string, name: string): Promise<Project | null> =>
      requireDb().renameProject(id, name),
  );
  ipcMain.handle(
    "project.update",
    async (
      _e,
      id: string,
      patch: { name?: string; vision?: string | null },
    ): Promise<Project | null> => requireDb().updateProject(id, patch),
  );
  ipcMain.handle("project.delete", async (_e, id: string): Promise<void> => {
    requireDb().deleteProject(id);
    // If the deleted project was active, fall back to the first remaining one.
    if (session && session.get().activeProjectId === id) {
      const remaining = requireDb().listProjects();
      session.set({
        activeProjectId: remaining[0]?.id ?? "default",
        selectedImageId: null,
      });
    }
  });

  // ----- images -----
  ipcMain.handle(
    "images.list",
    async (_e, options?: ImageListOptions): Promise<Image[]> => {
      const projectId = options?.projectId ?? requireSession().get().activeProjectId;
      return requireDb().listImages(projectId, options ?? {});
    },
  );
  ipcMain.handle("images.get", async (_e, id: string): Promise<Image | null> => {
    return requireDb().getImage(id);
  });
  ipcMain.handle(
    "images.update",
    async (_e, id: string, patch: ImageMetaPatch): Promise<Image | null> => {
      return requireDb().updateImageMeta(id, patch);
    },
  );
  ipcMain.handle("images.delete", async (_e, ids: string[]): Promise<void> => {
    requireDb().deleteImages(ids);
  });
  ipcMain.handle(
    "images.ingestPaths",
    async (_e, paths: string[], projectId?: string): Promise<IngestSession> => {
      if (!ingest) throw new Error("ingest not ready");
      const target = projectId ?? requireSession().get().activeProjectId;
      return ingest.start(paths, target);
    },
  );

  // ----- engines -----
  ipcMain.handle("engines.list", async (): Promise<EngineState[]> => {
    if (!sidecar?.isRunning()) throw new Error("sidecar not running");
    return sidecar.fetchJson<EngineState[]>("/system/engines");
  });

  ipcMain.handle(
    "engines.install",
    async (event, id: EngineId, channel: string): Promise<void> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const sender = event.sender;
      try {
        for await (const ev of sidecar.fetchSse<EngineInstallEvent>(
          `/system/engines/${id}/install`,
          { method: "POST" },
        )) {
          if (sender.isDestroyed()) break;
          sender.send(channel, ev);
          if (ev.type === "complete" || ev.type === "error") break;
        }
      } catch (err) {
        if (!sender.isDestroyed()) {
          sender.send(channel, {
            type: "error",
            engineId: id,
            progress: 0,
            bytesDownloaded: 0,
            bytesTotal: 0,
            message: err instanceof Error ? err.message : String(err),
          } satisfies EngineInstallEvent);
        }
      }
    },
  );

  ipcMain.handle("engines.uninstall", async (_e, id: EngineId): Promise<void> => {
    if (!sidecar?.isRunning()) throw new Error("sidecar not running");
    await sidecar.fetchJson(`/system/engines/${id}/uninstall`, { method: "POST" });
  });

  // ----- search -----
  ipcMain.handle(
    "search.byText",
    async (_e, query: string, limit?: number): Promise<SearchHit[]> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const projectId = requireSession().get().activeProjectId;
      const res = await sidecar.fetchJson<{ hits: SearchHit[] }>("/search/by-text", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, projectId, limit: limit ?? 24 }),
      });
      return res.hits;
    },
  );

  ipcMain.handle(
    "search.byImage",
    async (_e, imageHash: string, limit?: number): Promise<SearchHit[]> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const projectId = requireSession().get().activeProjectId;
      const res = await sidecar.fetchJson<{ hits: SearchHit[] }>("/search/by-image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageHash, projectId, limit: limit ?? 24 }),
      });
      return res.hits;
    },
  );

  ipcMain.handle(
    "search.byVision",
    async (_e, visionText: string, limit?: number): Promise<SearchHit[]> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const projectId = requireSession().get().activeProjectId;
      const res = await sidecar.fetchJson<{ hits: SearchHit[] }>("/search/by-vision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId, visionText, limit: limit ?? 12 }),
      });
      return res.hits;
    },
  );

  ipcMain.handle(
    "search.globalByText",
    async (_e, query: string, limit?: number): Promise<GlobalSearchHit[]> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const res = await sidecar.fetchJson<{ hits: GlobalSearchHit[] }>(
        "/search/global-by-text",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, limit: limit ?? 24 }),
        },
      );
      return res.hits;
    },
  );

  // ----- prompts -----
  ipcMain.handle("prompts.list", async (): Promise<Prompt[]> => {
    const projectId = requireSession().get().activeProjectId;
    return requireDb().listPrompts(projectId);
  });
  ipcMain.handle("prompts.get", async (_e, id: string): Promise<Prompt | null> => {
    return requireDb().getPrompt(id);
  });
  ipcMain.handle(
    "prompts.create",
    async (_e, input: PromptCreateInput): Promise<Prompt> => {
      const projectId = requireSession().get().activeProjectId;
      return requireDb().createPrompt({ ...input, projectId });
    },
  );
  ipcMain.handle(
    "prompts.update",
    async (_e, id: string, patch: PromptPatch): Promise<Prompt | null> => {
      return requireDb().updatePrompt(id, patch);
    },
  );
  ipcMain.handle("prompts.delete", async (_e, id: string): Promise<void> => {
    requireDb().deletePrompt(id);
  });
  ipcMain.handle(
    "prompts.suggestFromImages",
    async (
      _e,
      args: {
        imageHashes: string[];
        concepts?: Concept[];
        count?: number;
      },
    ): Promise<string[]> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const projectId = requireSession().get().activeProjectId;
      const project = requireDb().getProject(projectId);
      const res = await sidecar.fetchJson<{ drafts: string[] }>(
        "/clusters/suggest-prompts",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            imageHashes: args.imageHashes ?? [],
            projectId,
            projectVision: project?.vision ?? null,
            concepts: args.concepts ?? [],
            count: args.count ?? 3,
          }),
        },
      );
      return res.drafts;
    },
  );

  ipcMain.handle(
    "prompts.generate",
    async (
      _e,
      promptId: string,
      options: GenerateOptions = {},
    ): Promise<GenerationSession> => {
      if (!generation) throw new Error("generation not ready");
      const projectId = requireSession().get().activeProjectId;
      return generation.start(promptId, projectId, options);
    },
  );

  ipcMain.handle("prompts.cancel", async (_e, requestId: string): Promise<void> => {
    if (!generation) throw new Error("generation not ready");
    await generation.cancel(requestId);
  });

  ipcMain.handle("prompts.listRuns", async (_e, promptId: string): Promise<GenRun[]> => {
    return requireDb().listRuns(promptId);
  });

  ipcMain.handle(
    "prompts.rateRun",
    async (_e, runId: string, rating: number | null): Promise<void> => {
      requireDb().rateRun(runId, rating);
    },
  );

  ipcMain.handle("prompts.fork", async (_e, sourceId: string): Promise<Prompt> => {
    return requireDb().forkPrompt(sourceId);
  });

  // ----- graph -----
  ipcMain.handle(
    "graph.layout",
    async (
      _e,
      options?: { scope?: "project" | "all"; edgeNeighbors?: number; edgeMinScore?: number },
    ): Promise<GraphLayout> => {
      if (!sidecar?.isRunning()) throw new Error("sidecar not running");
      const scope = options?.scope ?? "project";
      const projectId = requireSession().get().activeProjectId;
      return sidecar.fetchJson<GraphLayout>("/graph/layout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          scope,
          edgeNeighbors: options?.edgeNeighbors ?? 6,
          edgeMinScore: options?.edgeMinScore ?? 0.55,
        }),
      });
    },
  );
}

function registerProtocol() {
  if (!library) return;
  const root = library.root;

  protocol.handle("atelier", async (request) => {
    // URL shape: atelier://<kind>/<hash>[/<ext>]
    const url = new URL(request.url);
    const kind = url.host;
    const segments = url.pathname.split("/").filter(Boolean);
    const hash = segments[0];
    if (!hash) return new Response("not found", { status: 404 });

    let filePath: string | null = null;
    if (kind === "thumbnail") {
      filePath = library!.thumbnailPath(hash);
    } else if (kind === "image") {
      const ext = segments[1] ? `.${segments[1]}` : ".jpg";
      filePath = library!.imagePath(hash, ext);
    }

    if (!filePath || !filePath.startsWith(root)) {
      return new Response("not found", { status: 404 });
    }
    if (!existsSync(filePath)) {
      return new Response("not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(filePath).href);
  });
}

async function startSidecar() {
  mkdirSync(modelsRoot(), { recursive: true });
  mkdirSync(qdrantRoot(), { recursive: true });

  const opts = app.isPackaged
    ? { mode: "bundled" as const, ...resolveBundledSidecar() }
    : { mode: "dev" as const, cwd: resolveSidecarCwd() };

  // Pull current API keys out of the keychain and inject as env on spawn.
  // The sidecar reads them at construction time; if the user changes a key
  // we restart the sidecar to refresh.
  const apiKeyEnv = await keys.envForSidecar();

  sidecar = new Sidecar({
    ...opts,
    modelsDir: modelsRoot(),
    qdrantDir: qdrantRoot(),
    dbPath: dbPath(),
    extraEnv: apiKeyEnv,
  });
  sidecarStartError = null;
  try {
    await sidecar.start();
  } catch (err) {
    sidecarStartError = err instanceof Error ? err.message : String(err);
    console.error("[atelier] sidecar failed to start:", err);
  }
}

async function stopSidecar() {
  if (sidecar) {
    try { await sidecar.stop(); }
    catch (err) { console.error("[atelier] sidecar shutdown error:", err); }
    sidecar = null;
  }
}

/** Stop and restart the sidecar so it picks up updated API keys from the
 *  keychain. Used after `keys.set` / `keys.delete`. */
async function restartSidecar() {
  await stopSidecar();
  await startSidecar();
}

function requireDb(): DB {
  if (!db) throw new Error("db not initialized");
  return db;
}

function requireSession(): Session {
  if (!session) throw new Error("session not initialized");
  return session;
}

app.whenReady().then(async () => {
  await ensureStores();
  registerProtocol();
  registerIpcHandlers();

  void startSidecar().then(() => {
    if (sidecar && library && db) {
      ingest = new IngestController(library, db, sidecar, broadcastIngestEvent);
      generation = new GenerationController(library, db, sidecar, broadcastGenerationEvent);
    }
  });

  await createWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on("window-all-closed", () => app.quit());

let quitting = false;
app.on("before-quit", (event) => {
  if (quitting) return;
  if (!sidecar && !db) return;
  event.preventDefault();
  quitting = true;
  void (async () => {
    await stopSidecar();
    try { db?.close(); } catch {}
  })().finally(() => app.quit());
});
