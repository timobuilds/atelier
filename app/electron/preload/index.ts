import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  AtelierApi,
  EngineInstallEvent,
  GenerationEvent,
  IngestEvent,
} from "@shared/contract";

const api: AtelierApi = {
  system: {
    info: () => ipcRenderer.invoke("system.info"),
    health: () => ipcRenderer.invoke("system.health"),
    usage: () => ipcRenderer.invoke("system.usage"),
    legacyModelsBytes: () => ipcRenderer.invoke("system.legacyModelsBytes"),
    deleteLegacyModels: () => ipcRenderer.invoke("system.deleteLegacyModels"),
  },
  keys: {
    status: () => ipcRenderer.invoke("keys.status"),
    set: (provider, value) => ipcRenderer.invoke("keys.set", provider, value),
    delete: (provider) => ipcRenderer.invoke("keys.delete", provider),
  },
  files: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  dialog: {
    selectFolder: () => ipcRenderer.invoke("dialog.selectFolder"),
  },
  project: {
    list: () => ipcRenderer.invoke("project.list"),
    listSummaries: () => ipcRenderer.invoke("project.listSummaries"),
    create: (name) => ipcRenderer.invoke("project.create", name),
    rename: (id, name) => ipcRenderer.invoke("project.rename", id, name),
    update: (id, patch) => ipcRenderer.invoke("project.update", id, patch),
    delete: (id) => ipcRenderer.invoke("project.delete", id),
  },
  session: {
    get: () => ipcRenderer.invoke("session.get"),
    set: (patch) => ipcRenderer.invoke("session.set", patch),
  },
  images: {
    ingestPaths: (paths, projectId) =>
      ipcRenderer.invoke("images.ingestPaths", paths, projectId),
    list: (options) => ipcRenderer.invoke("images.list", options),
    get: (id) => ipcRenderer.invoke("images.get", id),
    update: (id, patch) => ipcRenderer.invoke("images.update", id, patch),
    delete: (ids) => ipcRenderer.invoke("images.delete", ids),
    onIngestProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, event: IngestEvent) => cb(event);
      ipcRenderer.on("images.ingestProgress", listener);
      return () => ipcRenderer.removeListener("images.ingestProgress", listener);
    },
  },
  engines: {
    list: () => ipcRenderer.invoke("engines.list"),
    install: async (id, onEvent) => {
      // Main streams events on a per-call channel; tear down on completion.
      const channel = `engines.install.events.${id}.${Math.random().toString(36).slice(2)}`;
      const listener = (_e: Electron.IpcRendererEvent, event: EngineInstallEvent) => {
        onEvent(event);
      };
      ipcRenderer.on(channel, listener);
      try {
        await ipcRenderer.invoke("engines.install", id, channel);
      } finally {
        ipcRenderer.removeListener(channel, listener);
      }
    },
    uninstall: (id) => ipcRenderer.invoke("engines.uninstall", id),
  },
  search: {
    byText: (query, limit) => ipcRenderer.invoke("search.byText", query, limit),
    byImage: (imageHash, limit) => ipcRenderer.invoke("search.byImage", imageHash, limit),
    byVision: (visionText, limit) => ipcRenderer.invoke("search.byVision", visionText, limit),
    globalByText: (query, limit) => ipcRenderer.invoke("search.globalByText", query, limit),
  },
  graph: {
    layout: (options) => ipcRenderer.invoke("graph.layout", options),
  },
  prompts: {
    list: () => ipcRenderer.invoke("prompts.list"),
    get: (id) => ipcRenderer.invoke("prompts.get", id),
    create: (input) => ipcRenderer.invoke("prompts.create", input),
    update: (id, patch) => ipcRenderer.invoke("prompts.update", id, patch),
    delete: (id) => ipcRenderer.invoke("prompts.delete", id),
    suggestFromImages: (args) =>
      ipcRenderer.invoke("prompts.suggestFromImages", args),
    generate: (promptId, options) =>
      ipcRenderer.invoke("prompts.generate", promptId, options),
    cancel: (requestId) => ipcRenderer.invoke("prompts.cancel", requestId),
    onGenerationProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, event: GenerationEvent) => cb(event);
      ipcRenderer.on("prompts.generationProgress", listener);
      return () => ipcRenderer.removeListener("prompts.generationProgress", listener);
    },
    listRuns: (promptId) => ipcRenderer.invoke("prompts.listRuns", promptId),
    rateRun: (runId, rating) => ipcRenderer.invoke("prompts.rateRun", runId, rating),
    fork: (sourceId) => ipcRenderer.invoke("prompts.fork", sourceId),
  },
};

contextBridge.exposeInMainWorld("atelier", api);
