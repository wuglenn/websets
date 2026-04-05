"""DSPy signatures used by the Websets pipeline."""

from __future__ import annotations

from typing import Literal

import dspy


class ParseQuery(dspy.Signature):
    """Parse a natural language query into a structured webset configuration.

    Keep outputs terse and point-form. Prefer short noun phrases over sentences.
    Resolve relative date references against current_date and rewrite them as
    explicit dates or date ranges.
    """

    query: str = dspy.InputField()
    current_date: str = dspy.InputField(
        desc="Today's date, used to resolve relative date references such as 'today', 'this year', 'last quarter', or 'recently'"
    )
    entity_type: str = dspy.OutputField(
        desc="Short entity type phrase, e.g. 'B2B SaaS startup', 'AI researcher', 'venture capital firm'"
    )
    criteria_items: list[str] = dspy.OutputField(
        desc="List of atomic, verifiable criteria in concise point form. Use short phrases, not full sentences. Each should be independently checkable. If the query references time such as 'upcoming', 'soon to', 'before', 'between', make the criterion explicit with a concrete year, date, or date range instead of relative wording."
    )
    enrichment_fields: list[str] = dspy.OutputField(
        desc="List of specific enrichment field labels in concise point form, e.g. 'founding year', 'headcount', 'CEO name'. Keep labels short."
    )
    seed_queries: list[str] = dspy.OutputField(
        desc="6-10 diverse initial web search queries to discover candidate entities. Preserve any time constraints using explicit dates or years instead of relative wording."
    )


class GenerateSearchQueries(dspy.Signature):
    """Generate diverse web search queries to find more candidate entities, avoiding duplicates."""

    entity_type: str = dspy.InputField()
    current_date: str = dspy.InputField(desc="Today's date for resolving any relative time references")
    criteria_summary: str = dspy.InputField(desc="Summary of what we're looking for")
    known_entities: list[str] = dspy.InputField(desc="Names of entities already discovered, to help avoid duplicates")
    previous_queries: list[str] = dspy.InputField(desc="Search queries already used")
    num_queries: int = dspy.InputField(desc="How many new queries to generate")
    queries: list[str] = dspy.OutputField(
        desc="New diverse search queries using different angles, operators, and perspectives. Keep any time constraints explicit with concrete dates, years, or date ranges."
    )


class ExtractEntities(dspy.Signature):
    """Extract named real-world entities from search results.

    An entity is a specific named thing in the world (a company, person, organization, product, etc.)
    that matches the requested entity_type. It is NOT a web page, article, blog post, news story,
    search result, or piece of content — those are just evidence. Extract only the subjects being
    written about, never the articles themselves. Each entity must have a clear proper name and a
    canonical homepage or profile URL (not an article URL).
    """

    entity_type: str = dspy.InputField()
    search_results: str = dspy.InputField(desc="JSON array of search results with title, url, snippet fields")
    entities: list[dict] = dspy.OutputField(
        desc="List of extracted entities, each with: name (str, the entity's proper name), url (str, canonical homepage or profile URL — not an article URL), description (str, 1-2 sentence description of the entity itself)"
    )


class VerifyCriterion(dspy.Signature):
    """Determine if a specific entity satisfies a single criterion based on evidence."""

    entity_name: str = dspy.InputField()
    entity_url: str = dspy.InputField()
    criterion: str = dspy.InputField(desc="The specific criterion to verify")
    evidence: str = dspy.InputField(desc="JSON array of evidence items (title, url, snippet) about this entity")
    verdict: Literal["yes", "no", "uncertain"] = dspy.OutputField()
    confidence: float = dspy.OutputField(desc="Confidence 0.0-1.0")
    reasoning: str = dspy.OutputField(desc="Brief explanation of the verdict")
    source_url: str = dspy.OutputField(desc="URL of the strongest evidentiary article supporting this verdict, or '' if unavailable")
    source_title: str = dspy.OutputField(desc="Title of the strongest evidentiary article supporting this verdict, or '' if unavailable")
    needs_more_evidence: bool = dspy.OutputField(desc="Whether more search evidence would help")


class ExtractField(dspy.Signature):
    """Extract a specific data field value for an entity from evidence."""

    entity_name: str = dspy.InputField()
    field_name: str = dspy.InputField(desc="The field to extract")
    field_description: str = dspy.InputField(desc="Description of what this field means")
    evidence: str = dspy.InputField(desc="JSON array of evidence items about this entity")
    value: str = dspy.OutputField(desc="The extracted value, or 'unknown' if not found in evidence")
    source_url: str = dspy.OutputField(desc="URL of the evidence that contained this value, or '' if unknown")
    source_title: str = dspy.OutputField(desc="Title of the evidence article that contained this value, or '' if unknown")


class VerifyProposal(dspy.Signature):
    """Verify whether an entity matches all required criteria. Use search tools to gather evidence, then verify each criterion."""

    entity_name: str = dspy.InputField()
    entity_url: str = dspy.InputField()
    entity_description: str = dspy.InputField()
    current_date: str = dspy.InputField(desc="Today's date for interpreting any time-sensitive criteria")
    criteria: str = dspy.InputField(desc="JSON list of criteria to verify")
    verdict: str = dspy.OutputField(desc="'matched', 'rejected', or 'uncertain'")
    confidence: float = dspy.OutputField(desc="Overall confidence 0.0-1.0")
    criteria_results: str = dspy.OutputField(
        desc="JSON object mapping criterion text to {verdict, confidence, reasoning, articles}. articles must be a list of evidentiary article objects with url and title fields."
    )


class EnrichProposal(dspy.Signature):
    """Extract enrichment field values for a verified entity. Use search tools to find data."""

    entity_name: str = dspy.InputField()
    entity_url: str = dspy.InputField()
    field_names: str = dspy.InputField(desc="JSON list of field names to extract")
    enrichments: str = dspy.OutputField(
        desc="JSON object mapping field name to {value, articles}. articles must be a list of evidentiary article objects with url and title fields."
    )
