"""Records per-call cloud-API usage to SQLite.

Single writer = the sidecar process. Main never writes to `api_usage`; it
only owns the table's schema (via the migrations runner). The sidecar opens
its own connection to atelier.db and appends rows after each successful API
call.

Cost numbers are estimates — pricing changes occasionally and we don't refresh
from a remote price sheet. The `model -> rate card` table here matches the
"Pay-as-you-go" prices on Google AI Studio and fal.ai as of the v0.2 build.
"""
from __future__ import annotations

import sqlite3
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal


Operation = Literal["vision", "embed", "generate"]


@dataclass(frozen=True)
class RateCard:
    """Per-million-token pricing in USD. `image_token_estimate` is rolled
    into `input_tokens` by the Gemini SDK already, so we don't apply it
    separately — it's here for clarity."""
    input_per_million_usd: float
    output_per_million_usd: float
    image_token_estimate: int = 0


# Hard-coded rate cards. Update when providers change pricing or we add models.
RATE_CARDS: dict[str, RateCard] = {
    "gemini-2.5-flash": RateCard(
        input_per_million_usd=0.075,
        output_per_million_usd=0.30,
        image_token_estimate=1290,
    ),
    "gemini-2.5-pro": RateCard(
        input_per_million_usd=1.25,
        output_per_million_usd=5.00,
        image_token_estimate=1290,
    ),
    "gemini-embedding-001": RateCard(
        input_per_million_usd=0.025,
        output_per_million_usd=0.0,
    ),
    # fal.ai prices are flat-per-image; expressed as "per million" they're
    # noisy but consistent with our cost formula.
    "fal-flux-schnell": RateCard(
        input_per_million_usd=0.0,
        output_per_million_usd=0.0,  # see _flat_per_image_cost below
    ),
    "fal-flux-dev": RateCard(
        input_per_million_usd=0.0,
        output_per_million_usd=0.0,
    ),
    "fal-flux-pro": RateCard(
        input_per_million_usd=0.0,
        output_per_million_usd=0.0,
    ),
    "openai-gpt-image-2": RateCard(
        input_per_million_usd=0.0,
        output_per_million_usd=0.0,
    ),
}

# Flat per-image generation costs (USD). Generation providers don't bill by
# token, so we charge the per-call card here instead of via RateCard.
FLAT_PER_IMAGE_USD: dict[str, float] = {
    "fal-flux-schnell": 0.003,
    "fal-flux-dev": 0.025,
    "fal-flux-pro": 0.055,
    "openai-gpt-image-2": 0.040,
}


@dataclass(frozen=True)
class RateLimit:
    """Provider-published RPM / RPD per model. Free-tier values are the
    floor — paid plans are higher; paid override is a Settings toggle.
    `None` means no published per-minute or per-day cap."""
    rpm: int | None
    rpd: int | None
    tier: str = "free"


# Free-tier defaults. Sources: Google AI Studio docs, fal.ai dashboard.
RATE_LIMITS: dict[str, RateLimit] = {
    "gemini-2.5-flash": RateLimit(rpm=10, rpd=250),
    "gemini-2.5-pro": RateLimit(rpm=5, rpd=100),
    "gemini-embedding-001": RateLimit(rpm=100, rpd=1000),
    # fal.ai is per-image flat-fee with no public RPM cap — leave both None
    # so the renderer just shows "no limit" rather than a fake bar.
    "fal-flux-schnell": RateLimit(rpm=None, rpd=None),
    "fal-flux-dev": RateLimit(rpm=None, rpd=None),
    "fal-flux-pro": RateLimit(rpm=None, rpd=None),
    "openai-gpt-image-2": RateLimit(rpm=None, rpd=None),
}


def estimate_cost(
    model: str,
    *,
    input_tokens: int = 0,
    output_tokens: int = 0,
    image_count: int = 0,
) -> float:
    """Compute the USD cost for one API call given the token counts and model.

    Returns 0.0 for unknown models — the row is still recorded but with
    zero cost so we don't lie about spending."""
    flat = FLAT_PER_IMAGE_USD.get(model)
    if flat is not None and image_count > 0:
        return flat * image_count
    card = RATE_CARDS.get(model)
    if card is None:
        return 0.0
    cost = (input_tokens / 1_000_000.0) * card.input_per_million_usd
    cost += (output_tokens / 1_000_000.0) * card.output_per_million_usd
    return cost


class UsageRecorder:
    """Thread-safe append-only writer for the `api_usage` table.

    Holds a long-lived sqlite3 connection. Recording is fast (single INSERT,
    no joins). On schema mismatch the recorder logs a warning and degrades
    to a no-op rather than blocking the inference path."""

    def __init__(self, db_path: str | None):
        self._db_path = db_path
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None
        self._broken = False
        # In-memory ring of rate-limit / quota events surfaced by engines.
        # Read by /system/usage (renderer pushes them as toasts, dedupes by id).
        self._notes_lock = threading.Lock()
        self._notes: list[dict] = []
        self._notes_seq = 0

    def _ensure(self) -> sqlite3.Connection | None:
        if self._db_path is None or self._broken:
            return None
        if self._conn is None:
            try:
                self._conn = sqlite3.connect(
                    self._db_path,
                    check_same_thread=False,
                    isolation_level=None,  # autocommit
                )
                # WAL is already enabled by main, but set busy timeout so
                # contended writes wait briefly instead of erroring.
                self._conn.execute("PRAGMA busy_timeout = 3000")
            except sqlite3.Error as exc:
                print(f"[usage] couldn't open atelier.db: {exc}")
                self._broken = True
                return None
        return self._conn

    def record(
        self,
        *,
        provider: str,
        model: str,
        operation: Operation,
        input_tokens: int = 0,
        output_tokens: int = 0,
        image_count: int = 0,
        project_id: str | None = None,
        request_id: str | None = None,
    ) -> None:
        conn = self._ensure()
        if conn is None:
            return
        cost = estimate_cost(
            model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            image_count=image_count,
        )
        ts = datetime.now(timezone.utc).isoformat()
        try:
            with self._lock:
                conn.execute(
                    """
                    INSERT INTO api_usage
                      (ts, provider, model, operation, input_tokens,
                       output_tokens, image_count, cost_usd, project_id, request_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ts, provider, model, operation,
                        input_tokens, output_tokens, image_count, cost,
                        project_id, request_id,
                    ),
                )
        except sqlite3.Error as exc:
            print(f"[usage] insert failed: {exc}")

    # --- rate-limit notes ---

    def record_note(
        self,
        *,
        kind: str,           # "quota_exhausted" | "rate_limited" | "provider_error"
        provider: str,       # "gemini" | "fal" | "openai"
        message: str,
    ) -> None:
        """Append a transient operator-facing note. The renderer polls
        /system/usage every 15s and surfaces unseen notes as toasts."""
        with self._notes_lock:
            self._notes_seq += 1
            self._notes.append({
                "id": self._notes_seq,
                "ts": datetime.now(timezone.utc).isoformat(),
                "kind": kind,
                "provider": provider,
                "message": message,
            })
            # Keep the buffer small — these are ephemeral signals, not history.
            while len(self._notes) > 16:
                self._notes.pop(0)

    def notes(self, after_id: int | None = None) -> list[dict]:
        with self._notes_lock:
            if after_id is None:
                return list(self._notes)
            return [n for n in self._notes if n["id"] > after_id]

    def summary(self, hours: int | None = None) -> dict:
        """Return aggregate usage. `hours=None` means all-time."""
        conn = self._ensure()
        if conn is None:
            return _empty_summary()
        try:
            with self._lock:
                where, params = "", ()
                if hours is not None:
                    where = (
                        "WHERE ts >= datetime('now', ?)"
                    )
                    params = (f"-{hours} hours",)
                row = conn.execute(
                    f"""
                    SELECT
                      COALESCE(SUM(cost_usd), 0) AS total_usd,
                      COUNT(*) AS calls,
                      COALESCE(SUM(input_tokens), 0) AS input_tokens,
                      COALESCE(SUM(output_tokens), 0) AS output_tokens,
                      COALESCE(SUM(image_count), 0) AS image_count
                    FROM api_usage {where}
                    """,
                    params,
                ).fetchone()
                by_model = conn.execute(
                    f"""
                    SELECT model, COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd
                    FROM api_usage {where}
                    GROUP BY model
                    ORDER BY cost_usd DESC
                    """,
                    params,
                ).fetchall()
        except sqlite3.Error as exc:
            print(f"[usage] summary failed: {exc}")
            return _empty_summary()
        return {
            "total_usd": float(row[0] or 0.0),
            "calls": int(row[1] or 0),
            "input_tokens": int(row[2] or 0),
            "output_tokens": int(row[3] or 0),
            "image_count": int(row[4] or 0),
            "by_model": [
                {
                    "model": str(m or ""),
                    "calls": int(c or 0),
                    "cost_usd": float(cost or 0.0),
                }
                for (m, c, cost) in by_model
            ],
        }

    def rate_windows(self) -> list[dict]:
        """Per-(provider, model) RPM/RPD usage in the rolling windows.

        Always returns one row per known model in `RATE_LIMITS` (so the
        renderer has stable rows even when a model hasn't been called yet),
        plus any models that *were* called but aren't in the rate-limit table
        (e.g., a future model we haven't catalogued).
        """
        conn = self._ensure()
        if conn is None:
            return []

        try:
            with self._lock:
                # Per-model counts over the last 60s and last 24h, plus the
                # oldest-in-window timestamp so the renderer can compute the
                # exact reset second.
                rows = conn.execute(
                    """
                    SELECT
                      provider,
                      model,
                      SUM(CASE WHEN ts >= datetime('now', '-1 minute') THEN 1 ELSE 0 END) AS count_rpm,
                      MIN(CASE WHEN ts >= datetime('now', '-1 minute') THEN ts END) AS oldest_minute,
                      SUM(CASE WHEN ts >= datetime('now', '-1 day') THEN 1 ELSE 0 END) AS count_rpd,
                      MIN(CASE WHEN ts >= datetime('now', '-1 day') THEN ts END) AS oldest_day
                    FROM api_usage
                    WHERE ts >= datetime('now', '-1 day')
                    GROUP BY provider, model
                    """,
                ).fetchall()
        except sqlite3.Error as exc:
            print(f"[usage] rate_windows failed: {exc}")
            return []

        observed: dict[str, dict] = {}
        for r in rows:
            provider, model, c_rpm, oldest_min, c_rpd, oldest_day = r
            limits = RATE_LIMITS.get(model)
            observed[model] = {
                "provider": provider,
                "model": model,
                "count_rpm": int(c_rpm or 0),
                "limit_rpm": limits.rpm if limits else None,
                "oldest_in_minute": oldest_min,
                "count_rpd": int(c_rpd or 0),
                "limit_rpd": limits.rpd if limits else None,
                "oldest_in_day": oldest_day,
                "tier": limits.tier if limits else "unknown",
            }

        # Surface every catalogued model even if unused, so the panel UI
        # has stable rows the user can read at zero usage.
        for model, limits in RATE_LIMITS.items():
            if model in observed:
                continue
            observed[model] = {
                "provider": _provider_for(model),
                "model": model,
                "count_rpm": 0,
                "limit_rpm": limits.rpm,
                "oldest_in_minute": None,
                "count_rpd": 0,
                "limit_rpd": limits.rpd,
                "oldest_in_day": None,
                "tier": limits.tier,
            }
        # Stable order: most-constrained first, then catalogued unused, then unknowns.
        def _sort_key(row: dict) -> tuple:
            ratio = 0.0
            if row["limit_rpm"]:
                ratio = row["count_rpm"] / row["limit_rpm"]
            return (-ratio, row["model"])
        return sorted(observed.values(), key=_sort_key)

    def pricing(self) -> list[dict]:
        """Static rate-card snapshot for the renderer's pricing reference."""
        out: list[dict] = []
        for model, card in RATE_CARDS.items():
            row = {
                "model": model,
                "input_per_million_usd": card.input_per_million_usd,
                "output_per_million_usd": card.output_per_million_usd,
                "flat_per_image_usd": FLAT_PER_IMAGE_USD.get(model),
            }
            out.append(row)
        return out

    def recent(self, limit: int = 50) -> list[dict]:
        conn = self._ensure()
        if conn is None:
            return []
        try:
            with self._lock:
                rows = conn.execute(
                    """
                    SELECT ts, provider, model, operation, input_tokens,
                           output_tokens, image_count, cost_usd
                    FROM api_usage
                    ORDER BY id DESC
                    LIMIT ?
                    """,
                    (int(limit),),
                ).fetchall()
        except sqlite3.Error:
            return []
        return [
            {
                "ts": r[0],
                "provider": r[1],
                "model": r[2],
                "operation": r[3],
                "input_tokens": int(r[4] or 0),
                "output_tokens": int(r[5] or 0),
                "image_count": int(r[6] or 0),
                "cost_usd": float(r[7] or 0.0),
            }
            for r in rows
        ]


def _provider_for(model: str) -> str:
    """Best-effort provider derivation from the model id."""
    if model.startswith("gemini-"):
        return "gemini"
    if model.startswith("fal-"):
        return "fal"
    if model.startswith("openai-"):
        return "openai"
    return "unknown"


def _empty_summary() -> dict:
    return {
        "total_usd": 0.0,
        "calls": 0,
        "input_tokens": 0,
        "output_tokens": 0,
        "image_count": 0,
        "by_model": [],
    }
