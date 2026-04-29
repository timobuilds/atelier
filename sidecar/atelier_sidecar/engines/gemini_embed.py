"""Gemini text embeddings — drives the cluster + similarity-search vector space.

For v0.2 the embedding is computed from each image's *description* (produced
by GeminiVisionEngine), not the image bytes. Why text-of-description and not
true multimodal:

- One auth (AI Studio API key) instead of two (AI Studio + Vertex with
  service-account JSON for Vertex's `multimodalembedding@001`).
- Cross-modal search ("find images that match this prompt text") becomes a
  text-text cosine query — exactly the use case it serves.
- Cluster quality depends on description quality, which is much higher with
  Gemini 2.5 than the v1 Qwen2-VL captions; clusters reflect what the model
  *says* about the image.

Trade-off vs Vertex multimodal: visually-similar images with different
descriptions cluster less tightly than under CLIP. Acceptable for v0.2; can
swap to Vertex multimodal in v0.2.1 if cluster quality suffers in dogfood.
"""
from __future__ import annotations

import asyncio

from google import genai
from google.genai import types as genai_types

from ..usage import UsageRecorder
from ._retry import is_gemini_quota_exhausted, with_rate_limit_retry


MODEL = "gemini-embedding-001"

# Gemini Embedding 001 supports configurable output dimensionality. 1536 is
# a good balance between discriminating power and Qdrant storage cost.
DEFAULT_DIM = 1536


class GeminiEmbedEngine:
    """Wraps `client.models.embed_content` to produce normalized vectors for
    text inputs (image descriptions, query text, project visions). Same
    embedding space for all callers, which is exactly what cross-modal
    "search by prompt text" needs."""

    id = "gemini-embed"
    name = "Gemini Embedding 001"
    kind = "embedding"

    def __init__(
        self,
        api_key: str | None,
        *,
        dim: int = DEFAULT_DIM,
        usage: UsageRecorder | None = None,
    ):
        self._api_key = api_key
        self._dim = dim
        self._usage = usage
        self._client: genai.Client | None = None

    def is_installed(self) -> bool:
        return bool(self._api_key)

    @property
    def vector_size(self) -> int:
        return self._dim

    def _ensure_client(self) -> genai.Client:
        if not self._api_key:
            raise RuntimeError(
                "Gemini API key not configured. Set it in Settings → API keys.",
            )
        if self._client is None:
            self._client = genai.Client(api_key=self._api_key)
        return self._client

    async def encode_text(
        self,
        text: str,
        *,
        task_type: str = "RETRIEVAL_DOCUMENT",
    ) -> list[float]:
        """Embed a single string. `task_type` should be RETRIEVAL_DOCUMENT for
        items being indexed and RETRIEVAL_QUERY for search queries — keeps
        cosine geometry tight on retrieval workloads."""
        client = self._ensure_client()

        async def call() -> tuple[list[float], int]:
            return await asyncio.to_thread(
                _embed_one, client, text, self._dim, task_type,
            )

        usage = self._usage
        def on_rate_limit(delay: float, _exc: Exception) -> None:
            if usage is None:
                return
            usage.record_note(
                kind="rate_limited",
                provider="gemini",
                message=(
                    f"Gemini embed: rate-limited, retrying in "
                    f"{int(round(delay))}s."
                ),
            )

        try:
            vec, input_tokens = await with_rate_limit_retry(
                call, on_rate_limit=on_rate_limit,
            )
        except Exception as exc:
            if usage is not None and is_gemini_quota_exhausted(exc):
                usage.record_note(
                    kind="quota_exhausted",
                    provider="gemini",
                    message=(
                        "Gemini daily quota exhausted (embed). Search and "
                        "vision-alignment will return stale results until "
                        "the quota resets or you upgrade your plan."
                    ),
                )
            raise

        if self._usage is not None:
            self._usage.record(
                provider="gemini",
                model=MODEL,
                operation="embed",
                input_tokens=input_tokens,
            )

        return vec

    async def encode_image(self, image_path: str, description: str) -> list[float]:
        """Back-compat shim for the v1 ingest pipeline. v0.2 embeds the
        description text rather than the image bytes (see module docstring).
        Caller must already have run the vision engine to get `description`.
        """
        return await self.encode_text(description, task_type="RETRIEVAL_DOCUMENT")


def _embed_one(
    client: genai.Client,
    text: str,
    dim: int,
    task_type: str,
) -> tuple[list[float], int]:
    response = client.models.embed_content(
        model=MODEL,
        contents=text,
        config=genai_types.EmbedContentConfig(
            output_dimensionality=dim,
            task_type=task_type,
        ),
    )
    if not response.embeddings:
        raise RuntimeError("Gemini embed_content returned no embeddings")
    values = response.embeddings[0].values or []
    meta = getattr(response, "metadata", None)
    input_tokens = (
        getattr(meta, "billable_character_count", 0) or 0
    ) if meta is not None else 0
    # Embedding API doesn't always populate token counts; estimate from text
    # length as a fallback (~4 chars per token is a reasonable heuristic).
    if input_tokens == 0:
        input_tokens = max(1, len(text) // 4)
    # L2-normalize so cosine similarity == dot product downstream.
    return _l2_normalize(values), int(input_tokens)


def _l2_normalize(v: list[float]) -> list[float]:
    norm = sum(x * x for x in v) ** 0.5
    if norm <= 0:
        return v
    return [x / norm for x in v]
