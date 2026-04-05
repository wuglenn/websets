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

from .settings import (
    DEFAULT_MODEL_FAMILY,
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


def _get_api_key(model: str) -> str:
    if model.startswith("anthropic/"):
        return _anthropic_key
    if model.startswith("openai/"):
        return _openai_key
    return _anthropic_key


def configure_lms(family: str = DEFAULT_MODEL_FAMILY) -> tuple[dspy.LM, dspy.LM, dspy.LM]:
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

    _primary_lm = dspy.LM(primary_model, api_key=_get_api_key(primary_model))
    _sub_lm = dspy.LM(sub_model, api_key=_get_api_key(sub_model))
    _helper_lm = dspy.LM(helper_model, api_key=_get_api_key(helper_model))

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

async def _async_search_exa(queries: list[str]) -> str:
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
    results: list[dict] = []
    for resp in responses:
        if isinstance(resp, Exception):
            log.warning("Exa search error: %s", resp)
            continue
        for r in resp.results:
            results.append({
                "title": r.title or "",
                "url": r.url or "",
                "snippet": " ".join(r.highlights or []),
                "source": "exa",
            })
    return json.dumps(results)


async def _async_search_brave(queries: list[str]) -> str:
    """Search via Brave for multiple queries in parallel."""
    api_key = _brave_api_key
    if not api_key:
        log.warning("BRAVE_API_KEY not set, skipping Brave search")
        return json.dumps([])

    async with aiohttp.ClientSession() as session:
        async def _one(q: str) -> list[dict]:
            try:
                async with session.get(
                    "https://api.search.brave.com/res/v1/web/search",
                    params={"q": q, "count": 5, "extra_snippets": 1},
                    headers={
                        "X-Subscription-Token": api_key,
                        "Accept": "application/json",
                    },
                ) as r:
                    data = await r.json()
                    return data.get("web", {}).get("results", [])
            except Exception as exc:
                log.warning("Brave search error for %r: %s", q, exc)
                return []

        all_results = await asyncio.gather(
            *[_one(q) for q in queries[:MAX_PARALLEL_SEARCHES]],
            return_exceptions=True,
        )

    results: list[dict] = []
    for batch in all_results:
        if isinstance(batch, Exception):
            continue
        for r in batch:
            snippet = r.get("description", "") + " " + " ".join(r.get("extra_snippets", []))
            results.append({
                "title": r.get("title", ""),
                "url": r.get("url", ""),
                "snippet": snippet.strip(),
                "source": "brave",
            })
    return json.dumps(results)


async def _async_get_page_contents(urls: list[str]) -> str:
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
    results: list[dict] = []
    for resp in responses:
        if isinstance(resp, Exception):
            log.warning("Exa get_contents error: %s", resp)
            continue
        for r in resp.results:
            results.append({
                "url": r.url or "",
                "title": r.title or "",
                "text": (r.text or "")[:8000],
            })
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

def _build_modules(primary_lm: dspy.LM, sub_lm: dspy.LM, helper_lm: dspy.LM) -> dict[str, Any]:
    """Build all DSPy modules wired to the correct LMs via set_lm()."""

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
            search_exa_parallel,
            search_brave_parallel,
            get_page_contents,
            _verify_single_criterion,
        ],
        max_iters=8,
    )
    _verify_agent.set_lm(primary_lm)

    _enrich_agent = dspy.ReAct(
        EnrichProposal,
        tools=[
            search_exa_parallel,
            search_brave_parallel,
            get_page_contents,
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


def get_modules(family: str = DEFAULT_MODEL_FAMILY) -> dict[str, Any]:
    """Return modules, rebuilding if the model family changed."""
    global _modules, _modules_family
    primary_lm, sub_lm, helper_lm = configure_lms(family)
    # Rebuild whenever family switches (cheap since it's just Python objects).
    if family != _modules_family or _modules is None:
        _modules = _build_modules(primary_lm, sub_lm, helper_lm)
        _modules_family = family
    return _modules
