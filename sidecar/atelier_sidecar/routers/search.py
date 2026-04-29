from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from ..cache import VisionEmbedCache
from ..schemas import (
    GlobalSearchHit,
    GlobalSearchResponse,
    SearchByImageRequest,
    SearchByTextRequest,
    SearchByVisionRequest,
    SearchGlobalByTextRequest,
    SearchHit,
    SearchResponse,
)

router = APIRouter(prefix="/search")


_vision_cache = VisionEmbedCache()


def _engines(request: Request):
    reg = getattr(request.app.state, "engines", None)
    if reg is None:
        raise HTTPException(503, detail="engine registry not initialized")
    return reg


def _store(request: Request):
    store = getattr(request.app.state, "store", None)
    if store is None:
        raise HTTPException(503, detail="vector store not initialized")
    return store


@router.post("/by-text", response_model=SearchResponse, response_model_by_alias=True)
async def search_by_text(req: SearchByTextRequest, request: Request) -> SearchResponse:
    registry = _engines(request)
    store = _store(request)
    if not registry.gemini_embed.is_installed():
        raise HTTPException(409, detail="Gemini API key not configured")

    vector = await registry.gemini_embed.encode_text(
        req.query, task_type="RETRIEVAL_QUERY",
    )
    raw = store.search(project_id=req.project_id, query_vector=vector, limit=req.limit)
    return SearchResponse(hits=[SearchHit(image_hash=h, score=s) for h, s in raw])


@router.post("/by-vision", response_model=SearchResponse, response_model_by_alias=True)
async def search_by_vision(req: SearchByVisionRequest, request: Request) -> SearchResponse:
    """Rank a project's images by cosine similarity to its vision text.

    Vision text is supplied by the renderer (it owns the SQLite write path);
    sidecar caches the embedding by sha256(projectId+text) so reopening the
    Project Settings panel without edits is free.
    """
    registry = _engines(request)
    store = _store(request)
    text = req.vision_text.strip()
    if not text:
        return SearchResponse(hits=[])
    if not registry.gemini_embed.is_installed():
        raise HTTPException(409, detail="Gemini API key not configured")

    cached = _vision_cache.get(req.project_id, text)
    if cached is not None:
        vector = cached
    else:
        vector = await registry.gemini_embed.encode_text(
            text, task_type="RETRIEVAL_QUERY",
        )
        _vision_cache.set(req.project_id, text, vector)

    raw = store.search(project_id=req.project_id, query_vector=vector, limit=req.limit)
    return SearchResponse(hits=[SearchHit(image_hash=h, score=s) for h, s in raw])


@router.post(
    "/global-by-text",
    response_model=GlobalSearchResponse,
    response_model_by_alias=True,
)
async def search_global_by_text(
    req: SearchGlobalByTextRequest, request: Request,
) -> GlobalSearchResponse:
    """Cross-project text search. Embeds the query once, queries every project
    collection, merges by score, returns top `limit`."""
    registry = _engines(request)
    store = _store(request)
    if not registry.gemini_embed.is_installed():
        raise HTTPException(409, detail="Gemini API key not configured")

    vector = await registry.gemini_embed.encode_text(
        req.query, task_type="RETRIEVAL_QUERY",
    )

    pooled: list[GlobalSearchHit] = []
    # Over-fetch per project so we can globally re-rank.
    per_project_limit = max(req.limit, 8)
    for pid in store.all_project_ids():
        try:
            raw = store.search(
                project_id=pid, query_vector=vector, limit=per_project_limit,
            )
        except Exception:
            # Skip projects whose collection has stale dims or other errors —
            # they shouldn't take down the whole query.
            continue
        for h, s in raw:
            pooled.append(GlobalSearchHit(project_id=pid, image_hash=h, score=s))

    pooled.sort(key=lambda x: x.score, reverse=True)
    return GlobalSearchResponse(hits=pooled[: req.limit])


@router.post("/by-image", response_model=SearchResponse, response_model_by_alias=True)
async def search_by_image(req: SearchByImageRequest, request: Request) -> SearchResponse:
    store = _store(request)
    raw = await _vector_for_hash(request, req.project_id, req.image_hash)
    hits = store.search(
        project_id=req.project_id,
        query_vector=raw,
        limit=req.limit,
        exclude_hashes=[req.image_hash],
    )
    return SearchResponse(hits=[SearchHit(image_hash=h, score=s) for h, s in hits])


async def _vector_for_hash(request: Request, project_id: str, image_hash: str) -> list[float]:
    """Pull the stored vector for an image hash. Used by /by-image so we can
    rank similar images without re-embedding."""
    store = _store(request)
    name = store._collection_name(project_id)  # noqa: SLF001
    from qdrant_client.http.models import FieldCondition, Filter, MatchValue

    result = store.client.scroll(
        collection_name=name,
        scroll_filter=Filter(
            must=[FieldCondition(key="hash", match=MatchValue(value=image_hash))],
        ),
        limit=1,
        with_payload=False,
        with_vectors=True,
    )
    points = result[0]
    if not points:
        raise HTTPException(404, detail=f"no embedding for hash {image_hash}")
    vec = points[0].vector
    if isinstance(vec, dict):
        # named-vector form — pick the only one
        vec = next(iter(vec.values()))
    return list(vec)  # type: ignore[arg-type]
