from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from ..mock_data import mock_for_hash
from ..schemas import AnalyzeRequest, AnalyzeResponse

router = APIRouter(prefix="/ingest")


@router.post(
    "/analyze",
    response_model=AnalyzeResponse,
    response_model_by_alias=True,
)
async def analyze(req: AnalyzeRequest, request: Request) -> AnalyzeResponse:
    """Cloud analyze pipeline (v0.2): Gemini Vision returns description +
    structured concepts; Gemini Embedding turns the description into the
    cluster vector. Falls back to the deterministic mock when no Gemini key
    is configured so the UI keeps working pre-onboarding.
    """
    registry = getattr(request.app.state, "engines", None)
    store = getattr(request.app.state, "store", None)

    if registry is None:
        raise HTTPException(503, detail="engine registry not initialized")

    vision = registry.gemini_vision
    embed = registry.gemini_embed

    if not vision.is_installed() or not embed.is_installed() or store is None:
        # No Gemini key yet — return the deterministic mock. The image will be
        # re-analyzed on the next ingest of the same hash, picking up real
        # output once the user enters a key in Settings.
        description, concepts = mock_for_hash(req.image_hash)
        return AnalyzeResponse(
            image_hash=req.image_hash,
            description=description,
            concepts=concepts,
            embedding_id=None,
            used_real_models=False,
        )

    analysis = await vision.analyze(req.image_path)

    if not analysis.description.strip():
        # Defensive: if the VLM returned no description, skip embedding rather
        # than indexing junk. The image still appears in the gallery; the
        # graph picks it up on next reanalyze.
        return AnalyzeResponse(
            image_hash=req.image_hash,
            description="",
            display_name=analysis.display_name,
            concepts=analysis.concepts,
            embedding_id=None,
            used_real_models=True,
        )

    embedding = await embed.encode_text(analysis.description)
    store.upsert(
        project_id=req.project_id,
        image_hash=req.image_hash,
        vector=embedding,
    )

    return AnalyzeResponse(
        image_hash=req.image_hash,
        description=analysis.description,
        display_name=analysis.display_name,
        concepts=analysis.concepts,
        embedding_id=req.image_hash,
        used_real_models=True,
    )
