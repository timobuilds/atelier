"""Gemini 2.5 Flash vision engine — image captioning + structured concepts.

Replaces the local Qwen2-VL + spaCy pipeline. One API call per image
returns description, displayName, and concepts grouped by typed kinds
(subject / style / lighting / palette / composition / medium / mood / camera).
The structured kinds are the levers that actually move a prompt — keeping
them typed is what lets cluster naming and prompt synthesis read by role.
"""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Callable

from google import genai
from google.genai import types as genai_types
from PIL import Image

from ..schemas import Concept
from ..usage import UsageRecorder
from ._retry import is_gemini_quota_exhausted, with_rate_limit_retry


MODEL = "gemini-2.5-flash"

# Max edge length we send to Gemini. Images are billed by tile count and
# token throughput; downscaling to 1024 longest-side keeps cost predictable
# without losing detail relevant to descriptive captions.
MAX_SIDE = 1024


# Order matters: rendered into the prompt and used at parse time to group
# the response back into typed concepts.
STRUCTURED_KINDS: tuple[str, ...] = (
    "subject", "style", "lighting", "palette",
    "composition", "medium", "mood", "camera",
)


@dataclass(frozen=True)
class VisionAnalysis:
    description: str
    display_name: str | None
    concepts: list[Concept] = field(default_factory=list)


SYSTEM_INSTRUCTION = (
    "You analyze images for a visual exploration tool used by designers and "
    "creative directors. Produce concise, prompt-shaped descriptions and "
    "structured tags. Avoid speculation about specific people, places, brands, "
    "or copyrighted IP. Stick to what is visible."
)


def _user_prompt() -> str:
    return (
        "Analyze the attached image and return a JSON object with these fields:\n"
        "- displayName: 3 to 6 words, a short title for the image, no quotes or trailing punctuation\n"
        "- description: 1 to 2 sentences describing subject, materials, palette, "
        "lighting, mood, composition. Avoid speculating about identities or locations.\n"
        "- subject: list of strings naming the main subjects/objects in the image\n"
        "- style: list of strings naming aesthetic styles (e.g. 'editorial', 'cinematic', "
        "'documentary', '1990s grunge')\n"
        "- lighting: list of strings (e.g. 'golden hour', 'low-key', 'high-key', "
        "'overhead diffused', 'neon')\n"
        "- palette: list of color/palette descriptors (e.g. 'muted earth tones', "
        "'high-contrast monochrome', 'pastel pinks and blues')\n"
        "- composition: list of compositional descriptors (e.g. 'centered subject', "
        "'rule of thirds', 'symmetrical', 'shallow depth of field')\n"
        "- medium: list naming the medium (e.g. 'photograph', '35mm film', "
        "'oil painting', '3D render', 'collage')\n"
        "- mood: list of mood descriptors (e.g. 'melancholic', 'energetic', 'serene')\n"
        "- camera: list of camera/lens cues if visible (e.g. 'macro', 'wide angle', "
        "'drone shot', 'handheld')\n\n"
        "Return ONLY the JSON object — no surrounding text, no markdown fences. "
        "Each list field should have 1 to 4 short entries; omit a field's entries "
        "(empty list) if you can't tell."
    )


class GeminiVisionEngine:
    """Cloud equivalent of the v1 Moondream engine. Stateless besides the API
    client. Constructor takes the API key; `is_installed()` reports whether
    we can call out (i.e., have a key)."""

    id = "gemini-vision"
    name = "Gemini 2.5 Flash"
    kind = "vlm"

    def __init__(self, api_key: str | None, *, usage: UsageRecorder | None = None):
        self._api_key = api_key
        self._usage = usage
        # Client is created lazily so a missing key doesn't blow up startup.
        self._client: genai.Client | None = None

    def is_installed(self) -> bool:
        return bool(self._api_key)

    def is_loaded(self) -> bool:
        return self._client is not None

    def _ensure_client(self) -> genai.Client:
        if not self._api_key:
            raise RuntimeError(
                "Gemini API key not configured. Set it in Settings → API keys.",
            )
        if self._client is None:
            self._client = genai.Client(api_key=self._api_key)
        return self._client

    def _maybe_record_quota_note(self, exc: Exception, op: str) -> None:
        """When a Gemini call surfaces a daily-quota exhaustion (which the
        retry helper deliberately doesn't retry), record a one-shot note so
        the renderer can toast once instead of every Project Settings reopen
        falling silently to the templated path."""
        if self._usage is None or not is_gemini_quota_exhausted(exc):
            return
        self._usage.record_note(
            kind="quota_exhausted",
            provider="gemini",
            message=(
                f"Gemini daily quota exhausted ({op}). Falling back; results "
                "will be lower quality until the quota window resets or you "
                "upgrade your plan."
            ),
        )

    def _rate_limit_observer(self, op: str) -> Callable[[float, Exception], None]:
        """Build a callback that records a 'we're throttled, retrying' note
        so the renderer can toast it. `op` is a short label like 'analyze'
        or 'synthesize' that ends up in the toast text."""
        usage = self._usage
        if usage is None:
            return lambda _delay, _exc: None
        def cb(delay: float, _exc: Exception) -> None:
            usage.record_note(
                kind="rate_limited",
                provider="gemini",
                message=(
                    f"Gemini {op}: rate-limited, retrying in "
                    f"{int(round(delay))}s."
                ),
            )
        return cb

    async def synthesize_prompts(
        self,
        *,
        descriptions: list[str],
        project_vision: str | None,
        count: int = 3,
    ) -> list[str]:
        """Compose `count` image-generation prompts.

        When the user has a project vision, that is the *goal*: prompts must
        realize the vision (e.g. "concepts for a new motorcycle" → motorcycle
        prompts). The image descriptions are optional style/mood references
        — useful color when they share an aesthetic with the vision, ignored
        when they're unrelated (a wall of clouds and horses for a motorcycle
        project should not produce horse prompts).

        When there's no vision, fall back to "compose from shared qualities
        of the references" — the cluster-driven path used from the graph view.
        """
        if not descriptions and not (project_vision and project_vision.strip()):
            return []
        client = self._ensure_client()

        async def call() -> tuple[str, int, int]:
            return await asyncio.to_thread(
                _gemini_text_call,
                client,
                _build_synthesis_prompt(descriptions, project_vision, count),
            )

        try:
            text, input_tokens, output_tokens = await with_rate_limit_retry(
                call, on_rate_limit=self._rate_limit_observer("synthesize"),
            )
        except Exception as exc:
            self._maybe_record_quota_note(exc, "synthesize")
            raise

        if self._usage is not None:
            self._usage.record(
                provider="gemini",
                model=MODEL,
                operation="vision",
                input_tokens=input_tokens,
                output_tokens=output_tokens,
            )

        return _parse_prompt_list(text, count)

    async def analyze(self, image_path: str) -> VisionAnalysis:
        client = self._ensure_client()
        # Read + downscale on a worker thread; the API call itself is async.
        image_bytes, mime = await asyncio.to_thread(_load_and_downscale, image_path)

        async def call() -> tuple[str, int, int]:
            return await asyncio.to_thread(_gemini_call, client, image_bytes, mime)

        try:
            text, input_tokens, output_tokens = await with_rate_limit_retry(
                call, on_rate_limit=self._rate_limit_observer("analyze"),
            )
        except Exception as exc:
            self._maybe_record_quota_note(exc, "analyze")
            raise

        if self._usage is not None:
            self._usage.record(
                provider="gemini",
                model=MODEL,
                operation="vision",
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                image_count=1,
            )

        return _parse_response(text)


def _load_and_downscale(image_path: str) -> tuple[bytes, str]:
    """Open the image, downscale to MAX_SIDE longest edge, return JPEG bytes
    + MIME. Always re-encodes to JPEG to normalise across PNG/HEIC/etc."""
    img = Image.open(image_path).convert("RGB")
    w, h = img.size
    if max(w, h) > MAX_SIDE:
        scale = MAX_SIDE / max(w, h)
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    from io import BytesIO
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return buf.getvalue(), "image/jpeg"


def _build_synthesis_prompt(
    descriptions: list[str], project_vision: str | None, count: int,
) -> str:
    """Compose the user-side prompt for synthesize_prompts().

    The hierarchy is non-obvious and load-bearing for output quality:

    1. If a project vision exists, it is the SUBJECT of every prompt. The
       references are styling/mood cues only — never the subject. Without
       this framing the model treats the references as the goal and you
       get prompts about clouds and horses for a motorcycle project.

    2. If no vision, the references become the source — cluster-driven
       synthesis (used from the graph cluster panel).
    """
    has_vision = bool(project_vision and project_vision.strip())
    refs = "\n".join(f"- {d}" for d in descriptions[:8])

    common_format = (
        "Each prompt: a comma-separated list of subject + style + lighting + "
        "composition cues, the way an artist briefs a generator. 12 to 30 words. "
        "Avoid hedge phrases ('an image of', 'a photograph that shows'). "
        "Avoid named people, brands, places, or IP. "
        f"Return ONLY a JSON array of strings, exactly {count} entries, no "
        "markdown, no commentary."
    )

    if has_vision:
        ref_block = (
            f"\n\nReferences the user has gathered (use these for aesthetic "
            "cues — palette, lighting, mood, materials. They are NOT the "
            "subject. If a reference's style fits the goal, borrow from it; "
            "otherwise ignore it):\n" + refs
            if descriptions
            else ""
        )
        return (
            f"The user's project goal is:\n{project_vision.strip()}\n\n"
            f"Write {count} image-generation prompts that realize this goal. "
            "The subject of every prompt must match the goal. Treat the "
            "references below as style/mood references only — borrow palette, "
            "lighting, composition, or materials when they fit, but never "
            "make a reference's subject the prompt's subject."
            f"{ref_block}\n\n{common_format}"
        )

    # No vision — synthesize from the references' shared visual qualities.
    return (
        f"Write {count} image-generation prompts that capture the shared "
        "visual qualities of these reference images. The prompts can take any "
        "subject — what matters is that they convey the same aesthetic.\n\n"
        f"References:\n{refs}\n\n{common_format}"
    )


def _parse_prompt_list(raw: str, want: int) -> list[str]:
    """Parse the JSON array.

    Try in order: (a) raw JSON, (b) markdown-fence-stripped JSON,
    (c) the first balanced `[...]` substring (handles preambles like
    'Here are 3 prompts:\\n[...]'), (d) line-by-line bullet split.
    """
    if not raw:
        return []
    text = raw.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()

    # (a) and (b)
    for candidate in (text, _extract_bracketed_json(text)):
        if candidate is None:
            continue
        try:
            data = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(data, list):
            out = [s.strip() for s in data if isinstance(s, str) and s.strip()]
            if out:
                return out[:want]

    # Last resort: split on newlines and strip bullet/numbering markers.
    # Skip pure punctuation lines like a stray `[` or `]` from a malformed
    # response that the JSON path couldn't recover.
    lines: list[str] = []
    for line in text.splitlines():
        s = line.strip().lstrip("-*0123456789. ").strip()
        # Strip surrounding JSON quoting and trailing commas.
        s = s.strip("\",")
        if s and s not in ("[", "]"):
            lines.append(s)
    return lines[:want]


def _extract_bracketed_json(text: str) -> str | None:
    """Return the first `[...]` substring with balanced brackets, or None."""
    start = text.find("[")
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(text)):
        c = text[i]
        if c == "[":
            depth += 1
        elif c == "]":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return None


def _gemini_text_call(client: genai.Client, prompt: str) -> tuple[str, int, int]:
    """Text-only Gemini Flash call (no image). Returns (raw_text, input_tokens,
    output_tokens). Used by synthesize_prompts."""
    response = client.models.generate_content(
        model=MODEL,
        contents=[prompt],
        config=genai_types.GenerateContentConfig(
            system_instruction=SYSTEM_INSTRUCTION,
            response_mime_type="application/json",
            temperature=0.7,
            max_output_tokens=600,
        ),
    )
    text = response.text or ""
    meta = getattr(response, "usage_metadata", None)
    input_tokens = getattr(meta, "prompt_token_count", 0) or 0
    output_tokens = getattr(meta, "candidates_token_count", 0) or 0
    return text, int(input_tokens), int(output_tokens)


def _gemini_call(
    client: genai.Client, image_bytes: bytes, mime: str,
) -> tuple[str, int, int]:
    """Synchronous Gemini call, run inside a thread pool. Returns
    (raw_text, input_tokens, output_tokens) so the engine can record usage
    without re-fetching the response."""
    response = client.models.generate_content(
        model=MODEL,
        contents=[
            genai_types.Part.from_bytes(data=image_bytes, mime_type=mime),
            _user_prompt(),
        ],
        config=genai_types.GenerateContentConfig(
            system_instruction=SYSTEM_INSTRUCTION,
            response_mime_type="application/json",
            temperature=0.4,
            max_output_tokens=800,
        ),
    )
    text = response.text or ""
    meta = getattr(response, "usage_metadata", None)
    input_tokens = getattr(meta, "prompt_token_count", 0) or 0
    output_tokens = getattr(meta, "candidates_token_count", 0) or 0
    return text, int(input_tokens), int(output_tokens)


def _parse_response(raw: str) -> VisionAnalysis:
    """Tolerant JSON parser. Falls back to (raw_as_description, None, []) if
    the model didn't follow the schema."""
    if not raw:
        return VisionAnalysis(description="", display_name=None, concepts=[])

    # Strip markdown code fences if the model wrapped the JSON despite asks.
    text = raw.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()

    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return VisionAnalysis(description=raw.strip(), display_name=None, concepts=[])

    if not isinstance(data, dict):
        return VisionAnalysis(description=raw.strip(), display_name=None, concepts=[])

    description = _coerce_str(data.get("description")) or ""
    display_name = _clean_title(_coerce_str(data.get("displayName")))

    concepts: list[Concept] = []
    seen: set[tuple[str, str]] = set()
    for kind in STRUCTURED_KINDS:
        for term in _coerce_list(data.get(kind)):
            t = term.strip().lower()
            if not t:
                continue
            key = (t, kind)
            if key in seen:
                continue
            seen.add(key)
            concepts.append(Concept(term=t, kind=kind))

    return VisionAnalysis(
        description=description,
        display_name=display_name,
        concepts=concepts,
    )


def _coerce_str(v: object) -> str | None:
    if isinstance(v, str):
        return v.strip() or None
    return None


def _coerce_list(v: object) -> list[str]:
    if not isinstance(v, list):
        return []
    out: list[str] = []
    for item in v:
        if isinstance(item, str):
            s = item.strip()
            if s:
                out.append(s)
    return out


def _clean_title(t: str | None) -> str | None:
    if not t:
        return None
    s = t.strip().strip('"').strip("'")
    while s and s[-1] in ".,;:!":
        s = s[:-1]
    return s.strip() or None
