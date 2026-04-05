"""Small data containers shared across pipeline stages."""

from dataclasses import dataclass


@dataclass(frozen=True)
class ParsedWebsetQuery:
    """Normalized query parse output used by later pipeline stages."""

    search_query: str
    criteria: str
    enrichment_fields: list[str]
