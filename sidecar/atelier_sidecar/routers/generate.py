from __future__ import annotations

import asyncio
import base64
import threading
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from ..schemas import GenerateRequest, GenerateStepEvent

router = APIRouter()

# Active generations, keyed by request_id, so /cancel can flip the flag.
_CANCEL_EVENTS: dict[str, threading.Event] = {}


@router.post("/generate")
async def generate(req: GenerateRequest, request: Request):
    registry = getattr(request.app.state, "engines", None)
    if registry is None:
        raise HTTPException(503, detail="engine registry not initialized")

    engine = registry.generation(req.model)
    if engine is None:
        raise HTTPException(404, detail=f"unknown generation model: {req.model}")
    if not engine.is_installed():
        raise HTTPException(
            409, detail=f"{req.model} is not configured (missing API key)",
        )

    # Engines that don't expose per-step progress (fal, openai) emit only
    # the bookend on_step calls; the SSE stream looks the same to the
    # renderer, just with fewer intermediate "step" events.
    cancel = threading.Event()
    _CANCEL_EVENTS[req.request_id] = cancel
    started_at = time.monotonic()

    # Best estimate of total steps for the "started" event UI bar. The cloud
    # engines may override this when they actually start; renderer treats it
    # as a best-effort hint anyway.
    est_total = req.steps if req.steps is not None else _est_total_for(req.model)

    async def stream():
        yield _sse(GenerateStepEvent(
            type="started",
            request_id=req.request_id,
            current_step=0,
            total_steps=est_total,
        ))

        loop = asyncio.get_running_loop()
        events: asyncio.Queue[GenerateStepEvent] = asyncio.Queue()

        def on_step(current: int, total: int) -> None:
            event = GenerateStepEvent(
                type="step",
                request_id=req.request_id,
                current_step=current,
                total_steps=total,
                elapsed_ms=int((time.monotonic() - started_at) * 1000),
            )
            try:
                loop.call_soon_threadsafe(events.put_nowait, event)
            except RuntimeError:
                pass

        gen_task = asyncio.create_task(engine.generate(
            prompt=req.prompt,
            seed=req.seed,
            steps=req.steps,
            height=req.height,
            width=req.width,
            on_step=on_step,
            cancel_event=cancel,
        ))

        try:
            while not gen_task.done():
                try:
                    event = await asyncio.wait_for(events.get(), timeout=0.25)
                    yield _sse(event)
                except asyncio.TimeoutError:
                    continue

            png_bytes = gen_task.result()
            yield _sse(GenerateStepEvent(
                type="image-complete",
                request_id=req.request_id,
                current_step=est_total,
                total_steps=est_total,
                image_base64=base64.b64encode(png_bytes).decode("ascii"),
                elapsed_ms=int((time.monotonic() - started_at) * 1000),
            ))
            yield _sse(GenerateStepEvent(
                type="complete",
                request_id=req.request_id,
                current_step=est_total,
                total_steps=est_total,
                elapsed_ms=int((time.monotonic() - started_at) * 1000),
            ))
        except Exception as err:
            yield _sse(GenerateStepEvent(
                type="error",
                request_id=req.request_id,
                message=str(err) if str(err) else err.__class__.__name__,
                elapsed_ms=int((time.monotonic() - started_at) * 1000),
            ))
        finally:
            _CANCEL_EVENTS.pop(req.request_id, None)

    return StreamingResponse(stream(), media_type="text/event-stream")


@router.post("/cancel/{request_id}")
async def cancel(request_id: str) -> dict:
    cancel = _CANCEL_EVENTS.get(request_id)
    if cancel is None:
        raise HTTPException(404, detail="no active generation with that id")
    cancel.set()
    return {"ok": True}


_DEFAULT_STEPS_BY_MODEL = {
    "fal-flux-schnell": 4,
    "fal-flux-dev": 28,
    "fal-flux-pro": 28,
    "openai-gpt-image-2": 1,  # opaque box, single "step"
}


def _est_total_for(model: str) -> int:
    return _DEFAULT_STEPS_BY_MODEL.get(model, 4)


def _sse(event: GenerateStepEvent) -> str:
    return f"data: {event.model_dump_json(by_alias=True)}\n\n"
