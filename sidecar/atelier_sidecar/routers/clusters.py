from __future__ import annotations

import asyncio
import sqlite3

from fastapi import APIRouter, HTTPException, Request

from ..cache import PromptSuggestionCache
from ..prompts import suggest_from_concepts
from ..schemas import Concept, _CamelModel

router = APIRouter(prefix="/clusters")


class SuggestPromptsRequest(_CamelModel):
    """Synthesize prompts from a set of representative images.

    `imageHashes` are the cluster's representatives (or a user multi-selection).
    `concepts` is an optional fallback used only when the VLM is unavailable
    or when no descriptions exist in the DB yet.
    """

    image_hashes: list[str] = []
    project_id: str = "default"
    project_vision: str | None = None
    concepts: list[Concept] = []
    count: int = 3


class SuggestPromptsResponse(_CamelModel):
    drafts: list[str]


@router.post(
    "/suggest-prompts",
    response_model=SuggestPromptsResponse,
    response_model_by_alias=True,
)
async def suggest_prompts(req: SuggestPromptsRequest, request: Request) -> SuggestPromptsResponse:
    registry = getattr(request.app.state, "engines", None)
    db_path = getattr(request.app.state, "atelier_db_path", None)

    descriptions: dict[str, tuple[str, str]] = {}  # hash -> (description, path)
    if db_path and req.image_hashes:
        descriptions = await asyncio.to_thread(
            _load_image_descriptions, db_path, req.image_hashes,
        )
    ordered_descs: list[str] = (
        [descriptions[h][0] for h in req.image_hashes if h in descriptions]
        if descriptions else []
    )

    has_vision = bool(req.project_vision and req.project_vision.strip())
    if not has_vision and not ordered_descs and not req.concepts:
        raise HTTPException(
            status_code=400,
            detail=(
                "suggest-prompts needs a project vision, image hashes (with "
                "descriptions in the DB), or concepts."
            ),
        )

    # Server-side cache: a stable key over (vision, ordered descriptions, count)
    # so reopening Project Settings without edits is free. Used for both the
    # Gemini path and the templated fallback so a quota-walled state doesn't
    # re-pay the retry-and-give-up loop on every render.
    cache: PromptSuggestionCache = getattr(
        request.app.state, "prompt_suggestion_cache", None,
    ) or _default_cache()
    cache_key = cache.key(
        project_vision=req.project_vision,
        descriptions=ordered_descs,
        count=req.count,
    )
    cached = cache.get(cache_key)
    if cached is not None:
        return SuggestPromptsResponse(drafts=cached)

    # Cloud path: ask Gemini to synthesise prompts. The synthesis prompt
    # treats `project_vision` as the goal and `descriptions` as styling refs,
    # so vision-only (no descriptions) is fully supported.
    vision_engine = registry.gemini_vision if registry is not None else None
    if (
        vision_engine is not None
        and vision_engine.is_installed()
        and (has_vision or ordered_descs)
    ):
        try:
            drafts = await vision_engine.synthesize_prompts(
                descriptions=ordered_descs,
                project_vision=req.project_vision,
                count=req.count,
            )
            if drafts:
                cache.set(cache_key, drafts)
                return SuggestPromptsResponse(drafts=drafts)
        except Exception as exc:  # noqa: BLE001
            print(f"[clusters] gemini synthesis failed, falling back: {exc}")

    # Fallback: deterministic templating from extracted concepts, or raw
    # descriptions if no concepts. Intentionally NOT cached — when Gemini's
    # back online (quota refresh, key swap), the next call should re-attempt
    # synthesis instead of serving stale templated output.
    fallback_drafts: list[str] | None = None
    if req.concepts:
        fallback_drafts = suggest_from_concepts(req.concepts, n=req.count)
    elif ordered_descs:
        fallback_drafts = ordered_descs[: req.count]
    elif has_vision:
        # Vision-only with no Gemini and no concepts — best we can do is
        # echo the vision back so the user sees *something* to react to.
        fallback_drafts = [req.project_vision.strip()]  # type: ignore[union-attr]

    if fallback_drafts is not None:
        return SuggestPromptsResponse(drafts=fallback_drafts)

    return SuggestPromptsResponse(drafts=[])


_default_cache_instance: "PromptSuggestionCache | None" = None


def _default_cache() -> "PromptSuggestionCache":
    global _default_cache_instance
    if _default_cache_instance is None:
        _default_cache_instance = PromptSuggestionCache()
    return _default_cache_instance


def _load_image_descriptions(
    db_path: str, image_hashes: list[str],
) -> dict[str, tuple[str, str]]:
    """Returns hash -> (description, path) for hashes with non-empty descriptions."""
    if not image_hashes:
        return {}
    placeholders = ",".join("?" for _ in image_hashes)
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(
            f"SELECT hash, description, path FROM images WHERE hash IN ({placeholders})",
            image_hashes,
        ).fetchall()
    finally:
        conn.close()
    out: dict[str, tuple[str, str]] = {}
    for h, desc, path in rows:
        if desc and isinstance(desc, str) and desc.strip():
            out[h] = (desc, path)
    return out
