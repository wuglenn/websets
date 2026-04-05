"""Shared configuration for the Websets backend pipeline."""

from __future__ import annotations

import logging
import os

from dotenv import load_dotenv

load_dotenv(override=True)

# ── Model families ─────────────────────────────────────────────────────────────

MODEL_FAMILIES: dict[str, dict[str, str]] = {
    "claude": {
        "primary": "anthropic/claude-sonnet-4-6",
        "sub": "anthropic/claude-haiku-4-5-20251001",
        "helper": "anthropic/claude-haiku-4-5-20251001",
    },
    "gpt": {
        "primary": "openai/gpt-5.4-nano",
        "sub": "openai/gpt-5.4-nano",
        "helper": "openai/gpt-5.4-nano",
    },
}

DEFAULT_MODEL_FAMILY = "gpt"

# ── Pipeline constants ─────────────────────────────────────────────────────────

DEFAULT_RESULT_COUNT = 10
MAX_RESULT_COUNT = 50
VERIFIER_CONCURRENCY = 3
ENRICHER_CONCURRENCY = 3
MAX_PROPOSAL_ROUNDS = 8
MAX_PARALLEL_SEARCHES = 6   # cap for parallel search queries per batch

# ── Logging ───────────────────────────────────────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("websets")


# ── Helpers ───────────────────────────────────────────────────────────────────

def require_env(name: str) -> str:
    """Read a required environment variable with a clear failure path."""
    return os.environ[name]


def get_env(name: str, default: str = "") -> str:
    """Read an optional environment variable."""
    return os.environ.get(name, default)


def get_env_float(name: str, default: float) -> float:
    """Read an optional float environment variable."""
    try:
        return float(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


# Default list prices, overridable via env when providers change pricing.
EXA_SEARCH_COST_USD = get_env_float("EXA_SEARCH_COST_USD", 0.007)
EXA_CONTENTS_COST_USD = get_env_float("EXA_CONTENTS_COST_USD", 0.001)
BRAVE_SEARCH_COST_USD = get_env_float("BRAVE_SEARCH_COST_USD", 0.005)
