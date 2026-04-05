"""Long-lived DSPy modules and parallel search/fetch tools.

Search tools for ReAct agents are sync wrappers around async implementations;
they spin up their own event loop via asyncio.run() which works correctly
when called from a thread (as DSPy ReAct does).
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import aiohttp
import dspy
from exa_py import AsyncExa

from .costs import UsageRecorder
from .settings import (
    BRAVE_SEARCH_COST_USD,
    DEFAULT_MODEL_FAMILY,
    EXA_CONTENTS_COST_USD,
    EXA_SEARCH_COST_USD,
    MAX_PARALLEL_SEARCHES,
    MODEL_FAMILIES,
    get_env,
    log,
    require_env,
)
from .signatures import (
    EnrichProposal,
    ExtractEntities,
    ExtractField,
    GenerateSearchQueries,
    ParseQuery,
    VerifyCriterion,
    VerifyProposal,
)

# ── API keys ──────────────────────────────────────────────────────────────────

_anthropic_key = get_env("ANTHROPIC_API_KEY")
_openai_key = get_env("OPENAI_API_KEY")
_exa_api_key = require_env("EXA_API_KEY")
_brave_api_key = get_env("BRAVE_API_KEY")

# ── LM setup (lazy, reconfigured per request if model_family changes) ─────────

_current_family: str | None = None
_primary_lm: dspy.LM | None = None
_sub_lm: dspy.LM | None = None
_helper_lm: dspy.LM | None = None


class TrackingLM(dspy.LM):
    def __init__(self, *args, usage_recorder: UsageRecorder | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self._usage_recorder = usage_recorder

    def update_history(self, entry):
        super().update_history(entry)
        if self._usage_recorder is not None:
            self._usage_recorder.record_entry(self.model, entry)


def _get_api_key(model: str) -> str:
    if model.startswith("anthropic/"):
        return _anthropic_key
    if model.startswith("openai/"):
        return _openai_key
    return _anthropic_key


def _make_lm(model: str, usage_recorder: UsageRecorder | None = None) -> dspy.LM:
    if usage_recorder is not None:
        return TrackingLM(model, api_key=_get_api_key(model), usage_recorder=usage_recorder)
    return dspy.LM(model, api_key=_get_api_key(model))


def configure_lms(
    family: str = DEFAULT_MODEL_FAMILY,
    usage_recorder: UsageRecorder | None = None,
) -> tuple[dspy.LM, dspy.LM, dspy.LM]:
    """Return (primary_lm, sub_lm, helper_lm) for the given model family.

    Never calls dspy.configure() — all modules have their LMs set explicitly
    via set_lm() so this is safe to call from async tasks.
    """
    global _current_family, _primary_lm, _sub_lm, _helper_lm

    if family not in MODEL_FAMILIES:
        log.warning("Unknown model family %r, falling back to 'claude'", family)
        family = DEFAULT_MODEL_FAMILY

    cfg = MODEL_FAMILIES[family]
    primary_model = cfg["primary"]
    sub_model = cfg["sub"]
    helper_model = cfg["helper"]

    _primary_lm = _make_lm(primary_model, usage_recorder=usage_recorder)
    _sub_lm = _make_lm(sub_model, usage_recorder=usage_recorder)
    _helper_lm = _make_lm(helper_model, usage_recorder=usage_recorder)

    _current_family = family
    log.info(
        "DSPy LMs initialised - family=%s primary=%s sub=%s helper=%s",
        family, primary_model, sub_model, helper_model,
    )
    return _primary_lm, _sub_lm, _helper_lm


# Initialise at import time (sync — safe to call dspy.configure here).
# Time-sensitive context is passed explicitly as signature inputs per request.
_primary_lm, _sub_lm, _helper_lm = configure_lms(DEFAULT_MODEL_FAMILY)
dspy.configure(lm=_primary_lm)

# ── Async search implementations ──────────────────────────────────────────────
# Defined before _build_modules so the sync wrappers are available as tool refs.

async def _async_search_exa(
    queries: list[str],
    usage_recorder: UsageRecorder | None = None,
) -> str:
    """Search via Exa for multiple queries in parallel."""
    async_exa = AsyncExa(api_key=_exa_api_key)
    tasks = [
        async_exa.search(
            q,
            type="auto",
            num_results=5,
            contents={"highlights": {"max_characters": 1500}},
        )
        for q in queries[:MAX_PARALLEL_SEARCHES]
    ]
    responses = await asyncio.gather(*tasks, return_exceptions=True)
    successful_calls = 0
    results: list[dict] = []
    for resp in responses:
        if isinstance(resp, Exception):
            log.warning("Exa search error: %s", resp)
            continue
        successful_calls += 1
        for r in resp.results:
            results.append({
                "title": r.title or "",
                "url": r.url or "",
                "snippet": " ".join(r.highlights or []),
                "source": "exa",
            })
    if usage_recorder is not None and successful_calls:
        usage_recorder.record_cost(
            "exa/search",
            cost_usd=successful_calls * EXA_SEARCH_COST_USD,
            call_count=successful_calls,
        )
    return json.dumps(results)


async def _async_search_brave(
    queries: list[str],
    usage_recorder: UsageRecorder | None = None,
) -> str:
    """Search via Brave for multiple queries in parallel."""
    api_key = _brave_api_key
    if not api_key:
        log.warning("BRAVE_API_KEY not set, skipping Brave search")
        return json.dumps([])

    async with aiohttp.ClientSession() as session:
        async def _one(q: str) -> dict[str, Any]:
            try:
                async with session.get(
                    "https://api.search.brave.com/res/v1/web/search",
                    params={"q": q, "count": 5, "extra_snippets": 1},
                    headers={
                        "X-Subscription-Token": api_key,
                        "Accept": "application/json",
                    },
                ) as r:
                    r.raise_for_status()
                    data = await r.json()
                    return {
                        "ok": True,
                        "results": data.get("web", {}).get("results", []),
                    }
            except Exception as exc:
                log.warning("Brave search error for %r: %s", q, exc)
                return {"ok": False, "results": []}

        all_results = await asyncio.gather(
            *[_one(q) for q in queries[:MAX_PARALLEL_SEARCHES]],
            return_exceptions=True,
        )

    successful_calls = 0
    results: list[dict] = []
    for batch in all_results:
        if isinstance(batch, Exception):
            continue
        if batch.get("ok"):
            successful_calls += 1
        for r in batch.get("results", []):
            snippet = r.get("description", "") + " " + " ".join(r.get("extra_snippets", []))
            results.append({
                "title": r.get("title", ""),
                "url": r.get("url", ""),
                "snippet": snippet.strip(),
                "source": "brave",
            })
    if usage_recorder is not None and successful_calls:
        usage_recorder.record_cost(
            "brave/search",
            cost_usd=successful_calls * BRAVE_SEARCH_COST_USD,
            call_count=successful_calls,
        )
    return json.dumps(results)


async def _async_get_page_contents(
    urls: list[str],
    usage_recorder: UsageRecorder | None = None,
) -> str:
    """Fetch full text of specific URLs via Exa."""
    async_exa = AsyncExa(api_key=_exa_api_key)
    tasks = [
        async_exa.get_contents(
            [url],
            text={"max_characters": 8000},
        )
        for url in urls[:4]
    ]
    responses = await asyncio.gather(*tasks, return_exceptions=True)
    successful_calls = 0
    results: list[dict] = []
    for resp in responses:
        if isinstance(resp, Exception):
            log.warning("Exa get_contents error: %s", resp)
            continue
        successful_calls += 1
        for r in resp.results:
            results.append({
                "url": r.url or "",
                "title": r.title or "",
                "text": (r.text or "")[:8000],
            })
    if usage_recorder is not None and successful_calls:
        usage_recorder.record_cost(
            "exa/get_contents",
            cost_usd=successful_calls * EXA_CONTENTS_COST_USD,
            call_count=successful_calls,
        )
    return json.dumps(results)


# ── Sync ReAct tool wrappers ──────────────────────────────────────────────────
# DSPy ReAct calls tools synchronously (in a thread pool).
# Each wrapper creates its own event loop via asyncio.run(), which is safe
# because ReAct dispatches tools from worker threads, not the main async loop.

def search_exa_parallel(queries: list[str]) -> str:
    """Search the web using Exa for multiple queries in parallel.

    Returns JSON array of results with title, url, snippet fields.
    """
    return asyncio.run(_async_search_exa(queries))


def search_brave_parallel(queries: list[str]) -> str:
    """Search the web using Brave for multiple queries in parallel.

    Returns JSON array of results with title, url, snippet fields.
    """
    return asyncio.run(_async_search_brave(queries))


def get_page_contents(urls: list[str]) -> str:
    """Fetch the full text content of specific URLs.

    Returns JSON array with url, title, text fields.
    """
    return asyncio.run(_async_get_page_contents(urls))


# ── DSPy module factories (rebuilt per request when family changes) ────────────

def _build_modules(
    primary_lm: dspy.LM,
    sub_lm: dspy.LM,
    helper_lm: dspy.LM,
    usage_recorder: UsageRecorder | None = None,
) -> dict[str, Any]:
    """Build all DSPy modules wired to the correct LMs via set_lm()."""

    def _search_exa_parallel_tracked(queries: list[str]) -> str:
        return asyncio.run(_async_search_exa(queries, usage_recorder=usage_recorder))

    def _search_brave_parallel_tracked(queries: list[str]) -> str:
        return asyncio.run(_async_search_brave(queries, usage_recorder=usage_recorder))

    def _get_page_contents_tracked(urls: list[str]) -> str:
        return asyncio.run(_async_get_page_contents(urls, usage_recorder=usage_recorder))

    _parse_query = dspy.ChainOfThought(ParseQuery)
    _parse_query.set_lm(primary_lm)

    _generate_queries = dspy.ChainOfThought(GenerateSearchQueries)
    _generate_queries.set_lm(helper_lm)

    _extract_entities = dspy.ChainOfThought(ExtractEntities)
    _extract_entities.set_lm(helper_lm)

    _verify_criterion = dspy.RLM(VerifyCriterion, sub_lm=sub_lm, max_iterations=6, max_llm_calls=12)

    def _verify_single_criterion(
        entity_name: str,
        entity_url: str,
        criterion: str,
        evidence_json: str,
    ) -> str:
        """Call VerifyCriterion RLM for one criterion. Returns JSON result object.

        This is a ReAct tool — it must be synchronous.
        """
        out = _verify_criterion(
            entity_name=entity_name,
            entity_url=entity_url,
            criterion=criterion,
            evidence=evidence_json,
        )
        return json.dumps({
            "verdict": out.verdict,
            "confidence": float(out.confidence),
            "reasoning": out.reasoning,
            "source_url": out.source_url,
            "source_title": out.source_title,
            "articles": ([{
                "url": out.source_url,
                "title": out.source_title,
            }] if out.source_url or out.source_title else []),
            "needs_more_evidence": bool(out.needs_more_evidence),
        })

    _extract_field = dspy.RLM(ExtractField, sub_lm=sub_lm, max_iterations=4, max_llm_calls=8)

    def _extract_single_field(
        entity_name: str,
        field_name: str,
        field_description: str,
        evidence_json: str,
    ) -> str:
        """Call ExtractField RLM for one field. Returns JSON result object.

        This is a ReAct tool — it must be synchronous.
        """
        out = _extract_field(
            entity_name=entity_name,
            field_name=field_name,
            field_description=field_description,
            evidence=evidence_json,
        )
        return json.dumps({
            "value": out.value,
            "source_url": out.source_url,
            "source_title": out.source_title,
            "articles": ([{
                "url": out.source_url,
                "title": out.source_title,
            }] if out.source_url or out.source_title else []),
        })

    _verify_agent = dspy.ReAct(
        VerifyProposal,
        tools=[
            _search_exa_parallel_tracked,
            _search_brave_parallel_tracked,
            _get_page_contents_tracked,
            _verify_single_criterion,
        ],
        max_iters=8,
    )
    _verify_agent.set_lm(primary_lm)

    _enrich_agent = dspy.ReAct(
        EnrichProposal,
        tools=[
            _search_exa_parallel_tracked,
            _search_brave_parallel_tracked,
            _get_page_contents_tracked,
            _extract_single_field,
        ],
        max_iters=8,
    )
    _enrich_agent.set_lm(primary_lm)

    return {
        "parse_query": _parse_query,
        "generate_queries": _generate_queries,
        "extract_entities": _extract_entities,
        "verify_criterion": _verify_criterion,
        "verify_single_criterion": _verify_single_criterion,
        "extract_field": _extract_field,
        "extract_single_field": _extract_single_field,
        "verify_agent": _verify_agent,
        "enrich_agent": _enrich_agent,
    }


# Build initial modules with default family LMs.
_modules = _build_modules(_primary_lm, _sub_lm, _helper_lm)  # type: ignore[arg-type]
_modules_family: str = DEFAULT_MODEL_FAMILY


def create_modules(
    family: str = DEFAULT_MODEL_FAMILY,
    usage_recorder: UsageRecorder | None = None,
) -> dict[str, Any]:
    """Build a fresh set of modules for a single request."""
    primary_lm, sub_lm, helper_lm = configure_lms(family, usage_recorder=usage_recorder)
    return _build_modules(primary_lm, sub_lm, helper_lm, usage_recorder=usage_recorder)


def get_modules(family: str = DEFAULT_MODEL_FAMILY) -> dict[str, Any]:
    """Return modules, rebuilding if the model family changed."""
    global _modules, _modules_family
    primary_lm, sub_lm, helper_lm = configure_lms(family)
    # Rebuild whenever family switches (cheap since it's just Python objects).
    if family != _modules_family or _modules is None:
        _modules = _build_modules(primary_lm, sub_lm, helper_lm)
        _modules_family = family
    return _modules
