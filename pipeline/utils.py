"""Utility helpers for normalization and defensive parsing."""

import json
from typing import Any


def clamp_confidence(value: Any) -> float:
    """Coerce model confidence values into the [0.0, 1.0] range."""

    try:
        return max(0.0, min(1.0, float(value)))
    except (TypeError, ValueError):
        return 0.0


def normalize_enrichments(value: Any) -> dict:
    """RLM outputs are usually dicts, but sometimes arrive as JSON strings."""

    if isinstance(value, dict):
        return value

    try:
        parsed = json.loads(str(value))
    except Exception:
        return {}

    return parsed if isinstance(parsed, dict) else {}
