"""Long-lived clients and DSPy modules reused across requests."""

import dspy
from exa_py import Exa

from .settings import PRIMARY_MODEL, SUB_MODEL, log, require_env
from .signatures import AnalyzeResult, ParseQuery

_primary_lm = dspy.LM(PRIMARY_MODEL, api_key=require_env("ANTHROPIC_API_KEY"))
_sub_lm = dspy.LM(SUB_MODEL, api_key=require_env("ANTHROPIC_API_KEY"))
dspy.configure(lm=_primary_lm)
log.info("DSPy configured - primary=%s sub=%s", PRIMARY_MODEL, SUB_MODEL)

exa = Exa(require_env("EXA_API_KEY"))
log.info("Exa client ready")

parse_query = dspy.ChainOfThought(ParseQuery)
analyze_result = dspy.RLM(AnalyzeResult, sub_lm=_sub_lm)
