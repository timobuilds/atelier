"""In-memory caches for sidecar-internal lookups.

Used by:
- `/search/by-vision` — avoid re-embedding identical project-vision text.
- `/clusters/suggest-prompts` — avoid re-asking Gemini for the same drafts
  when Project Settings reopens with the same vision + image set.

Cleared on sidecar restart by design; embeddings and prompt drafts are
cheap, persistence isn't worth a migration story for either.
"""
from __future__ import annotations

import hashlib


class VisionEmbedCache:
    """Maps `sha256(projectId + visionText)` → 1536-d Gemini vector.

    Keep it bounded so a long-running sidecar doesn't grow without limit.
    Eviction is FIFO; 64 entries is plenty for the "user reopens Project
    Settings" workflow this serves.
    """

    def __init__(self, max_entries: int = 64):
        self._max = max_entries
        self._order: list[str] = []
        self._data: dict[str, list[float]] = {}

    @staticmethod
    def key(project_id: str, vision_text: str) -> str:
        h = hashlib.sha256()
        h.update(project_id.encode("utf-8"))
        h.update(b"\x00")
        h.update(vision_text.encode("utf-8"))
        return h.hexdigest()

    def get(self, project_id: str, vision_text: str) -> list[float] | None:
        return self._data.get(self.key(project_id, vision_text))

    def set(self, project_id: str, vision_text: str, vector: list[float]) -> None:
        k = self.key(project_id, vision_text)
        if k in self._data:
            return
        self._data[k] = vector
        self._order.append(k)
        while len(self._order) > self._max:
            evict = self._order.pop(0)
            self._data.pop(evict, None)


class PromptSuggestionCache:
    """Maps `sha256(vision + descriptions + count)` → list[str] of drafts.

    Same FIFO eviction as VisionEmbedCache. Saving descriptions instead of
    image hashes means re-embedding the same images under new descriptions
    naturally invalidates — drafts depend on the *content* the model sees,
    not just which images it saw."""

    def __init__(self, max_entries: int = 32):
        self._max = max_entries
        self._order: list[str] = []
        self._data: dict[str, list[str]] = {}

    @staticmethod
    def key(*, project_vision: str | None, descriptions: list[str], count: int) -> str:
        h = hashlib.sha256()
        h.update((project_vision or "").encode("utf-8"))
        h.update(b"\x00")
        for d in descriptions:
            h.update(d.encode("utf-8"))
            h.update(b"\x00")
        h.update(str(count).encode("ascii"))
        return h.hexdigest()

    def get(self, key: str) -> list[str] | None:
        return self._data.get(key)

    def set(self, key: str, drafts: list[str]) -> None:
        if key in self._data:
            return
        self._data[key] = list(drafts)
        self._order.append(key)
        while len(self._order) > self._max:
            evict = self._order.pop(0)
            self._data.pop(evict, None)
