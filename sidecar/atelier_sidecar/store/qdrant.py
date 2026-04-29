"""Qdrant embedded store — vector index for image embeddings.

Phase 3 uses Qdrant's local-mode (no separate server). All data lives under
the sidecar's qdrant directory; one collection per project.
"""
from __future__ import annotations

from pathlib import Path
from typing import Iterable

from qdrant_client import QdrantClient
from qdrant_client.http.models import (
    Distance,
    Filter,
    FieldCondition,
    MatchValue,
    PointStruct,
    VectorParams,
)


class VectorStore:
    """Per-sidecar Qdrant client managing one collection per project.

    Collection name = `images__{project_id}`. Each point is keyed by the image
    content-hash and carries `{project_id, hash}` payload for filter queries.
    """

    def __init__(self, storage_dir: Path, vector_size: int):
        storage_dir.mkdir(parents=True, exist_ok=True)
        self.client = QdrantClient(path=str(storage_dir))
        self.vector_size = vector_size
        self._known_collections: set[str] = set()

    def _collection_name(self, project_id: str) -> str:
        # Avoid collection-name characters Qdrant rejects.
        safe = "".join(c if c.isalnum() or c in "_-" else "_" for c in project_id)
        return f"images__{safe}"

    def _ensure_collection(self, project_id: str) -> str:
        name = self._collection_name(project_id)
        if name in self._known_collections:
            return name
        if self.client.collection_exists(name):
            # Existing collection — confirm vector size matches the engine's
            # current output. v1 → v2 (CLIP 512 → Gemini 1536) invalidates
            # old vectors; rather than fail every upsert we drop the stale
            # collection and recreate. The user re-runs analyze on existing
            # images to repopulate. Loss is acceptable: v1 vectors weren't
            # usable with v2's embedding space anyway.
            try:
                info = self.client.get_collection(name)
                existing = int(info.config.params.vectors.size)  # type: ignore[union-attr]
            except Exception:
                existing = self.vector_size
            if existing != self.vector_size:
                print(
                    f"[qdrant] dropping stale collection {name} "
                    f"(size {existing} != current {self.vector_size})",
                )
                self.client.delete_collection(name)

        if not self.client.collection_exists(name):
            self.client.create_collection(
                collection_name=name,
                vectors_config=VectorParams(size=self.vector_size, distance=Distance.COSINE),
            )
            self.client.create_payload_index(
                collection_name=name,
                field_name="hash",
                field_schema="keyword",
            )
        self._known_collections.add(name)
        return name

    def stale_collections(self) -> list[tuple[str, int]]:
        """Returns (project_id, existing_vector_size) for collections whose
        vector size doesn't match the engine's current output. Used by the
        renderer's /system/info to surface a "Reanalyze your library" CTA
        without erroring on next ingest."""
        out: list[tuple[str, int]] = []
        try:
            collections = self.client.get_collections().collections
        except Exception:
            return out
        for c in collections:
            name = c.name
            if not name.startswith("images__"):
                continue
            try:
                info = self.client.get_collection(name)
                existing = int(info.config.params.vectors.size)  # type: ignore[union-attr]
            except Exception:
                continue
            if existing != self.vector_size:
                project_id = name[len("images__"):]
                out.append((project_id, existing))
        return out



    def upsert(
        self,
        project_id: str,
        image_hash: str,
        vector: list[float],
        extra_payload: dict | None = None,
    ) -> None:
        name = self._ensure_collection(project_id)
        payload = {"project_id": project_id, "hash": image_hash}
        if extra_payload:
            payload.update(extra_payload)
        self.client.upsert(
            collection_name=name,
            points=[PointStruct(id=hash_to_int_id(image_hash), vector=vector, payload=payload)],
        )

    def delete(self, project_id: str, image_hashes: Iterable[str]) -> None:
        name = self._ensure_collection(project_id)
        ids = [hash_to_int_id(h) for h in image_hashes]
        if not ids:
            return
        self.client.delete(collection_name=name, points_selector=ids)

    def search(
        self,
        project_id: str,
        query_vector: list[float],
        limit: int = 20,
        exclude_hashes: Iterable[str] = (),
    ) -> list[tuple[str, float]]:
        name = self._ensure_collection(project_id)
        excluded = set(exclude_hashes)
        # Over-fetch a little so we can drop excluded points and still hit `limit`.
        raw = self.client.query_points(
            collection_name=name,
            query=query_vector,
            limit=limit + len(excluded),
            with_payload=True,
        ).points
        out: list[tuple[str, float]] = []
        for p in raw:
            payload = p.payload or {}
            h = payload.get("hash")
            if not isinstance(h, str) or h in excluded:
                continue
            out.append((h, float(p.score)))
            if len(out) >= limit:
                break
        return out

    def has(self, project_id: str, image_hash: str) -> bool:
        name = self._ensure_collection(project_id)
        result = self.client.scroll(
            collection_name=name,
            scroll_filter=Filter(
                must=[FieldCondition(key="hash", match=MatchValue(value=image_hash))],
            ),
            limit=1,
            with_payload=False,
            with_vectors=False,
        )
        return len(result[0]) > 0

    def all_vectors(self, project_id: str) -> list[tuple[str, list[float]]]:
        """Yield every (image_hash, vector) pair in the project. Used to feed
        clustering + 2D layout for the Graph view."""
        name = self._ensure_collection(project_id)
        return self._scroll_all(name)

    def all_project_ids(self) -> list[str]:
        """List project ids that have a Qdrant collection. Used by the global
        text-search router to dispatch one cosine query per project."""
        out: list[str] = []
        try:
            collections = self.client.get_collections().collections
        except Exception:
            return out
        for c in collections:
            name = c.name
            if not name.startswith("images__"):
                continue
            out.append(name[len("images__"):])
        return out

    def all_vectors_global(self) -> list[tuple[str, str, list[float]]]:
        """Union every per-project collection. Returns (project_id, hash, vector)
        triples for the global graph view across all projects."""
        out: list[tuple[str, str, list[float]]] = []
        # Enumerate via Qdrant rather than the local cache so we pick up
        # collections that were created in a previous process.
        try:
            collections = self.client.get_collections().collections
        except Exception:
            return out
        for c in collections:
            name = c.name
            if not name.startswith("images__"):
                continue
            out.extend(self._scroll_all_with_project(name))
        return out

    def _scroll_all(self, name: str) -> list[tuple[str, list[float]]]:
        out: list[tuple[str, list[float]]] = []
        offset = None
        while True:
            points, next_offset = self.client.scroll(
                collection_name=name,
                limit=512,
                offset=offset,
                with_payload=True,
                with_vectors=True,
            )
            for p in points:
                payload = p.payload or {}
                h = payload.get("hash")
                if not isinstance(h, str):
                    continue
                vec = p.vector
                if isinstance(vec, dict):
                    vec = next(iter(vec.values()))
                if vec is None:
                    continue
                out.append((h, list(vec)))
            if next_offset is None:
                break
            offset = next_offset
        return out

    def _scroll_all_with_project(self, name: str) -> list[tuple[str, str, list[float]]]:
        out: list[tuple[str, str, list[float]]] = []
        offset = None
        while True:
            points, next_offset = self.client.scroll(
                collection_name=name,
                limit=512,
                offset=offset,
                with_payload=True,
                with_vectors=True,
            )
            for p in points:
                payload = p.payload or {}
                h = payload.get("hash")
                pid = payload.get("project_id")
                if not isinstance(h, str) or not isinstance(pid, str):
                    continue
                vec = p.vector
                if isinstance(vec, dict):
                    vec = next(iter(vec.values()))
                if vec is None:
                    continue
                out.append((pid, h, list(vec)))
            if next_offset is None:
                break
            offset = next_offset
        return out


def hash_to_int_id(image_hash: str) -> int:
    """Qdrant point IDs must be int or UUID. Take the first 16 hex chars of the
    sha256 and convert to int — collisions are vanishingly unlikely at our scale."""
    return int(image_hash[:16], 16)
