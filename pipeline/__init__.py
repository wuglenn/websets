"""Backend pipeline package for the Websets app."""

from .models import Criterion, EnrichmentField, Evidence, Proposal
from .orchestrator import run_webset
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
