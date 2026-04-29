"""fal.ai FLUX image generation engines.

Wraps the synchronous fal.run endpoints (Schnell, Dev, Pro) with one async
class parameterized by model id + endpoint + default step count. The fal
HTTP API is a single POST that returns a JSON envelope with a hosted-image
URL; we fetch the bytes ourselves so the rest of the sidecar can treat
generation output identically to the local FluxEngine.
"""
from __future__ import annotations

import asyncio
import threading
from typing import Callable

import httpx

from ..usage import UsageRecorder
from ._retry import http_retry_delay, is_http_rate_limited, with_rate_limit_retry


# Per-call timeout. Schnell finishes in 1–3s; Pro can take 20–40s on a
# rough day. 90s is a comfortable upper bound that still surfaces hangs.
DEFAULT_TIMEOUT_S = 90.0


class FalFluxEngine:
    """One fal-hosted FLUX variant. Three instances live in the registry,
    each with its own model id, endpoint, and default step count."""

    kind = "generation"

    def __init__(
        self,
        *,
        api_key: str | None,
        model_id: str,
        endpoint: str,
        default_steps: int,
        usage: UsageRecorder | None = None,
    ):
        self._api_key = api_key
        self.id = model_id          # e.g. "fal-flux-schnell"
        self.name = model_id        # display name; renderer can prettify
        self._endpoint = endpoint   # e.g. "https://fal.run/fal-ai/flux/schnell"
        self._default_steps = default_steps
        self._usage = usage

    def is_installed(self) -> bool:
        return bool(self._api_key)

    async def generate(
        self,
        *,
        prompt: str,
        seed: int,
        steps: int | None = None,
        height: int = 1024,
        width: int = 1024,
        on_step: Callable[[int, int], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> bytes:
        """POST to fal, fetch the resulting image, return PNG bytes.

        `on_step` is called once at start and once at completion — fal
        doesn't expose per-step progress, so the diffusion loop is opaque
        from this side. `cancel_event` is checked between the POST and the
        image fetch; once fal has accepted the job we can't actually cancel
        it on their side, only ignore the result.
        """
        if not self._api_key:
            raise RuntimeError(
                "fal.ai API key not configured. Set it in Settings → API keys.",
            )
        n_steps = steps if steps is not None else self._default_steps
        if on_step:
            on_step(0, n_steps)

        body = {
            "prompt": prompt,
            "image_size": _image_size(height, width),
            "num_inference_steps": n_steps,
            "num_images": 1,
            "enable_safety_checker": False,
            "seed": seed if seed > 0 else None,
        }
        # fal rejects null in some fields; drop them.
        body = {k: v for k, v in body.items() if v is not None}

        headers = {
            "authorization": f"Key {self._api_key}",
            "content-type": "application/json",
        }

        async def call() -> dict:
            async with httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_S) as client:
                resp = await client.post(self._endpoint, json=body, headers=headers)
                resp.raise_for_status()
                return resp.json()

        envelope = await with_rate_limit_retry(
            call,
            is_rate_limited=is_http_rate_limited,
            extract_delay=http_retry_delay,
        )

        if cancel_event is not None and cancel_event.is_set():
            raise asyncio.CancelledError()

        image_url = _extract_image_url(envelope)
        png_bytes = await _fetch_image_bytes(image_url)

        if on_step:
            on_step(n_steps, n_steps)

        if self._usage is not None:
            self._usage.record(
                provider="fal",
                model=self.id,
                operation="generate",
                image_count=1,
            )

        return png_bytes


def _image_size(height: int, width: int) -> str | dict:
    """fal accepts either a named preset or `{height, width}`. Use named
    presets for the common square cases — they're slightly cheaper on Pro."""
    if height == width:
        if height == 1024:
            return "square_hd"
        if height == 512:
            return "square"
    return {"height": height, "width": width}


def _extract_image_url(envelope: dict) -> str:
    images = envelope.get("images") or []
    if not images:
        raise RuntimeError(f"fal returned no images: {envelope!r}")
    first = images[0]
    if isinstance(first, dict):
        url = first.get("url")
    else:
        url = first
    if not isinstance(url, str) or not url:
        raise RuntimeError(f"fal returned an image without a URL: {envelope!r}")
    return url


async def _fetch_image_bytes(url: str) -> bytes:
    """Download the hosted image and re-encode as PNG for parity with the
    local FluxEngine output (which always returns PNG)."""
    async with httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_S) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        raw = resp.content

    return await asyncio.to_thread(_to_png_bytes, raw)


def _to_png_bytes(raw: bytes) -> bytes:
    # Gallery + thumbnail pipeline already accepts JPEG, but downstream
    # ingestion code asserts PNG in a couple of spots. Cheaper to normalize
    # here than to add format branches everywhere.
    from io import BytesIO

    from PIL import Image

    img = Image.open(BytesIO(raw))
    out = BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()
