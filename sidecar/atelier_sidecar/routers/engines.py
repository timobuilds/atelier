"""Engines router — cloud-only no-op surface.

In v0.2 there are no installable engines: cloud engines (Gemini, fal.ai,
OpenAI) need an API key, not a downloaded model. The endpoints stay so the
renderer's `engines.list` IPC keeps a stable surface, but `list_engines`
returns an empty array and install/uninstall always 404. The renderer
treats an empty list as "no install lifecycle to surface" and hides any
v1 install UI accordingly.

Phase F (this file's last responsibility) is the deletion point — kept as
a no-op router so the IPC contract doesn't break for v1 dev installs that
still ping these endpoints during transition.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..schemas import EngineState

router = APIRouter(prefix="/system/engines")


@router.get("", response_model=list[EngineState], response_model_by_alias=True)
async def list_engines() -> list[EngineState]:
    return []


@router.post("/{engine_id}/install")
async def install_engine(engine_id: str):
    raise HTTPException(
        status_code=404,
        detail=(
            f"No installable engine '{engine_id}'. v0.2 ships cloud-only — "
            "configure API keys in Settings instead."
        ),
    )


@router.post("/{engine_id}/uninstall")
async def uninstall_engine(engine_id: str) -> dict:
    raise HTTPException(
        status_code=404,
        detail=f"No installable engine '{engine_id}' (cloud-only build).",
    )
