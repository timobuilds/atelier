"""Retry helper for rate-limited cloud APIs.

Different providers signal rate limits differently:

- Gemini raises `genai_errors.ClientError(429)` and includes a `RetryInfo`
  detail with a `retryDelay` field.
- fal.ai and OpenAI return HTTP 429 with a `Retry-After` header (seconds or
  HTTP-date) — surfaced through `httpx.HTTPStatusError`.

The helper accepts a predicate and a delay extractor so each engine can
plug in provider-specific behavior without duplicating the backoff loop.
Defaults match Gemini for backwards compatibility.
"""
from __future__ import annotations

import asyncio
import re
from typing import Awaitable, Callable, TypeVar

import httpx
from google.genai import errors as genai_errors


T = TypeVar("T")


# Default ceiling on retry attempts. Most rate-limit windows are < 60s, so
# 5 retries with at-most ~30s sleep each is plenty before we surface the
# error to the user.
DEFAULT_MAX_ATTEMPTS = 5
DEFAULT_BACKOFF_BASE = 2.0


def _is_gemini_429(exc: Exception) -> bool:
    """True for retryable 429s (per-minute throttling) but NOT for daily-quota
    exhaustion. The free tier returns RESOURCE_EXHAUSTED with status code 429
    when the *daily* quota runs out — retrying is futile, so we surface it
    immediately and let callers fall back to a non-Gemini path."""
    if not isinstance(exc, genai_errors.ClientError) or exc.code != 429:
        return False
    if _is_daily_quota_exhausted(exc):
        return False
    return True


def _is_daily_quota_exhausted(exc: genai_errors.ClientError) -> bool:
    msg = str(exc)
    if "PerDay" in msg or "PerProjectPerModel-FreeTier" in msg:
        return True
    details = _gemini_details(exc)
    for d in details:
        violations = d.get("violations") or []
        if isinstance(violations, list):
            for v in violations:
                qid = v.get("quotaId") if isinstance(v, dict) else ""
                if isinstance(qid, str) and "PerDay" in qid:
                    return True
    return False


def is_gemini_quota_exhausted(exc: Exception) -> bool:
    """Public predicate for engines that want to detect daily-quota walls
    and surface a user-facing note before falling back."""
    return (
        isinstance(exc, genai_errors.ClientError)
        and exc.code == 429
        and _is_daily_quota_exhausted(exc)
    )


def _gemini_delay(exc: Exception) -> float | None:
    if not isinstance(exc, genai_errors.ClientError):
        return None
    return _extract_gemini_retry_delay(exc)


async def with_rate_limit_retry(
    fn: Callable[[], Awaitable[T]],
    *,
    is_rate_limited: Callable[[Exception], bool] = _is_gemini_429,
    extract_delay: Callable[[Exception], float | None] = _gemini_delay,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    backoff_base: float = DEFAULT_BACKOFF_BASE,
    on_rate_limit: Callable[[float, Exception], None] | None = None,
) -> T:
    """Run `fn`. If it raises an exception matching `is_rate_limited`, sleep
    for the duration `extract_delay` returns (or exponential backoff when
    that's None) and retry, up to `max_attempts` times. Other errors
    propagate immediately.

    `on_rate_limit(delay_seconds, exc)` fires once per detected rate-limit
    event before we sleep — engines pipe this into UsageRecorder.record_note
    so the renderer can toast the user instead of the retry loop being
    silent."""
    last_exc: Exception | None = None
    for attempt in range(max_attempts):
        try:
            return await fn()
        except Exception as exc:
            if not is_rate_limited(exc):
                raise
            last_exc = exc
            delay = extract_delay(exc) or _backoff(attempt, backoff_base)
            if on_rate_limit is not None:
                try:
                    on_rate_limit(delay, exc)
                except Exception:  # noqa: BLE001 — observer must not crash retry
                    pass
            # Slight jitter (10%) so concurrent callers don't lockstep retry.
            await asyncio.sleep(delay * (1.0 + 0.1 * (attempt % 3)))
    assert last_exc is not None
    raise last_exc


def is_http_rate_limited(exc: Exception) -> bool:
    """Predicate for `httpx.HTTPStatusError` carrying a 429 response."""
    return (
        isinstance(exc, httpx.HTTPStatusError)
        and exc.response is not None
        and exc.response.status_code == 429
    )


def http_retry_delay(exc: Exception) -> float | None:
    """Pull seconds from a 429 response's `Retry-After` header. The header is
    either an integer seconds value or an HTTP-date; we only handle seconds."""
    if not isinstance(exc, httpx.HTTPStatusError) or exc.response is None:
        return None
    header = exc.response.headers.get("retry-after")
    if not header:
        return None
    header = header.strip()
    if header.isdigit():
        return float(header)
    # Fall through; date-form Retry-After is rare for these APIs and the
    # exponential backoff fallback is reasonable.
    return None


def _extract_gemini_retry_delay(exc: genai_errors.ClientError) -> float | None:
    """Pull the `retryDelay` field (e.g. '19.5s') out of a 429 error's
    `RetryInfo` detail. Returns seconds or None if not present."""
    details = _gemini_details(exc)
    for d in details:
        if d.get("@type", "").endswith("RetryInfo"):
            raw = d.get("retryDelay")
            if isinstance(raw, str):
                m = re.match(r"^(\d+(?:\.\d+)?)s$", raw.strip())
                if m:
                    return float(m.group(1))
    # Fall back to scraping the message ("Please retry in 19.5s.").
    msg = str(exc)
    m = re.search(r"retry in (\d+(?:\.\d+)?)s", msg, re.IGNORECASE)
    if m:
        return float(m.group(1))
    return None


def _gemini_details(exc: genai_errors.ClientError) -> list[dict]:
    info = getattr(exc, "details", None) or {}
    if isinstance(info, dict):
        err = info.get("error", info)
        if isinstance(err, dict):
            details = err.get("details")
            if isinstance(details, list):
                return [d for d in details if isinstance(d, dict)]
    return []


def _backoff(attempt: int, base: float) -> float:
    # 2, 4, 8, 16, 32 seconds — max ~30s on the 5th attempt.
    return min(base ** (attempt + 1), 30.0)
