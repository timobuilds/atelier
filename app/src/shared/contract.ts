// Single source of truth for the renderer ↔ main ↔ sidecar IPC contract.
// Pydantic mirror lives at sidecar/atelier_sidecar/schemas.py.
// Any change here must update all three (TS contract, Pydantic schema, sidecar handler) in the same commit.

export type ConceptKind =
  // Legacy noun-phrase extraction (v1, kept for back-compat with old rows).
  | "object" | "adjective" | "phrase"
  // Structured kinds from the cloud VLM (v2) — the levers that move a prompt.
  | "subject" | "style" | "lighting" | "palette"
  | "composition" | "medium" | "mood" | "camera";
export type ImageSource = "ingested" | "generated";
export type EngineId = "moondream2" | "clip-vit-b32" | "flux-schnell";

export interface Concept {
  term: string;
  kind: ConceptKind;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  /** Free-form creative direction the user has set for this project. Threaded
   *  into prompt-synthesis calls so suggestions stay aligned with intent. */
  vision?: string | null;
}

export interface ProjectPatch {
  name?: string;
  vision?: string | null;
}

export interface ProjectSummary extends Project {
  imageCount: number;
  lastImageAt: string | null;
  coverHashes: string[]; // up to 3 most-recent image hashes for cover stack
}

export interface Image {
  id: string;
  projectId: string;
  path: string;
  hash: string;
  width: number;
  height: number;
  bytes: number;
  source: ImageSource;
  description?: string | null;
  /** Short VLM-generated title (3–6 words). Used as the primary label in
   *  list views / sortable name column. Null until analysis runs. */
  displayName?: string | null;
  concepts?: Concept[] | null;
  generatedFromPromptId?: string | null;
  userRating?: number | null;
  userNotes?: string | null;
  userTags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Prompt {
  id: string;
  projectId: string;
  text: string;
  sourceClusterId?: string | null;
  tags: string[];
  userNotes?: string | null;
  createdAt: string;
  lastUsedAt?: string | null;
  forkedFromPromptId?: string | null;
}

export interface GenRun {
  id: string;
  promptId: string;
  model: string;
  seed: number;
  params: { steps?: number; height?: number; width?: number };
  outputImageId: string | null;
  costUsd: number;
  rating: number | null;
  createdAt: string;
}

export interface Cluster {
  id: string;
  projectId: string;
  name: string;
  dominantConcepts: Concept[];
  imageIds: string[];
}

// --- system ---

export interface HealthResponse {
  ok: boolean;
  version: string;
}

export interface ShutdownResponse {
  ok: boolean;
}

/** Cloud providers Atelier holds API keys for. */
export type ApiKeyProvider = "gemini" | "fal" | "openai";

export interface ApiKeyStatus {
  provider: ApiKeyProvider;
  /** Whether a non-empty key is currently stored in the OS keychain. */
  present: boolean;
}

export interface StaleCollection {
  projectId: string;
  existingVectorSize: number;
}

export interface UsageBucket {
  totalUsd: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  imageCount: number;
}

export interface UsageByModel {
  model: string;
  calls: number;
  costUsd: number;
}

export interface UsageRow {
  ts: string;
  provider: string;
  model: string;
  operation: string;
  inputTokens: number;
  outputTokens: number;
  imageCount: number;
  costUsd: number;
}

export interface RateWindow {
  provider: string;
  model: string;
  countRpm: number;
  limitRpm: number | null;
  /** ISO timestamp of the oldest call still inside the rolling minute. */
  oldestInMinute: string | null;
  countRpd: number;
  limitRpd: number | null;
  oldestInDay: string | null;
  tier: string;
}

export interface PricingRow {
  model: string;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  flatPerImageUsd: number | null;
}

export interface UsageNote {
  id: number;
  ts: string;
  kind: "quota_exhausted" | "rate_limited" | "provider_error";
  provider: "gemini" | "fal" | "openai";
  message: string;
}

export interface UsageResponse {
  today: UsageBucket;
  last7d: UsageBucket;
  allTime: UsageBucket;
  byModelToday: UsageByModel[];
  recent: UsageRow[];
  rateWindows: RateWindow[];
  pricing: PricingRow[];
  notes: UsageNote[];
}

export interface SystemInfo {
  sidecarVersion: string;
  pythonVersion: string;
  platform: string;
  mlxAvailable: boolean;
  modelsLoaded: string[];
  memoryUsageMb: number;
  /** Per-provider key presence as the sidecar sees it. Booleans only —
   *  the key text never crosses this boundary. */
  cloudKeys?: Partial<Record<ApiKeyProvider, boolean>>;
  /** Qdrant collections whose vector size doesn't match the current
   *  embedding engine; renderer surfaces a "Reanalyze your library" CTA. */
  staleCollections?: StaleCollection[];
  /** Current embedding engine output dimensionality. */
  embeddingVectorSize?: number;
}

// --- engines ---

export type EngineKind = "vlm" | "embedding" | "generator";

export type EngineStatusName =
  | "not_installed"
  | "downloading"
  | "installed"
  | "loading"
  | "ready"
  | "error";

export interface EngineState {
  id: EngineId;
  name: string;
  kind: EngineKind;
  huggingfaceRepo: string;
  estimatedBytes: number;
  description: string;
  status: EngineStatusName;
  progress: number;
  bytesDownloaded: number;
  bytesTotal: number;
  bytesOnDisk: number;
  error: string | null;
}

export type EngineInstallEvent =
  | { type: "started"; engineId: EngineId; progress: 0; bytesDownloaded: 0; bytesTotal: 0; message: null }
  | { type: "progress"; engineId: EngineId; progress: number; bytesDownloaded: number; bytesTotal: number; message: null }
  | { type: "complete"; engineId: EngineId; progress: number; bytesDownloaded: number; bytesTotal: number; message: string | null }
  | { type: "error"; engineId: EngineId; progress: number; bytesDownloaded: number; bytesTotal: number; message: string };

// --- search ---

export interface SearchHit {
  imageHash: string;
  score: number;
}

export interface SearchByTextRequest {
  query: string;
  limit?: number;
}

export interface SearchByImageRequest {
  imageHash: string;
  limit?: number;
}

export interface SearchByVisionRequest {
  visionText: string;
  limit?: number;
}

export interface GlobalSearchHit {
  projectId: string;
  imageHash: string;
  score: number;
}

// --- graph ---

export interface GraphNode {
  imageHash: string;
  x: number;
  y: number;
  clusterId: number;     // -1 if unclustered
  confidence: number;
  projectId?: string | null;  // present only on global-scope layouts
}

export interface GraphEdge {
  sourceHash: string;
  targetHash: string;
  score: number;
}

export interface GraphCluster {
  clusterId: number;
  name: string;
  imageHashes: string[];
  representativeHashes: string[];
  dominantConcepts: Concept[];
  centroid: [number, number];
}

export type GraphScope = "project" | "all";

export interface GraphLayout {
  projectId: string;        // "all" sentinel when scope === "all"
  scope: GraphScope;
  nodes: GraphNode[];
  edges: GraphEdge[];
  clusters: GraphCluster[];
}

// --- ingest ---

export interface IngestSession {
  sessionId: string;
  totalCount: number;
}

// --- generation (Phase 6) ---

export const GENERATION_MODELS = [
  "fal-flux-schnell",
  "fal-flux-dev",
  "fal-flux-pro",
  "openai-gpt-image-2",
] as const;
export type GenerationModelId = typeof GENERATION_MODELS[number];

export const DEFAULT_GENERATION_MODEL: GenerationModelId = "fal-flux-schnell";

export interface GenerateOptions {
  model?: GenerationModelId;
  seed?: number;
  steps?: number;
  height?: number;
  width?: number;
}

export interface GenerationSession {
  requestId: string;
  promptId: string;
}

export type GenerationEvent =
  | { type: "started"; requestId: string; promptId: string; totalSteps: number }
  | { type: "step"; requestId: string; promptId: string; currentStep: number; totalSteps: number; elapsedMs: number }
  | { type: "image-complete"; requestId: string; promptId: string; image: Image; elapsedMs: number }
  | { type: "complete"; requestId: string; promptId: string; elapsedMs: number }
  | { type: "error"; requestId: string; promptId: string; message: string };

export type IngestEvent =
  | { type: "started"; sessionId: string; totalCount: number }
  | { type: "progress"; sessionId: string; index: number; total: number; path: string }
  | { type: "image-complete"; sessionId: string; image: Image }
  | { type: "error"; sessionId: string; path: string; message: string }
  | { type: "complete"; sessionId: string; completedCount: number; errorCount: number };

// --- preload bridge surface ---

export type Unsubscribe = () => void;

export interface ImageListOptions {
  projectId?: string;
  sort?: "newest" | "oldest" | "rating-desc";
  source?: ImageSource | "all";
  minRating?: number;
  tag?: string;
}

export interface ImageMetaPatch {
  userRating?: number | null;
  userNotes?: string | null;
  userTags?: string[];
}

export type ViewName =
  | "projects"
  | "graph"
  | "gallery"
  | "prompts"
  | "project-settings"
  | "settings";

export interface SessionState {
  activeProjectId: string;
  view: ViewName;
  selectedImageId: string | null;
}

export interface AtelierApi {
  system: {
    info(): Promise<SystemInfo>;
    health(): Promise<HealthResponse>;
    usage(): Promise<UsageResponse>;
    /** Returns the size in bytes of the orphaned v1 models directory, or 0
     *  if it doesn't exist. Used by Settings → Storage to offer cleanup. */
    legacyModelsBytes(): Promise<number>;
    /** Recursively delete the v1 models directory. Idempotent. */
    deleteLegacyModels(): Promise<void>;
  };
  /**
   * API key management. The key text never crosses IPC back to the renderer:
   * we only return presence flags. Setting/clearing a key triggers a sidecar
   * restart so it picks up the new env.
   */
  keys: {
    status(): Promise<ApiKeyStatus[]>;
    set(provider: ApiKeyProvider, value: string): Promise<void>;
    delete(provider: ApiKeyProvider): Promise<void>;
  };
  files: {
    /** Resolve a renderer-side File (from drop or input) to its OS path. */
    getPathForFile(file: File): string;
  };
  dialog: {
    selectFolder(): Promise<string | null>;
  };
  project: {
    list(): Promise<Project[]>;
    listSummaries(): Promise<ProjectSummary[]>;
    create(name: string): Promise<Project>;
    rename(id: string, name: string): Promise<Project | null>;
    update(id: string, patch: ProjectPatch): Promise<Project | null>;
    delete(id: string): Promise<void>;
  };
  session: {
    get(): Promise<SessionState>;
    set(patch: Partial<SessionState>): Promise<SessionState>;
  };
  images: {
    ingestPaths(paths: string[], projectId?: string): Promise<IngestSession>;
    list(options?: ImageListOptions): Promise<Image[]>;
    get(id: string): Promise<Image | null>;
    update(id: string, patch: ImageMetaPatch): Promise<Image | null>;
    delete(ids: string[]): Promise<void>;
    onIngestProgress(cb: (event: IngestEvent) => void): Unsubscribe;
  };
  engines: {
    list(): Promise<EngineState[]>;
    install(id: EngineId, onEvent: (event: EngineInstallEvent) => void): Promise<void>;
    uninstall(id: EngineId): Promise<void>;
  };
  search: {
    byText(query: string, limit?: number): Promise<SearchHit[]>;
    byImage(imageHash: string, limit?: number): Promise<SearchHit[]>;
    byVision(visionText: string, limit?: number): Promise<SearchHit[]>;
    globalByText(query: string, limit?: number): Promise<GlobalSearchHit[]>;
  };
  graph: {
    /** Compute clusters + 2D layout + similarity edges for the active project. */
    layout(options?: {
      scope?: GraphScope;
      edgeNeighbors?: number;
      edgeMinScore?: number;
    }): Promise<GraphLayout>;
  };
  prompts: {
    list(): Promise<Prompt[]>;
    get(id: string): Promise<Prompt | null>;
    create(input: PromptCreateInput): Promise<Prompt>;
    update(id: string, patch: PromptPatch): Promise<Prompt | null>;
    delete(id: string): Promise<void>;
    /**
     * Synthesize image-generation prompts from a set of representative images.
     *
     * The sidecar pulls each image's VLM description from SQLite and asks
     * Qwen2-VL to compose `count` prompts that capture their shared visual
     * qualities. `concepts` is an optional fallback used only when the VLM is
     * unavailable. The active project's vision (set in the Projects view) is
     * threaded through automatically.
     */
    suggestFromImages(args: {
      imageHashes: string[];
      concepts?: Concept[];
      count?: number;
    }): Promise<string[]>;
    generate(promptId: string, options?: GenerateOptions): Promise<GenerationSession>;
    cancel(requestId: string): Promise<void>;
    onGenerationProgress(cb: (event: GenerationEvent) => void): Unsubscribe;
    listRuns(promptId: string): Promise<GenRun[]>;
    rateRun(runId: string, rating: number | null): Promise<void>;
    fork(sourceId: string): Promise<Prompt>;
  };
}

export interface PromptCreateInput {
  text: string;
  sourceClusterId?: string | null;
  tags?: string[];
  userNotes?: string | null;
}

export interface PromptPatch {
  text?: string;
  tags?: string[];
  userNotes?: string | null;
  sourceClusterId?: string | null;
}

declare global {
  interface Window {
    atelier: AtelierApi;
  }
}
