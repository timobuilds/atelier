"""Deterministic mock descriptions and concepts for Phase 1 ingest stubs.

Replaced in Phase 3 by real Moondream + spaCy output. The mock is keyed by
image content hash so the same image always gets the same description across
restarts — the UI can be built and dogfooded against stable data.
"""
from __future__ import annotations

from .schemas import Concept

_DESCRIPTIONS: list[tuple[str, list[Concept]]] = [
    (
        "A minimalist Scandinavian living room with warm wood floors, neutral linen sofa, "
        "and soft afternoon light through sheer curtains.",
        [
            Concept(term="warm wood", kind="phrase"),
            Concept(term="linen sofa", kind="object"),
            Concept(term="natural light", kind="phrase"),
            Concept(term="minimalist", kind="adjective"),
            Concept(term="scandinavian", kind="adjective"),
        ],
    ),
    (
        "A close-up of textured ceramic glazed in earthy tones, hand-thrown imperfections "
        "catching the side light.",
        [
            Concept(term="ceramic", kind="object"),
            Concept(term="earthy tones", kind="phrase"),
            Concept(term="textured", kind="adjective"),
            Concept(term="hand-thrown", kind="adjective"),
            Concept(term="side light", kind="phrase"),
        ],
    ),
    (
        "An overhead workspace shot: walnut desk, brass lamp, leather notebook, fresh "
        "espresso in a stoneware cup.",
        [
            Concept(term="walnut desk", kind="phrase"),
            Concept(term="brass lamp", kind="object"),
            Concept(term="leather notebook", kind="object"),
            Concept(term="overhead", kind="adjective"),
            Concept(term="stoneware", kind="adjective"),
        ],
    ),
    (
        "A foggy coastal cliff at dawn, pale rocks emerging through a thinning marine "
        "layer, muted greys and soft blues.",
        [
            Concept(term="coastal cliff", kind="phrase"),
            Concept(term="fog", kind="object"),
            Concept(term="marine layer", kind="phrase"),
            Concept(term="muted", kind="adjective"),
            Concept(term="dawn", kind="object"),
        ],
    ),
    (
        "A brutalist concrete staircase, raked light from a high clerestory carving "
        "geometric shadows down each step.",
        [
            Concept(term="concrete", kind="object"),
            Concept(term="staircase", kind="object"),
            Concept(term="raked light", kind="phrase"),
            Concept(term="brutalist", kind="adjective"),
            Concept(term="geometric shadows", kind="phrase"),
        ],
    ),
    (
        "A stack of well-worn books beside a window, cracked spines and faded cloth "
        "covers, dust visible in a single beam of sun.",
        [
            Concept(term="books", kind="object"),
            Concept(term="cloth covers", kind="phrase"),
            Concept(term="sun beam", kind="phrase"),
            Concept(term="worn", kind="adjective"),
            Concept(term="dusty", kind="adjective"),
        ],
    ),
    (
        "Macro shot of folded silk in deep bottle green, the catchlight tracing each "
        "ridge of the fabric.",
        [
            Concept(term="silk", kind="object"),
            Concept(term="bottle green", kind="phrase"),
            Concept(term="folded fabric", kind="phrase"),
            Concept(term="macro", kind="adjective"),
            Concept(term="catchlight", kind="object"),
        ],
    ),
    (
        "A studio still life: tilted enamel pitcher pouring water onto a slate plate, "
        "single flag of motion frozen mid-air.",
        [
            Concept(term="enamel pitcher", kind="phrase"),
            Concept(term="slate plate", kind="phrase"),
            Concept(term="water motion", kind="phrase"),
            Concept(term="still life", kind="phrase"),
            Concept(term="studio", kind="adjective"),
        ],
    ),
    (
        "A neon-lit alley after rain, reflections of magenta and cyan signage rippling "
        "across wet asphalt.",
        [
            Concept(term="neon signage", kind="phrase"),
            Concept(term="wet asphalt", kind="phrase"),
            Concept(term="alley", kind="object"),
            Concept(term="magenta", kind="adjective"),
            Concept(term="cyan", kind="adjective"),
        ],
    ),
    (
        "A weathered wooden door painted faded ocean blue, brass hardware tarnished, "
        "a single climbing vine framing the upper-right.",
        [
            Concept(term="wooden door", kind="phrase"),
            Concept(term="ocean blue", kind="phrase"),
            Concept(term="brass hardware", kind="phrase"),
            Concept(term="weathered", kind="adjective"),
            Concept(term="climbing vine", kind="phrase"),
        ],
    ),
]


def mock_for_hash(image_hash: str) -> tuple[str, list[Concept]]:
    """Stable mock: same hash → same description and concepts."""
    if not image_hash:
        index = 0
    else:
        index = int(image_hash[:8], 16) % len(_DESCRIPTIONS)
    return _DESCRIPTIONS[index]
