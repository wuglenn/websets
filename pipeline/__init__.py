"""Backend pipeline package for the Websets app."""

from .models import Criterion, EnrichmentField, Evidence, Proposal
from .orchestrator import parse_webset_query, run_webset
from .signatures import (
    EnrichProposal,
    ExtractEntities,
    ExtractField,
    GenerateSearchQueries,
    ParseQuery,
    VerifyCriterion,
    VerifyProposal,
)

__all__ = [
    # Models
    "Criterion",
    "EnrichmentField",
    "Evidence",
    "Proposal",
    # Orchestrator
    "parse_webset_query",
    "run_webset",
    # Signatures
    "EnrichProposal",
    "ExtractEntities",
    "ExtractField",
    "GenerateSearchQueries",
    "ParseQuery",
    "VerifyCriterion",
    "VerifyProposal",
]
