from __future__ import annotations

from pathlib import Path
from typing import Protocol

from ..config import CloudConfig
from ..usage import UsageRecorder
from .fal import FalFluxEngine
from .gemini_embed import GeminiEmbedEngine
from .gemini_vision import GeminiVisionEngine
from .openai_image import OpenAIImageEngine


class GenerationEngine(Protocol):
    """Common surface every cloud generator implements. Lets the router
    dispatch on a model id without knowing which provider answers."""

    id: str
    name: str

    def is_installed(self) -> bool: ...

    async def generate(
        self,
        *,
        prompt: str,
        seed: int,
        steps: int | None = None,
        height: int = 1024,
        width: int = 1024,
        on_step=None,
        cancel_event=None,
    ) -> bytes: ...


class EngineRegistry:
    """Holds the cloud engine adapters used by the routers.

    v0.2 ships cloud-only: Gemini Vision + Gemini Embed for analysis,
    fal.ai (FLUX Schnell/Dev/Pro) + OpenAI gpt-image-2 for generation.
    The v1 install/uninstall lifecycle is gone — cloud engines need an
    API key, not a downloaded model.
    """

    def __init__(
        self,
        models_root: Path,
        cloud_config: CloudConfig,
        usage: UsageRecorder | None = None,
    ):
        # `models_root` is kept for forward-compat with a possible v0.3
        # local-mode where engines re-download. v0.2 doesn't write to it.
        models_root.mkdir(parents=True, exist_ok=True)

        self._gemini_vision = GeminiVisionEngine(cloud_config.gemini_api_key, usage=usage)
        self._gemini_embed = GeminiEmbedEngine(cloud_config.gemini_api_key, usage=usage)

        fal_key = cloud_config.fal_api_key
        self._generation: dict[str, GenerationEngine] = {
            "fal-flux-schnell": FalFluxEngine(
                api_key=fal_key,
                model_id="fal-flux-schnell",
                endpoint="https://fal.run/fal-ai/flux/schnell",
                default_steps=4,
                usage=usage,
            ),
            "fal-flux-dev": FalFluxEngine(
                api_key=fal_key,
                model_id="fal-flux-dev",
                endpoint="https://fal.run/fal-ai/flux/dev",
                default_steps=28,
                usage=usage,
            ),
            "fal-flux-pro": FalFluxEngine(
                api_key=fal_key,
                model_id="fal-flux-pro",
                endpoint="https://fal.run/fal-ai/flux-pro",
                default_steps=28,
                usage=usage,
            ),
            "openai-gpt-image-2": OpenAIImageEngine(
                cloud_config.openai_api_key, usage=usage,
            ),
        }

    def generation(self, model_id: str) -> GenerationEngine | None:
        return self._generation.get(model_id)

    def available_generation_models(self) -> list[str]:
        return [mid for mid, eng in self._generation.items() if eng.is_installed()]

    # --- cloud engines (v0.2 path) ---

    @property
    def gemini_vision(self) -> GeminiVisionEngine:
        return self._gemini_vision

    @property
    def gemini_embed(self) -> GeminiEmbedEngine:
        return self._gemini_embed
