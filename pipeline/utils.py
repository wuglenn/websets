"""Utility helpers for normalization and defensive parsing."""

from __future__ import annotations

import json
import re
import unicodedata
from urllib.parse import urlparse
from typing import Any


def clamp_confidence(value: Any) -> float:
    """Coerce model confidence values into the [0.0, 1.0] range."""
    try:
        return max(0.0, min(1.0, float(value)))
    except (TypeError, ValueError):
        return 0.0


def normalize_enrichments(value: Any) -> dict:
    """Normalize enrichment outputs into {field: {value, articles}} form."""
    if isinstance(value, dict):
        parsed = value
    else:
        try:
            parsed = json.loads(str(value))
        except Exception:
            return {}

    if not isinstance(parsed, dict):
        return {}

    normalized: dict[str, dict[str, Any]] = {}
    for key, raw in parsed.items():
        normalized[str(key)] = normalize_enrichment_entry(raw)
    return normalized


def normalize_article_refs(value: Any) -> list[dict[str, str]]:
    """Normalize article refs into a deduplicated list of {url, title} dicts."""
    candidates: list[Any]
    if isinstance(value, list):
        candidates = value
    elif isinstance(value, dict):
        candidates = [value]
    else:
        candidates = []

    articles: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()

    for raw in candidates:
        if not isinstance(raw, dict):
            continue
        url = str(raw.get("url") or raw.get("source_url") or "").strip()
        title = str(raw.get("title") or raw.get("source_title") or "").strip()
        if not url and not title:
            continue
        key = (url, title)
        if key in seen:
            continue
        seen.add(key)
        articles.append({"url": url, "title": title})
    return articles


def normalize_enrichment_entry(value: Any) -> dict[str, Any]:
    """Normalize one enrichment entry into {value, articles}."""
    if isinstance(value, dict):
        raw_value = value.get("value")
        articles = normalize_article_refs(
            value.get("articles")
            or value.get("evidence_articles")
            or (
                [{
                    "url": value.get("source_url", ""),
                    "title": value.get("source_title", ""),
                }]
                if value.get("source_url") or value.get("source_title")
                else []
            )
        )
        return {
            "value": None if raw_value is None else str(raw_value),
            "articles": articles,
        }

    if value is None:
        return {"value": None, "articles": []}

    return {"value": str(value), "articles": []}


def normalize_criterion_result_entry(value: Any) -> dict[str, Any]:
    """Normalize one criterion result entry into a stable dict."""
    if not isinstance(value, dict):
        return {}

    articles = normalize_article_refs(
        value.get("articles")
        or value.get("evidence_articles")
        or (
            [{
                "url": value.get("source_url", ""),
                "title": value.get("source_title", ""),
            }]
            if value.get("source_url") or value.get("source_title")
            else []
        )
    )
    return {
        "verdict": str(value.get("verdict", "") or ""),
        "confidence": clamp_confidence(value.get("confidence")),
        "reasoning": str(value.get("reasoning", "") or ""),
        "articles": articles,
    }


def normalize_criteria_results(value: Any) -> dict:
    """Parse criteria_results into {criterion: {verdict, confidence, reasoning, articles}}."""
    if isinstance(value, dict):
        parsed = value
    else:
        try:
            parsed = json.loads(str(value))
        except Exception:
            return {}

    if not isinstance(parsed, dict):
        return {}

    normalized: dict[str, dict[str, Any]] = {}
    for key, raw in parsed.items():
        normalized[str(key)] = normalize_criterion_result_entry(raw)
    return normalized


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
    """Normalize a URL for deduplication."""
    raw = url.strip()
    if not raw:
        return ""

    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    host = (parsed.netloc or parsed.path).lower().strip()
    path = parsed.path if parsed.netloc else ""

    host = re.sub(r"^www\.", "", host)
    path = path.rstrip("/")
    if path in ("", "/"):
        return host
    return f"{host}{path}"


def normalize_hostname(url: str) -> str:
    """Return a normalized hostname for a URL, without path/query/fragment."""
    raw = url.strip()
    if not raw:
        return ""

    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    host = (parsed.netloc or parsed.path).lower().strip()
    host = re.sub(r"^www\.", "", host)
    return host.split("/")[0]


def is_homepage_like_url(url: str) -> bool:
    """Heuristic: true when a URL looks like an entity homepage/root URL."""
    raw = url.strip()
    if not raw:
        return False

    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    if parsed.query or parsed.fragment:
        return False

    path = parsed.path.strip("/")
    if not path:
        return True

    segments = [segment for segment in path.split("/") if segment]
    return len(segments) <= 1 and segments[0].lower() in {
        "about",
        "company",
        "home",
        "index",
        "profile",
    }


def proposal_dedup_keys(name: str, url: str) -> set[str]:
    """Return a set of deduplication keys for a proposal candidate."""
    keys: set[str] = set()

    norm_name = normalize_entity_name(name)
    if norm_name:
        keys.add(f"name:{norm_name}")

    norm_url = normalize_url(url) if url else ""
    if norm_url:
        keys.add(f"url:{norm_url}")

    hostname = normalize_hostname(url) if url else ""
    if hostname and is_homepage_like_url(url):
        keys.add(f"host:{hostname}")

    return keys


def proposal_dedup_key(name: str, url: str) -> str:
    """Return a stable deduplication key for a (name, url) pair."""
    keys = proposal_dedup_keys(name, url)
    return sorted(keys)[0] if keys else ""


def safe_json_loads(value: Any, default: Any = None) -> Any:
    """Parse JSON from a string, returning default on any error."""
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except Exception:
        return default
