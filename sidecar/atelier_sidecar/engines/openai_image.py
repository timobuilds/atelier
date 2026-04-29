"""OpenAI image generation engine (gpt-image-2).

Single class wrapping `POST /v1/images/generations`. The API returns either
a base64-encoded image inline or a URL depending on `response_format`; we
ask for `b64_json` so we don't need a second round-trip to fetch bytes.
"""
from __future__ import annotations

import asyncio
import base64
import threading
from typing import Callable

import httpx

from ..usage import UsageRecorder
from ._retry import http_retry_delay, is_http_rate_limited, with_rate_limit_retry


MODEL = "gpt-image-2"
ENDPOINT = "https://api.openai.com/v1/images/generations"

# OpenAI image jobs typically finish in 10–30s; allow a generous ceiling so
# slow days don't surface as confusing client-side timeouts.
DEFAULT_TIMEOUT_S = 120.0


class OpenAIImageEngine:
    """Generate one image via OpenAI's gpt-image-2 model."""

    id = "openai-gpt-image-2"
    name = "OpenAI gpt-image-2"
    kind = "generation"

    def __init__(
        self,
        api_key: str | None,
        usage: UsageRecorder | None = None,
    ):
        self._api_key = api_key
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
        """OpenAI's API is single-shot and doesn't expose per-step progress
        or seed — `seed` is accepted but ignored. `on_step` fires once at
        start and once at end."""
        if not self._api_key:
            raise RuntimeError(
                "OpenAI API key not configured. Set it in Settings → API keys.",
            )
        n_steps = 1  # opaque box — represent as a single "step" for UI parity
        if on_step:
            on_step(0, n_steps)

        body = {
            "model": MODEL,
            "prompt": prompt,
            "n": 1,
            "size": _size_string(height, width),
            "response_format": "b64_json",
        }
        headers = {
            "authorization": f"Bearer {self._api_key}",
            "content-type": "application/json",
        }

        async def call() -> dict:
            async with httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_S) as client:
                resp = await client.post(ENDPOINT, json=body, headers=headers)
                resp.raise_for_status()
                return resp.json()

        envelope = await with_rate_limit_retry(
            call,
            is_rate_limited=is_http_rate_limited,
            extract_delay=http_retry_delay,
        )

        if cancel_event is not None and cancel_event.is_set():
            raise asyncio.CancelledError()

        png_bytes = _decode_image(envelope)

        if on_step:
            on_step(n_steps, n_steps)

        if self._usage is not None:
            self._usage.record(
                provider="openai",
                model=self.id,
                operation="generate",
                image_count=1,
            )

        return png_bytes


def _size_string(height: int, width: int) -> str:
    """OpenAI accepts a fixed set of size strings. Round to the nearest
    supported resolution and let the renderer crop if needed."""
    if height == width:
        return "1024x1024"
    if width > height:
        return "1792x1024"
    return "1024x1792"


def _decode_image(envelope: dict) -> bytes:
    items = envelope.get("data") or []
    if not items:
        raise RuntimeError(f"OpenAI returned no images: {envelope!r}")
    item = items[0]
    if not isinstance(item, dict):
        raise RuntimeError(f"OpenAI image envelope malformed: {envelope!r}")
    b64 = item.get("b64_json")
    if isinstance(b64, str) and b64:
        return base64.b64decode(b64)
    url = item.get("url")
    if isinstance(url, str) and url:
        # Fallback: response_format toggled to URL — fetch synchronously.
        with httpx.Client(timeout=DEFAULT_TIMEOUT_S) as client:
            resp = client.get(url)
            resp.raise_for_status()
            return resp.content
    raise RuntimeError(f"OpenAI image envelope missing payload: {envelope!r}")
