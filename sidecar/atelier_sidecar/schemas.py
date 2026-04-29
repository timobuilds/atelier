"""Pydantic schemas — mirror of app/src/shared/contract.ts.

Any change here must update the TypeScript contract and the relevant sidecar
handler in the same commit. No drift.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class _CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
    )


# --- system ---

class HealthResponse(_CamelModel):
    ok: bool
    version: str


class ShutdownResponse(_CamelModel):
    ok: bool


class StaleCollection(_CamelModel):
    project_id: str
    existing_vector_size: int


class UsageBucket(_CamelModel):
    """One window of API spend (e.g. last 24h)."""
    total_usd: float
    calls: int
    input_tokens: int
    output_tokens: int
    image_count: int


class UsageByModel(_CamelModel):
    model: str
    calls: int
    cost_usd: float


class UsageRow(_CamelModel):
    ts: str
    provider: str
    model: str
    operation: str
    input_tokens: int
    output_tokens: int
    image_count: int
    cost_usd: float


class RateWindow(_CamelModel):
    provider: str
    model: str
    count_rpm: int
    limit_rpm: int | None = None
    oldest_in_minute: str | None = None
    count_rpd: int
    limit_rpd: int | None = None
    oldest_in_day: str | None = None
    tier: str = "free"


class PricingRow(_CamelModel):
    model: str
    input_per_million_usd: float
    output_per_million_usd: float
    flat_per_image_usd: float | None = None


class UsageNote(_CamelModel):
    """Transient operator-facing signal (rate-limit hit, quota exhausted, etc).

    Surfaced via /system/usage so the renderer can show a toast without a
    second polling channel. Renderer dedupes by `id` — notes are append-only
    in a small ring buffer.
    """
    id: int
    ts: str
    kind: str       # "quota_exhausted" | "rate_limited" | "provider_error"
    provider: str   # "gemini" | "fal" | "openai"
    message: str


class UsageResponse(_CamelModel):
    today: UsageBucket
    # Pydantic's to_camel turns `last7d` into `last7D` (digit acts as word
    # boundary), which doesn't match the renderer's contract. Pin the alias.
    last7d: UsageBucket = Field(alias="last7d")
    all_time: UsageBucket
    by_model_today: list[UsageByModel]
    recent: list[UsageRow]
    rate_windows: list[RateWindow] = []
    pricing: list[PricingRow] = []
    notes: list[UsageNote] = []


class SystemInfo(_CamelModel):
    sidecar_version: str
    python_version: str
    platform: str
    mlx_available: bool
    models_loaded: list[str]
    memory_usage_mb: float
    # Cloud-provider key presence — booleans only, never the key text.
    cloud_keys: dict[str, bool] = {}
    # Per-project Qdrant collections whose vector size doesn't match the
    # current embedding engine. Renderer surfaces a "Reanalyze your library"
    # CTA when this is non-empty.
    stale_collections: list[StaleCollection] = []
    # The engine's current output dimensionality, so the renderer can label
    # "{N} → {M}" when prompting for reanalysis.
    embedding_vector_size: int = 0


# --- core domain (Phase 0: type definitions only, not yet wired to handlers) ---

ConceptKind = Literal[
    # Legacy noun-phrase extraction (v1, retained for back-compat in DB).
    "object", "adjective", "phrase",
    # Structured kinds returned by the cloud VLM (v2). These are the levers
    # that actually move a prompt — keep them typed so cluster naming and
    # prompt synthesis can read them by role.
    "subject", "style", "lighting", "palette",
    "composition", "medium", "mood", "camera",
]
ImageSource = Literal["ingested", "generated"]


class Concept(_CamelModel):
    term: str
    kind: ConceptKind


class Project(_CamelModel):
    id: str
    name: str
    created_at: str


class Image(_CamelModel):
    id: str
    project_id: str
    path: str
    hash: str
    width: int
    height: int
    source: ImageSource
    description: str | None = None
    concepts: list[Concept] | None = None
    generated_from_prompt_id: str | None = None
    user_rating: int | None = None
    user_notes: str | None = None
    user_tags: list[str] = []
    created_at: str
    updated_at: str


class Prompt(_CamelModel):
    id: str
    project_id: str
    text: str
    source_cluster_id: str | None = None
    tags: list[str] = []
    user_notes: str | None = None
    created_at: str
    last_used_at: str | None = None


class Cluster(_CamelModel):
    id: str
    project_id: str
    name: str
    dominant_concepts: list[Concept]
    image_ids: list[str]


# --- graph layout (Phase 4) ---

class GraphNode(_CamelModel):
    image_hash: str
    x: float
    y: float
    cluster_id: int                # -1 if unclustered
    confidence: float
    project_id: str | None = None  # set on global-mode layouts; null in single-project mode


class GraphEdge(_CamelModel):
    source_hash: str
    target_hash: str
    score: float                   # cosine similarity, 0..1


class GraphCluster(_CamelModel):
    cluster_id: int
    name: str                      # auto-generated; user-editable later
    image_hashes: list[str]
    representative_hashes: list[str]
    dominant_concepts: list[Concept]
    centroid: tuple[float, float]


class GraphLayoutResponse(_CamelModel):
    project_id: str  # "all" sentinel for global mode
    scope: str = "project"  # "project" | "all"
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    clusters: list[GraphCluster]


class RecomputeRequest(_CamelModel):
    project_id: str = "default"
    scope: str = "project"  # "project" | "all"
    edge_neighbors: int = 6
    edge_min_score: float = 0.55


# --- generation (Phase 6) ---

class GenerateRequest(_CamelModel):
    request_id: str
    prompt: str
    model: str = "fal-flux-schnell"
    seed: int = 0
    # steps None = use the engine's per-model default (Schnell 4, Dev 28, Pro 28)
    steps: int | None = None
    height: int = 1024
    width: int = 1024


class GenerateStepEvent(_CamelModel):
    type: Literal["started", "step", "image-complete", "complete", "error"]
    request_id: str
    current_step: int = 0
    total_steps: int = 4
    image_base64: str | None = None
    message: str | None = None
    elapsed_ms: int = 0


# --- ingest ---

class AnalyzeRequest(_CamelModel):
    image_hash: str
    image_path: str
    project_id: str = "default"


class AnalyzeResponse(_CamelModel):
    image_hash: str
    description: str
    display_name: str | None = None
    concepts: list[Concept]
    embedding_id: str | None = None
    used_real_models: bool = False


# --- engines ---
#
# v0.2 ships cloud-only — no install lifecycle. The schemas are kept thin so
# the renderer's `engines.list` IPC stays stable (returns []), and so a
# future v0.3 local-mode can re-light the install/uninstall path without
# rewriting the contract.

EngineKind = Literal["vlm", "embedding", "generator"]
EngineStatusName = Literal[
    "not_installed", "downloading", "installed", "loading", "ready", "error",
]


class EngineState(_CamelModel):
    id: str
    name: str
    kind: EngineKind
    huggingface_repo: str
    estimated_bytes: int
    description: str
    status: EngineStatusName
    progress: float = 0.0
    bytes_downloaded: int = 0
    bytes_total: int = 0
    bytes_on_disk: int = 0
    error: str | None = None


class EngineInstallEvent(_CamelModel):
    type: Literal["started", "progress", "complete", "error"]
    engine_id: str
    progress: float = 0.0
    bytes_downloaded: int = 0
    bytes_total: int = 0
    message: str | None = None


# --- search ---

class SearchByTextRequest(_CamelModel):
    query: str
    project_id: str = "default"
    limit: int = 24


class SearchByImageRequest(_CamelModel):
    image_hash: str
    project_id: str = "default"
    limit: int = 24


class SearchHit(_CamelModel):
    image_hash: str
    score: float


class SearchResponse(_CamelModel):
    hits: list[SearchHit]


class SearchByVisionRequest(_CamelModel):
    project_id: str
    vision_text: str
    limit: int = 12


class SearchGlobalByTextRequest(_CamelModel):
    query: str
    limit: int = 24


class GlobalSearchHit(_CamelModel):
    project_id: str
    image_hash: str
    score: float


class GlobalSearchResponse(_CamelModel):
    hits: list[GlobalSearchHit]
