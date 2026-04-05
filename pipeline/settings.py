"""Shared configuration for the Websets backend pipeline."""

import logging
import os

from dotenv import load_dotenv

load_dotenv(override=True)

PRIMARY_MODEL = "anthropic/claude-sonnet-4-6"
SUB_MODEL = "anthropic/claude-haiku-4-5-20251001"
DEFAULT_RESULT_COUNT = 10
MAX_RESULT_COUNT = 50
RLM_CONCURRENCY = 4

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("websets")


def require_env(name: str) -> str:
    """Read a required environment variable with a clear failure path."""

    return os.environ[name]
