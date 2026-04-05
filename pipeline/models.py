"""Data containers shared across pipeline stages.

A Proposal is a real-world named entity being investigated (company, person, etc.).
Evidence is a single search result (url, title, snippet) — it is NOT a proposal.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Literal


@dataclass
class Evidence:
    """A single search result used as evidence for/against a proposal."""

    url: str
    title: str
    snippet: str
    source: str = ""  # "exa" | "brave" | ""


@dataclass
class Criterion:
    """A single verifiable check that a matching entity must satisfy."""

    text: str
    id: str = field(default_factory=lambda: str(uuid.uuid4())[:8])
    is_required: bool = True


@dataclass
class EnrichmentField:
    """A data field to extract from evidence for a matched entity."""

    name: str
    description: str = ""


@dataclass
class Proposal:
    """A real-world named entity being investigated.

    The entity IS the proposal. Search results are ONLY evidence.
    """

    name: str
    entity_type: str
    proposal_id: str = field(default_factory=lambda: str(uuid.uuid4())[:12])
    url: str = ""                          # canonical homepage / profile URL
    description: str = ""                  # 1-2 sentence description
    status: Literal["pending", "matched", "rejected", "uncertain", "error"] = "pending"
    confidence: float = 0.0
    criteria_results: dict = field(default_factory=dict)  # criterion text -> {verdict, confidence, reasoning}
    enrichments: dict = field(default_factory=dict)        # field name -> extracted value
    evidence: list[Evidence] = field(default_factory=list)
