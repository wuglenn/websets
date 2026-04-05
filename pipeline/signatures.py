"""DSPy signatures used by the Websets pipeline."""

import dspy


class ParseQuery(dspy.Signature):
    """
    Parse a natural language webset query into structured search parameters.
    Think carefully about what makes a result genuinely qualify - the criteria
    should be precise enough to filter false positives.
    """

    user_query: str = dspy.InputField()
    search_query: str = dspy.OutputField(
        desc="Optimized semantic search query for Exa (concise, descriptive)"
    )
    criteria: str = dspy.OutputField(
        desc=(
            "Clear, specific criteria a page must satisfy to be included. "
            "Include what to look for AND what should disqualify a result."
        )
    )
    enrichment_fields: list[str] = dspy.OutputField(
        desc=(
            "Specific data fields to extract from each matching page, "
            "e.g. ['founder name', 'funding amount', 'HQ city', 'founding year']. "
            "Return an empty list if no enrichment is needed."
        )
    )


class AnalyzeResult(dspy.Signature):
    """
    Analyze a web page to verify it matches the webset criteria and extract
    enrichment data. The content field may be very large - use it carefully,
    loading only the sections relevant to each decision.
    """

    criteria: str = dspy.InputField(
        desc="The criteria a page must meet to be included in the webset"
    )
    enrichment_fields: list[str] = dspy.InputField(
        desc="Specific data fields to extract from the page"
    )
    url: str = dspy.InputField()
    title: str = dspy.InputField()
    content: str = dspy.InputField(desc="Full page text - may be very large")

    matches: bool = dspy.OutputField(
        desc="True if this page genuinely satisfies all criteria"
    )
    reason: str = dspy.OutputField(
        desc="One-sentence explanation of the verification decision"
    )
    confidence: float = dspy.OutputField(desc="Confidence in the decision, 0.0 to 1.0")
    enrichments: dict = dspy.OutputField(
        desc=(
            "Extracted field values as {field: value}. "
            "Use null for fields not found on the page."
        )
    )
