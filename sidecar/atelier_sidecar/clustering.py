"""HDBSCAN-based clustering + 2D layout from CLIP embeddings.

Clusters are computed lazily on user request (not maintained eagerly during
ingest). The pipeline:

1. Pull all embeddings for the active project from Qdrant.
2. Run HDBSCAN with the defaults from PRODUCT_SPEC.md (min_cluster_size=5,
   min_samples=3). Outliers (cluster label = -1) become unclustered.
3. For each cluster: compute the centroid, list the N images closest to it
   (representatives), and aggregate the most common concepts across the
   cluster.
4. Auto-generate a cluster name from the top concepts.

Layout: PCA projection of the embeddings to 2D for initial node positions.
Cheap, deterministic, runs in milliseconds. The renderer's force-directed
simulation refines the positions afterward.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from typing import Iterable

import numpy as np
from sklearn.cluster import HDBSCAN
from sklearn.decomposition import PCA

from .schemas import Concept


@dataclass
class ClusterMembership:
    cluster_id: int                # HDBSCAN label; -1 = noise/outlier
    confidence: float              # HDBSCAN's per-point probability (0..1)


@dataclass
class ImagePlacement:
    image_hash: str
    x: float
    y: float
    cluster_id: int
    confidence: float


@dataclass
class ClusterSummary:
    id: int                        # HDBSCAN label
    image_hashes: list[str]        # all images in this cluster
    representative_hashes: list[str]  # closest-to-centroid first, length<=N
    centroid: np.ndarray           # original-space centroid (shape: [dim])
    centroid_2d: tuple[float, float]
    auto_name: str
    dominant_concepts: list[Concept]


def cluster_and_layout(
    items: list[tuple[str, list[float]]],
    *,
    concepts_by_hash: dict[str, list[Concept]],
    min_cluster_size: int = 5,
    min_samples: int = 3,
    representatives_per_cluster: int = 6,
    max_concepts_per_cluster: int = 5,
) -> tuple[list[ImagePlacement], list[ClusterSummary]]:
    """Run HDBSCAN + PCA on the given (hash, embedding) pairs.

    Embeddings are L2-normalized CLIP vectors; cosine similarity == dot product.
    Returns:
      - placements: per-image 2D position + cluster assignment.
      - summaries: per-cluster centroid, representatives, name, concepts.
    """
    if not items:
        return [], []

    hashes = [h for h, _ in items]
    matrix = np.array([v for _, v in items], dtype=np.float32)

    # Cluster — only meaningful with >= min_cluster_size points; otherwise everyone is noise.
    # The PRODUCT_SPEC default is 5; relax to 3 for small projects so even 20-30
    # diverse images form some clusters instead of everything being noise.
    if len(items) >= 3:
        if len(items) < 50:
            actual_min = 3
            actual_samples = 2
        else:
            actual_min = min_cluster_size
            actual_samples = min_samples
        clusterer = HDBSCAN(
            min_cluster_size=actual_min,
            min_samples=actual_samples,
            metric="euclidean",  # ok because vectors are unit-norm
        )
        labels = clusterer.fit_predict(matrix)
        confidences = getattr(clusterer, "probabilities_", np.ones(len(items), dtype=np.float32))
    else:
        labels = np.full(len(items), -1, dtype=np.int32)
        confidences = np.ones(len(items), dtype=np.float32)

    # Layout — PCA to 2D. For < 3 images PCA is degenerate, lay out on a line.
    if len(items) >= 3:
        positions = PCA(n_components=2, random_state=0).fit_transform(matrix)
    elif len(items) == 2:
        positions = np.array([[0.0, 0.0], [1.0, 0.0]], dtype=np.float32)
    else:
        positions = np.array([[0.0, 0.0]], dtype=np.float32)

    # Normalize positions so the renderer can rescale to its viewport without surprises.
    positions = _normalize_positions(positions)

    placements: list[ImagePlacement] = []
    for i, h in enumerate(hashes):
        placements.append(
            ImagePlacement(
                image_hash=h,
                x=float(positions[i, 0]),
                y=float(positions[i, 1]),
                cluster_id=int(labels[i]),
                confidence=float(confidences[i]),
            ),
        )

    summaries = _summarize_clusters(
        hashes=hashes,
        matrix=matrix,
        positions=positions,
        labels=labels,
        concepts_by_hash=concepts_by_hash,
        representatives_per_cluster=representatives_per_cluster,
        max_concepts_per_cluster=max_concepts_per_cluster,
    )
    return placements, summaries


def _normalize_positions(positions: np.ndarray) -> np.ndarray:
    """Center on origin and scale longest axis to [-1, 1]."""
    if positions.size == 0:
        return positions
    centered = positions - positions.mean(axis=0, keepdims=True)
    span = np.max(np.abs(centered))
    if span > 0:
        centered = centered / span
    return centered


def _summarize_clusters(
    *,
    hashes: list[str],
    matrix: np.ndarray,
    positions: np.ndarray,
    labels: np.ndarray,
    concepts_by_hash: dict[str, list[Concept]],
    representatives_per_cluster: int,
    max_concepts_per_cluster: int,
) -> list[ClusterSummary]:
    summaries: list[ClusterSummary] = []
    unique_labels = sorted({int(l) for l in labels if int(l) != -1})
    for cluster_id in unique_labels:
        mask = labels == cluster_id
        cluster_hashes = [h for h, m in zip(hashes, mask) if m]
        cluster_vectors = matrix[mask]
        cluster_positions = positions[mask]

        centroid = cluster_vectors.mean(axis=0)
        centroid_2d = (
            float(cluster_positions[:, 0].mean()),
            float(cluster_positions[:, 1].mean()),
        )

        # Sort by distance to centroid; closer first.
        distances = np.linalg.norm(cluster_vectors - centroid, axis=1)
        order = np.argsort(distances)
        representatives = [cluster_hashes[i] for i in order[:representatives_per_cluster]]

        # Concept aggregation — count term occurrences across the cluster.
        concept_counter: Counter[tuple[str, str]] = Counter()
        for h in cluster_hashes:
            for c in concepts_by_hash.get(h, []):
                concept_counter[(c.term, c.kind)] += 1
        dominant_pairs = concept_counter.most_common(max_concepts_per_cluster)
        dominant_concepts = [Concept(term=t, kind=k) for (t, k), _ in dominant_pairs]

        auto_name = _auto_name(dominant_concepts)

        summaries.append(
            ClusterSummary(
                id=cluster_id,
                image_hashes=cluster_hashes,
                representative_hashes=representatives,
                centroid=centroid,
                centroid_2d=centroid_2d,
                auto_name=auto_name,
                dominant_concepts=dominant_concepts,
            ),
        )
    return summaries


def _auto_name(dominant: list[Concept]) -> str:
    """Compose a readable cluster name from structured concept kinds.

    v2 prioritises subject + style + lighting in that order — those read like
    real prompt fragments ("editorial portraits, low-key lighting") rather
    than the v1 noun-phrase soup ("depth, composition, sense"). Falls back to
    legacy noun phrases for clusters whose images haven't been re-analyzed
    yet, so back-compat is preserved.
    """
    if not dominant:
        return "Untitled cluster"

    subjects = [c.term for c in dominant if c.kind == "subject"]
    styles = [c.term for c in dominant if c.kind == "style"]
    lighting = [c.term for c in dominant if c.kind == "lighting"]
    moods = [c.term for c in dominant if c.kind == "mood"]

    parts: list[str] = []
    if subjects:
        parts.append(subjects[0])
    if styles:
        parts.append(styles[0])
    if not subjects and not styles:
        # No structured data yet (v1 row) — fall back to top noun phrases.
        return ", ".join(c.term for c in dominant[:3])
    if lighting and len(parts) < 3:
        parts.append(lighting[0])
    elif moods and len(parts) < 3:
        parts.append(moods[0])
    return ", ".join(parts)
