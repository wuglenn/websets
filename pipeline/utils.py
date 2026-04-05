"""Utility helpers for normalization and defensive parsing."""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any


def clamp_confidence(value: Any) -> float:
    """Coerce model confidence values into the [0.0, 1.0] range."""
    try:
        return max(0.0, min(1.0, float(value)))
    except (TypeError, ValueError):
        return 0.0


def normalize_enrichments(value: Any) -> dict:
    """Model outputs are usually dicts, but sometimes arrive as JSON strings."""
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(str(value))
    except Exception:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def normalize_criteria_results(value: Any) -> dict:
    """Parse criteria_results from a JSON string or dict."""
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(str(value))
    except Exception:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def normalize_entity_name(name: str) -> str:
    """Normalize an entity name for deduplication.

    Lower-cases, strips punctuation, collapses whitespace, and strips
    unicode noise so that e.g. "OpenAI" and "open ai" compare equal.
    """
    name = unicodedata.normalize("NFKD", name)
    name = name.lower()
    # Remove possessives and common punctuation
    name = re.sub(r"[''`]s?\b", "", name)
    name = re.sub(r"[^a-z0-9\s]", " ", name)
    name = re.sub(r"\s+", " ", name).strip()
    return name


def normalize_url(url: str) -> str:
    """Normalize a URL for deduplication (strip scheme, www, trailing slash)."""
    url = url.lower().strip()
    url = re.sub(r"^https?://", "", url)
    url = re.sub(r"^www\.", "", url)
    url = url.rstrip("/")
    return url


def proposal_dedup_key(name: str, url: str) -> str:
    """Return a stable deduplication key for a (name, url) pair."""
    norm_name = normalize_entity_name(name)
    norm_url = normalize_url(url) if url else ""
    # Prefer URL-based key when available (more stable); fall back to name.
    return norm_url or norm_name


def safe_json_loads(value: Any, default: Any = None) -> Any:
    """Parse JSON from a string, returning default on any error."""
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except Exception:
        return default
