import { create } from "zustand";

import type {
  Concept,
  EngineId,
  EngineInstallEvent,
  EngineState,
  GenerateOptions,
  GenerationEvent,
  GenRun,
  GraphLayout,
  Image,
  ImageListOptions,
  ImageMetaPatch,
  IngestEvent,
  Project,
  Prompt,
  PromptCreateInput,
  PromptPatch,
  SearchHit,
  SessionState,
  ViewName,
} from "@shared/contract";

export type { ViewName } from "@shared/contract";

interface IngestSessionState {
  sessionId: string;
  totalCount: number;
  completedCount: number;
  errorCount: number;
  currentPath: string | null;
  active: boolean;
}

export type GallerySort = NonNullable<ImageListOptions["sort"]>;
export type GallerySource = NonNullable<ImageListOptions["source"]>;
export type GalleryLayout = "grid" | "list";

const GALLERY_LAYOUT_KEY = "atelier.galleryLayout";

function readStoredLayout(): GalleryLayout {
  try {
    const v = localStorage.getItem(GALLERY_LAYOUT_KEY);
    return v === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export type ToastKind = "info" | "success" | "warn" | "error";

export interface Toast {
  id: string;
  kind: ToastKind;
  message: string;
  // 0 = sticky, otherwise auto-dismiss after this many ms.
  ttlMs: number;
  createdAt: number;
}

export interface UndoEntry {
  label: string;
  undo: () => void | Promise<void>;
  redo: () => void | Promise<void>;
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

interface GalleryFilters {
  sort: GallerySort;
  source: GallerySource;
  minRating: number | null;
  tag: string | null;
}

const DEFAULT_FILTERS: GalleryFilters = {
  sort: "newest",
  source: "all",
  minRating: null,
  tag: null,
};

interface AtelierState {
  initialized: boolean;
  initialize: () => Promise<void>;

  view: ViewName;
  setView: (view: ViewName) => void;

  projects: Project[];
  activeProjectId: string;
  refreshProjects: () => Promise<void>;
  switchProject: (id: string) => Promise<void>;
  createProject: (name: string) => Promise<Project>;
  renameProject: (id: string, name: string) => Promise<void>;
  updateProject: (id: string, patch: { name?: string; vision?: string | null }) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;

  imagesById: Record<string, Image>;
  imageOrder: string[];
  filters: GalleryFilters;
  setFilters: (patch: Partial<GalleryFilters>) => Promise<void>;
  refreshImages: () => Promise<void>;

  galleryLayout: GalleryLayout;
  setGalleryLayout: (layout: GalleryLayout) => void;

  selectedImageId: string | null;
  selectImage: (id: string | null) => void;
  updateImageMeta: (id: string, patch: ImageMetaPatch) => Promise<void>;
  deleteImage: (id: string) => Promise<void>;

  ingest: IngestSessionState | null;
  ingestPaths: (paths: string[]) => Promise<void>;
  pickAndIngestFolder: () => Promise<void>;

  applyIngestEvent: (event: IngestEvent) => void;

  // engines
  engines: EngineState[];
  refreshEngines: () => Promise<void>;
  installEngine: (id: EngineId) => Promise<void>;
  uninstallEngine: (id: EngineId) => Promise<void>;
  installingEngine: EngineId | null;
  installProgress: { progress: number; bytesDownloaded: number; bytesTotal: number } | null;
  welcomeDismissed: boolean;
  dismissWelcome: () => void;

  // search
  searchQuery: string;
  searchResults: SearchHit[] | null;
  searchByText: (query: string) => Promise<void>;
  searchByImage: (imageHash: string) => Promise<void>;
  clearSearch: () => void;

  // graph
  graphLayout: GraphLayout | null;
  graphLoading: boolean;
  graphError: string | null;
  graphScope: "project" | "all";
  setGraphScope: (scope: "project" | "all") => Promise<void>;
  selectedClusterId: number | null;
  selectCluster: (id: number | null) => void;
  refreshGraphLayout: () => Promise<void>;

  // prompts
  prompts: Prompt[];
  selectedPromptId: string | null;
  selectPrompt: (id: string | null) => void;
  refreshPrompts: () => Promise<void>;
  createPrompt: (input: PromptCreateInput) => Promise<Prompt>;
  updatePrompt: (id: string, patch: PromptPatch) => Promise<void>;
  deletePrompt: (id: string) => Promise<void>;
  suggestPromptsFromImages: (args: {
    imageHashes: string[];
    concepts?: Concept[];
    count?: number;
  }) => Promise<string[]>;

  // generation
  activeGeneration: ActiveGeneration | null;
  generationError: string | null;
  startGenerate: (promptId: string, options?: GenerateOptions) => Promise<void>;
  cancelGenerate: () => Promise<void>;
  applyGenerationEvent: (event: GenerationEvent) => void;

  // run history
  runsByPromptId: Record<string, GenRun[]>;
  refreshRuns: (promptId: string) => Promise<void>;
  rateRun: (runId: string, rating: number | null) => Promise<void>;
  forkPrompt: (sourceId: string) => Promise<Prompt | null>;

  // toasts
  toasts: Toast[];
  pushToast: (kind: ToastKind, message: string, ttlMs?: number) => string;
  dismissToast: (id: string) => void;

  // undo/redo
  undoStack: UndoEntry[];
  undoCursor: number;
  pushUndo: (entry: UndoEntry) => void;
  undo: () => void;
  redo: () => void;
}

interface ActiveGeneration {
  requestId: string;
  promptId: string;
  currentStep: number;
  totalSteps: number;
  elapsedMs: number;
  active: boolean;
}

export const useAtelier = create<AtelierState>((set, get) => ({
  initialized: false,

  view: "gallery",
  setView: (view) => {
    set({ view });
    void window.atelier.session.set({ view });
  },

  projects: [],
  activeProjectId: "default",
  filters: DEFAULT_FILTERS,

  imagesById: {},
  imageOrder: [],
  selectedImageId: null,
  galleryLayout: readStoredLayout(),
  setGalleryLayout: (layout) => {
    set({ galleryLayout: layout });
    try { localStorage.setItem(GALLERY_LAYOUT_KEY, layout); } catch { /* best effort */ }
  },

  ingest: null,

  engines: [],
  installingEngine: null,
  installProgress: null,
  welcomeDismissed: false,
  searchQuery: "",
  searchResults: null,

  graphLayout: null,
  graphLoading: false,
  graphError: null,
  graphScope: "project",
  selectedClusterId: null,

  prompts: [],
  selectedPromptId: null,
  activeGeneration: null,
  generationError: null,
  runsByPromptId: {},

  undoStack: [],
  undoCursor: 0,
  pushUndo(entry) {
    set((s) => {
      const next = s.undoStack.slice(0, s.undoCursor);
      next.push(entry);
      // Cap at 50 to keep memory bounded.
      const dropped = Math.max(0, next.length - 50);
      const trimmed = dropped > 0 ? next.slice(dropped) : next;
      return { undoStack: trimmed, undoCursor: trimmed.length };
    });
  },
  undo() {
    const { undoStack, undoCursor } = get();
    if (undoCursor === 0) return;
    const entry = undoStack[undoCursor - 1];
    set({ undoCursor: undoCursor - 1 });
    void Promise.resolve(entry.undo()).catch((err) => {
      get().pushToast("error", `Undo failed: ${errMessage(err)}`);
    });
    get().pushToast("info", `Undid: ${entry.label}`, 1800);
  },
  redo() {
    const { undoStack, undoCursor } = get();
    if (undoCursor >= undoStack.length) return;
    const entry = undoStack[undoCursor];
    set({ undoCursor: undoCursor + 1 });
    void Promise.resolve(entry.redo()).catch((err) => {
      get().pushToast("error", `Redo failed: ${errMessage(err)}`);
    });
    get().pushToast("info", `Redid: ${entry.label}`, 1800);
  },

  toasts: [],
  pushToast(kind, message, ttlMs) {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ttl = ttlMs ?? (kind === "error" ? 6000 : 3500);
    const toast: Toast = { id, kind, message, ttlMs: ttl, createdAt: Date.now() };
    set((s) => ({ toasts: [...s.toasts, toast] }));
    if (ttl > 0) {
      setTimeout(() => get().dismissToast(id), ttl);
    }
    return id;
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  async initialize() {
    if (get().initialized) return;
    const [projects, sessionState] = await Promise.all([
      window.atelier.project.list(),
      window.atelier.session.get(),
    ]);
    const activeProjectId =
      projects.find((p) => p.id === sessionState.activeProjectId)?.id ??
      projects[0]?.id ??
      "default";

    set({
      projects,
      activeProjectId,
      view: sessionState.view,
      selectedImageId: sessionState.selectedImageId,
      initialized: true,
    });

    await Promise.all([
      get().refreshImages(),
      get().refreshEngines(),
      get().refreshPrompts(),
    ]);
  },

  async refreshProjects() {
    const projects = await window.atelier.project.list();
    set({ projects });
  },

  async switchProject(id) {
    if (id === get().activeProjectId) return;
    set({
      activeProjectId: id,
      selectedImageId: null,
      imagesById: {},
      imageOrder: [],
      prompts: [],
      selectedPromptId: null,
      graphLayout: null,
      selectedClusterId: null,
    });
    await window.atelier.session.set({ activeProjectId: id, selectedImageId: null });
    await Promise.all([get().refreshImages(), get().refreshPrompts()]);
  },

  async createProject(name) {
    const project = await window.atelier.project.create(name);
    set((s) => ({ projects: [...s.projects, project] }));
    await get().switchProject(project.id);
    return project;
  },

  async renameProject(id, name) {
    await window.atelier.project.rename(id, name);
    await get().refreshProjects();
  },

  async updateProject(id, patch) {
    const updated = await window.atelier.project.update(id, patch);
    if (!updated) return;
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? updated : p)),
    }));
  },

  async deleteProject(id) {
    await window.atelier.project.delete(id);
    const remaining = await window.atelier.project.list();
    const next = remaining[0]?.id ?? "default";
    set({ projects: remaining });
    if (get().activeProjectId === id) {
      await get().switchProject(next);
    }
  },

  async setFilters(patch) {
    set((s) => ({ filters: { ...s.filters, ...patch } }));
    await get().refreshImages();
  },

  async refreshImages() {
    const { activeProjectId, filters } = get();
    const images = await window.atelier.images.list({
      projectId: activeProjectId,
      sort: filters.sort,
      source: filters.source === "all" ? undefined : filters.source,
      minRating: filters.minRating ?? undefined,
      tag: filters.tag ?? undefined,
    });
    set({
      imagesById: indexById(images),
      imageOrder: images.map((i) => i.id),
    });
  },

  selectImage: (id) => {
    set({ selectedImageId: id });
    void window.atelier.session.set({ selectedImageId: id });
  },

  async updateImageMeta(id, patch) {
    const updated = await window.atelier.images.update(id, patch);
    if (!updated) return;
    set((s) => ({ imagesById: { ...s.imagesById, [id]: updated } }));
  },

  async deleteImage(id) {
    await window.atelier.images.delete([id]);
    set((s) => {
      const { [id]: _gone, ...rest } = s.imagesById;
      return {
        imagesById: rest,
        imageOrder: s.imageOrder.filter((x) => x !== id),
        selectedImageId: s.selectedImageId === id ? null : s.selectedImageId,
      };
    });
  },

  async ingestPaths(paths) {
    if (paths.length === 0) return;
    try {
      await window.atelier.images.ingestPaths(paths, get().activeProjectId);
    } catch (err) {
      get().pushToast("error", `Ingest failed: ${errMessage(err)}`);
    }
  },

  async pickAndIngestFolder() {
    const folder = await window.atelier.dialog.selectFolder();
    if (!folder) return;
    await get().ingestPaths([folder]);
  },

  async refreshEngines() {
    // Sidecar can take a couple of seconds to come up on cold start while
    // MLX/transformers/qdrant import. Retry quietly until it's ready.
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const engines = await window.atelier.engines.list();
        set({ engines });
        return;
      } catch (err) {
        if (attempt === 29) {
          get().pushToast("error", `Sidecar didn't come up: ${errMessage(err)}`, 0);
          return;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  },

  async installEngine(id) {
    const engine = get().engines.find((e) => e.id === id);
    set({ installingEngine: id, installProgress: { progress: 0, bytesDownloaded: 0, bytesTotal: 0 } });
    try {
      await window.atelier.engines.install(id, (event: EngineInstallEvent) => {
        if (event.type === "progress" || event.type === "started" || event.type === "complete") {
          set({
            installProgress: {
              progress: event.progress ?? 0,
              bytesDownloaded: event.bytesDownloaded ?? 0,
              bytesTotal: event.bytesTotal ?? 0,
            },
          });
        }
      });
      get().pushToast("success", `${engine?.name ?? id} installed.`);
    } catch (err) {
      get().pushToast("error", `Install failed: ${errMessage(err)}`);
    } finally {
      set({ installingEngine: null, installProgress: null });
      await get().refreshEngines();
    }
  },

  async uninstallEngine(id) {
    try {
      await window.atelier.engines.uninstall(id);
    } catch (err) {
      get().pushToast("error", `Uninstall failed: ${errMessage(err)}`);
    }
    await get().refreshEngines();
  },

  dismissWelcome: () => set({ welcomeDismissed: true }),

  async searchByText(query) {
    const trimmed = query.trim();
    if (!trimmed) {
      get().clearSearch();
      return;
    }
    try {
      const hits = await window.atelier.search.byText(trimmed, 60);
      set({ searchQuery: trimmed, searchResults: hits });
    } catch (err) {
      get().pushToast("error", `Search failed: ${errMessage(err)}`);
    }
  },

  async searchByImage(imageHash) {
    try {
      const hits = await window.atelier.search.byImage(imageHash, 60);
      set({ searchQuery: "", searchResults: hits });
    } catch (err) {
      get().pushToast("error", `Find similar failed: ${errMessage(err)}`);
    }
  },

  clearSearch() {
    set({ searchQuery: "", searchResults: null });
  },

  selectCluster(id) {
    set({ selectedClusterId: id });
  },

  async refreshGraphLayout() {
    set({ graphLoading: true, graphError: null });
    try {
      const layout = await window.atelier.graph.layout({ scope: get().graphScope });
      set({ graphLayout: layout, graphLoading: false });
    } catch (err) {
      const msg = errMessage(err);
      set({ graphError: msg, graphLoading: false });
      get().pushToast("error", `Graph layout failed: ${msg}`);
    }
  },

  async setGraphScope(scope) {
    if (get().graphScope === scope) return;
    set({ graphScope: scope, graphLayout: null, selectedClusterId: null });
    await get().refreshGraphLayout();
  },

  selectPrompt: (id) => set({ selectedPromptId: id }),

  async refreshPrompts() {
    const prompts = await window.atelier.prompts.list();
    set({ prompts });
  },

  async createPrompt(input) {
    const prompt = await window.atelier.prompts.create(input);
    set((s) => ({
      prompts: [prompt, ...s.prompts],
      selectedPromptId: prompt.id,
    }));
    return prompt;
  },

  async updatePrompt(id, patch) {
    const updated = await window.atelier.prompts.update(id, patch);
    if (!updated) return;
    set((s) => ({
      prompts: s.prompts.map((p) => (p.id === id ? updated : p)),
    }));
  },

  async deletePrompt(id) {
    await window.atelier.prompts.delete(id);
    set((s) => ({
      prompts: s.prompts.filter((p) => p.id !== id),
      selectedPromptId: s.selectedPromptId === id ? null : s.selectedPromptId,
    }));
  },

  async suggestPromptsFromImages(args) {
    return window.atelier.prompts.suggestFromImages(args);
  },

  async startGenerate(promptId, options) {
    set({ generationError: null });
    try {
      await window.atelier.prompts.generate(promptId, options ?? {});
    } catch (err) {
      const msg = errMessage(err);
      set({ generationError: msg });
      get().pushToast("error", `Generate failed: ${msg}`);
    }
  },

  async cancelGenerate() {
    const active = get().activeGeneration;
    if (!active) return;
    try {
      await window.atelier.prompts.cancel(active.requestId);
    } catch {
      // best effort
    }
  },

  async refreshRuns(promptId) {
    try {
      const runs = await window.atelier.prompts.listRuns(promptId);
      set((s) => ({ runsByPromptId: { ...s.runsByPromptId, [promptId]: runs } }));
    } catch (err) {
      get().pushToast("error", `Couldn't load runs: ${errMessage(err)}`);
    }
  },

  async rateRun(runId, rating) {
    try {
      await window.atelier.prompts.rateRun(runId, rating);
      // Optimistic local patch — find which prompt's runs include this id.
      set((s) => {
        const next: Record<string, GenRun[]> = { ...s.runsByPromptId };
        for (const pid of Object.keys(next)) {
          const list = next[pid];
          const idx = list.findIndex((r) => r.id === runId);
          if (idx >= 0) {
            const patched = [...list];
            patched[idx] = { ...patched[idx], rating };
            next[pid] = patched;
            break;
          }
        }
        return { runsByPromptId: next };
      });
    } catch (err) {
      get().pushToast("error", `Couldn't rate run: ${errMessage(err)}`);
    }
  },

  async forkPrompt(sourceId) {
    try {
      const fork = await window.atelier.prompts.fork(sourceId);
      set((s) => ({ prompts: [fork, ...s.prompts.filter((p) => p.id !== fork.id)] }));
      return fork;
    } catch (err) {
      get().pushToast("error", `Couldn't fork prompt: ${errMessage(err)}`);
      return null;
    }
  },

  applyGenerationEvent(event) {
    if (event.type === "started") {
      set({
        activeGeneration: {
          requestId: event.requestId,
          promptId: event.promptId,
          currentStep: 0,
          totalSteps: event.totalSteps,
          elapsedMs: 0,
          active: true,
        },
        generationError: null,
      });
    } else if (event.type === "step") {
      set((s) => ({
        activeGeneration:
          s.activeGeneration && s.activeGeneration.requestId === event.requestId
            ? {
                ...s.activeGeneration,
                currentStep: event.currentStep,
                totalSteps: event.totalSteps,
                elapsedMs: event.elapsedMs,
              }
            : s.activeGeneration,
      }));
    } else if (event.type === "image-complete") {
      // Insert the new image into the cache; the Prompt detail derives its
      // generated-images grid directly from imagesById via useMemo.
      set((s) => ({
        imagesById: { ...s.imagesById, [event.image.id]: event.image },
        imageOrder:
          event.image.projectId === s.activeProjectId
            ? [event.image.id, ...s.imageOrder.filter((i) => i !== event.image.id)]
            : s.imageOrder,
      }));
    } else if (event.type === "complete") {
      set((s) => ({
        activeGeneration:
          s.activeGeneration && s.activeGeneration.requestId === event.requestId
            ? { ...s.activeGeneration, active: false }
            : s.activeGeneration,
      }));
      get().pushToast("success", "Image generated.");
      // Refresh the graph layout so the new image appears in clusters.
      void get().refreshGraphLayout();
      // Refresh the runs table so the new row shows up.
      void get().refreshRuns(event.promptId);
    } else if (event.type === "error") {
      set((s) => ({
        activeGeneration:
          s.activeGeneration && s.activeGeneration.requestId === event.requestId
            ? { ...s.activeGeneration, active: false }
            : s.activeGeneration,
        generationError: event.message,
      }));
      get().pushToast("error", `Generation: ${event.message}`);
    }
  },


  applyIngestEvent(event) {
    if (event.type === "started") {
      set({
        ingest: {
          sessionId: event.sessionId,
          totalCount: event.totalCount,
          completedCount: 0,
          errorCount: 0,
          currentPath: null,
          active: true,
        },
      });
    } else if (event.type === "progress") {
      set((s) => ({
        ingest: s.ingest && s.ingest.sessionId === event.sessionId
          ? { ...s.ingest, currentPath: event.path }
          : s.ingest,
      }));
    } else if (event.type === "image-complete") {
      set((s) => {
        // Only show in current view if it belongs to the active project
        if (event.image.projectId !== s.activeProjectId) {
          return {
            ingest: s.ingest && s.ingest.sessionId === event.sessionId
              ? { ...s.ingest, completedCount: s.ingest.completedCount + 1 }
              : s.ingest,
          };
        }
        const known = s.imagesById[event.image.id];
        const order = known ? s.imageOrder : [event.image.id, ...s.imageOrder];
        return {
          imagesById: { ...s.imagesById, [event.image.id]: event.image },
          imageOrder: order,
          ingest: s.ingest && s.ingest.sessionId === event.sessionId
            ? { ...s.ingest, completedCount: s.ingest.completedCount + 1 }
            : s.ingest,
        };
      });
    } else if (event.type === "error") {
      set((s) => ({
        ingest: s.ingest && s.ingest.sessionId === event.sessionId
          ? { ...s.ingest, errorCount: s.ingest.errorCount + 1 }
          : s.ingest,
      }));
    } else if (event.type === "complete") {
      const session = get().ingest;
      const matching = session && session.sessionId === event.sessionId ? session : null;
      set((s) => ({
        ingest: s.ingest && s.ingest.sessionId === event.sessionId
          ? { ...s.ingest, active: false, currentPath: null }
          : s.ingest,
      }));
      if (matching) {
        const ok = matching.completedCount;
        const errs = matching.errorCount;
        if (errs > 0) {
          get().pushToast(
            "warn",
            `Ingest finished: ${ok} added, ${errs} failed.`,
          );
        } else if (ok > 0) {
          get().pushToast("success", `${ok} image${ok === 1 ? "" : "s"} added.`);
        }
      }
    }
  },
}));

function indexById(images: Image[]): Record<string, Image> {
  const out: Record<string, Image> = {};
  for (const img of images) out[img.id] = img;
  return out;
}
