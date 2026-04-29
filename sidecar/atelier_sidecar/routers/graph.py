from __future__ import annotations

import asyncio
import json
import sqlite3
from collections import defaultdict
from pathlib import Path

import numpy as np
from fastapi import APIRouter, HTTPException, Request

from ..clustering import cluster_and_layout
from ..schemas import (
    Concept,
    GraphCluster,
    GraphEdge,
    GraphLayoutResponse,
    GraphNode,
    RecomputeRequest,
)

router = APIRouter(prefix="/graph")


@router.post(
    "/layout",
    response_model=GraphLayoutResponse,
    response_model_by_alias=True,
)
async def layout(req: RecomputeRequest, request: Request) -> GraphLayoutResponse:
    store = getattr(request.app.state, "store", None)
    if store is None:
        raise HTTPException(503, detail="vector store not initialized")

    db_path = getattr(request.app.state, "atelier_db_path", None)
    is_global = req.scope == "all"

    if is_global:
        triples = store.all_vectors_global()
        items = [(h, v) for (_pid, h, v) in triples]
        project_by_hash = {h: pid for (pid, h, _v) in triples}
        concepts_by_hash = await asyncio.to_thread(
            _load_concepts_global, db_path,
        ) if db_path else {}
    else:
        items = store.all_vectors(req.project_id)
        project_by_hash = {h: req.project_id for (h, _v) in items}
        concepts_by_hash = await asyncio.to_thread(
            _load_concepts, db_path, req.project_id,
        ) if db_path else {}

    placements, summaries = await asyncio.to_thread(
        cluster_and_layout, items, concepts_by_hash=concepts_by_hash,
    )

    nodes = [
        GraphNode(
            image_hash=p.image_hash,
            x=p.x,
            y=p.y,
            cluster_id=p.cluster_id,
            confidence=p.confidence,
            project_id=project_by_hash.get(p.image_hash) if is_global else None,
        )
        for p in placements
    ]

    edges = await asyncio.to_thread(
        _compute_edges,
        items,
        req.edge_neighbors,
        req.edge_min_score,
    )

    clusters = [
        GraphCluster(
            cluster_id=s.id,
            name=s.auto_name,
            image_hashes=s.image_hashes,
            representative_hashes=s.representative_hashes,
            dominant_concepts=s.dominant_concepts,
            centroid=s.centroid_2d,
        )
        for s in summaries
    ]

    return GraphLayoutResponse(
        project_id="all" if is_global else req.project_id,
        scope="all" if is_global else "project",
        nodes=nodes,
        edges=edges,
        clusters=clusters,
    )


def _compute_edges(
    items: list[tuple[str, list[float]]],
    neighbors: int,
    min_score: float,
) -> list[GraphEdge]:
    """Top-K nearest neighbors per image (above similarity threshold).
    Cosine similarity computed via dot product on the unit-norm CLIP vectors.
    Edges are deduplicated (a→b and b→a kept once). """
    if len(items) < 2:
        return []
    hashes = [h for h, _ in items]
    matrix = np.array([v for _, v in items], dtype=np.float32)
    # Already normalized at CLIP step, but renormalize defensively.
    norms = np.linalg.norm(matrix, axis=1, keepdims=True) + 1e-9
    matrix = matrix / norms

    sims = matrix @ matrix.T  # [N, N]
    np.fill_diagonal(sims, -1.0)  # exclude self

    edges: dict[tuple[str, str], float] = {}
    k = min(neighbors, len(items) - 1)
    for i in range(len(items)):
        # top-k indices for row i
        top = np.argpartition(-sims[i], k)[:k]
        for j in top:
            score = float(sims[i, j])
            if score < min_score:
                continue
            a, b = hashes[i], hashes[int(j)]
            key = (a, b) if a < b else (b, a)
            existing = edges.get(key)
            if existing is None or score > existing:
                edges[key] = score
    return [GraphEdge(source_hash=a, target_hash=b, score=s) for (a, b), s in edges.items()]


def _load_concepts(db_path: str, project_id: str) -> dict[str, list[Concept]]:
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(
            "SELECT hash, concepts FROM images WHERE project_id = ? AND concepts IS NOT NULL",
            (project_id,),
        ).fetchall()
    finally:
        conn.close()
    return _rows_to_concepts(rows)


def _load_concepts_global(db_path: str) -> dict[str, list[Concept]]:
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(
            "SELECT hash, concepts FROM images WHERE concepts IS NOT NULL",
        ).fetchall()
    finally:
        conn.close()
    return _rows_to_concepts(rows)


def _rows_to_concepts(rows) -> dict[str, list[Concept]]:
    out: dict[str, list[Concept]] = {}
    for h, raw in rows:
        try:
            parsed = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            continue
        out[h] = [
            Concept(term=str(c.get("term", "")), kind=c.get("kind", "object"))
            for c in parsed
            if isinstance(c, dict) and c.get("term")
        ]
    return out
