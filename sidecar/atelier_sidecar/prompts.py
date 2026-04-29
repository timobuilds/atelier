"""Templated prompt suggestion from cluster concepts.

Phase 5 ships a deliberately simple, deterministic templater (no LLM call).
The goal isn't elegance — it's giving the user 2-3 reasonable starting points
they can edit. Per DECISIONS.md, an LLM-based variant is a v0.2 candidate if
the templater proves limiting in dogfooding.
"""
from __future__ import annotations

from .schemas import Concept

OBJECT_KINDS = {"object", "phrase"}
ADJ_KINDS = {"adjective"}


def suggest_from_concepts(concepts: list[Concept], n: int = 3) -> list[str]:
    """Compose 2-3 starter prompts from a cluster's dominant concepts.

    Picks a handful of objects/phrases and adjectives; weaves them into three
    templates that vary in tone (declarative, scenic, descriptive).
    """
    if not concepts:
        return []

    objects = [c.term for c in concepts if c.kind in OBJECT_KINDS]
    adjectives = [c.term for c in concepts if c.kind in ADJ_KINDS]

    # Fallbacks if the kinds are skewed.
    if not objects and adjectives:
        objects = adjectives[:1]
    if not adjectives:
        adjectives = ["natural", "soft"]

    a = _pick(objects, 0)
    b = _pick(objects, 1, fallback=a)
    c = _pick(objects, 2, fallback=b)
    adj1 = _pick(adjectives, 0)
    adj2 = _pick(adjectives, 1, fallback=adj1)

    candidates: list[str] = []

    candidates.append(f"{a} and {b}, {adj1} {adj2}")

    if c and c != b:
        candidates.append(f"A scene with {a}, featuring {b} and {c}")
    else:
        candidates.append(f"A scene with {a}, featuring {b}")

    candidates.append(f"{adj1} {a} in {b}")

    seen: set[str] = set()
    deduped: list[str] = []
    for prompt in candidates:
        normalized = prompt.lower()
        if normalized in seen:
            continue
        seen.add(normalized)
        deduped.append(_capitalize_first(prompt))
        if len(deduped) >= n:
            break
    return deduped


def _pick(items: list[str], idx: int, *, fallback: str | None = None) -> str:
    if idx < len(items):
        return items[idx]
    if fallback is not None:
        return fallback
    return items[0] if items else ""


def _capitalize_first(text: str) -> str:
    return text[:1].upper() + text[1:] if text else text
