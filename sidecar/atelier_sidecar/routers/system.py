from __future__ import annotations

import os
import platform
import sys

import psutil
from fastapi import APIRouter, Request

from .. import __version__
from ..config import CloudConfig
from ..schemas import (
    HealthResponse,
    PricingRow,
    RateWindow,
    ShutdownResponse,
    StaleCollection,
    SystemInfo,
    UsageBucket,
    UsageByModel,
    UsageNote,
    UsageResponse,
    UsageRow,
)

router = APIRouter()


@router.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(ok=True, version=__version__)


@router.get("/system/info", response_model=SystemInfo, response_model_by_alias=True)
async def system_info(request: Request) -> SystemInfo:
    proc = psutil.Process(os.getpid())
    mem_mb = proc.memory_info().rss / (1024 * 1024)
    cfg = CloudConfig.from_env()

    store = getattr(request.app.state, "store", None)
    stale: list[StaleCollection] = []
    embedding_size = 0
    if store is not None:
        embedding_size = store.vector_size
        for project_id, existing in store.stale_collections():
            stale.append(
                StaleCollection(project_id=project_id, existing_vector_size=existing),
            )

    return SystemInfo(
        sidecar_version=__version__,
        python_version=sys.version.split()[0],
        platform=platform.platform(),
        mlx_available=_mlx_available(),
        models_loaded=[],
        memory_usage_mb=round(mem_mb, 1),
        cloud_keys={
            "gemini": cfg.has("gemini"),
            "fal": cfg.has("fal"),
            "openai": cfg.has("openai"),
        },
        stale_collections=stale,
        embedding_vector_size=embedding_size,
    )


@router.get("/system/usage", response_model=UsageResponse, response_model_by_alias=True)
async def system_usage(request: Request) -> UsageResponse:
    """API-spend summary used by the sidebar footer + Settings detail view.

    Returns rolling buckets (last 24h, last 7d, all-time), per-model
    breakdown for today, and the 50 most recent calls."""
    usage = getattr(request.app.state, "usage", None)
    if usage is None:
        empty = UsageBucket(
            total_usd=0.0, calls=0, input_tokens=0,
            output_tokens=0, image_count=0,
        )
        return UsageResponse(
            today=empty, last7d=empty, all_time=empty,
            by_model_today=[], recent=[],
            rate_windows=[], pricing=[],
        )

    today = usage.summary(hours=24)
    last7d = usage.summary(hours=24 * 7)
    all_time = usage.summary(hours=None)
    recent = usage.recent(limit=50)
    rate_windows = usage.rate_windows()
    pricing = usage.pricing()
    notes = usage.notes()

    return UsageResponse(
        today=UsageBucket(**_pluck_bucket(today)),
        last7d=UsageBucket(**_pluck_bucket(last7d)),
        all_time=UsageBucket(**_pluck_bucket(all_time)),
        by_model_today=[
            UsageByModel(model=row["model"], calls=row["calls"], cost_usd=row["cost_usd"])
            for row in today.get("by_model", [])
        ],
        recent=[UsageRow(**r) for r in recent],
        rate_windows=[RateWindow(**r) for r in rate_windows],
        pricing=[PricingRow(**r) for r in pricing],
        notes=[UsageNote(**n) for n in notes],
    )


def _pluck_bucket(d: dict) -> dict:
    return {
        "total_usd": d["total_usd"],
        "calls": d["calls"],
        "input_tokens": d["input_tokens"],
        "output_tokens": d["output_tokens"],
        "image_count": d["image_count"],
    }


@router.post("/shutdown", response_model=ShutdownResponse)
async def shutdown(request: Request) -> ShutdownResponse:
    server = request.app.state.server
    server.should_exit = True
    return ShutdownResponse(ok=True)


def _mlx_available() -> bool:
    try:
        import mlx.core  # noqa: F401  pyright: ignore[reportMissingImports]
        return True
    except ImportError:
        return False
