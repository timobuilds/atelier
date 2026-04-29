"""Cloud-provider configuration for the sidecar.

Per the v2 plan, API keys are read from env vars injected by the Electron
main process at sidecar spawn time. The main process reads them out of the
macOS keychain via `keytar` and passes them in via process env. The sidecar
never persists them to disk and never serves them back over HTTP.
"""
from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class CloudConfig:
    gemini_api_key: str | None
    fal_api_key: str | None
    openai_api_key: str | None

    @classmethod
    def from_env(cls) -> "CloudConfig":
        return cls(
            gemini_api_key=_clean(os.environ.get("ATELIER_GEMINI_API_KEY")),
            fal_api_key=_clean(os.environ.get("ATELIER_FAL_API_KEY")),
            openai_api_key=_clean(os.environ.get("ATELIER_OPENAI_API_KEY")),
        )

    def has(self, provider: str) -> bool:
        return self.get(provider) is not None

    def get(self, provider: str) -> str | None:
        if provider == "gemini":
            return self.gemini_api_key
        if provider == "fal":
            return self.fal_api_key
        if provider == "openai":
            return self.openai_api_key
        return None


def _clean(v: str | None) -> str | None:
    if v is None:
        return None
    s = v.strip()
    return s if s else None
