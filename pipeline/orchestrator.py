"""Async orchestration for the Websets pipeline.

Architecture:
  1. parse_query         — ChainOfThought; turns natural language into entity_type,
                           criteria, enrichment_fields, seed_queries.
  2. _proposal_loop      — rounds of search → extract_entities → dedup → queue.
  3. _verifier_pool      — N concurrent workers: verify_agent (ReAct) per proposal.
  4. _enricher_pool      — N concurrent workers: enrich_agent (ReAct) per matched entity.

All three loops run concurrently under asyncio.gather.
"""

from __future__ import annotations

import asyncio
import json
import time
from datetime import date
from typing import Any, AsyncGenerator

import dspy

from .costs import UsageRecorder, get_cost_totals, summarize_cost_state
from .models import Criterion, Evidence, Proposal
from .runtime import (
    _async_search_brave,
    _async_search_exa,
    create_modules,
    get_modules,
)
from .settings import (
    DEFAULT_MODEL_FAMILY,
    DEFAULT_RESULT_COUNT,
    ENRICHER_CONCURRENCY,
    MAX_PROPOSAL_ROUNDS,
    VERIFIER_CONCURRENCY,
    log,
)
from .utils import (
    clamp_confidence,
    normalize_criteria_results,
    normalize_enrichments,
    proposal_dedup_keys,
    safe_json_loads,
)

# Sentinel pushed onto queues to signal "no more items"
_DONE = object()


def _current_date_text() -> str:
    """Return today's date in a model-friendly format."""
    return date.today().strftime("%B %d, %Y")


# ── Public entry point ────────────────────────────────────────────────────────

async def run_webset(
    query: str,
    count: int = DEFAULT_RESULT_COUNT,
    model_family: str = DEFAULT_MODEL_FAMILY,
    criteria_override: list[str] | None = None,
    enrichment_override: list[str] | None = None,
) -> AsyncGenerator[dict, None]:
    """Async generator that streams pipeline events to the caller.

    Event shapes:
      {"type": "status",   "message": str}
      {"type": "parsed",   "entity_type": str, "criteria": list[str],
                           "enrichment_fields": list[str], "seed_queries": list[str]}
      {"type": "proposal", "proposal_id": str, "name": str, "url": str,
                           "description": str, "entity_type": str,
                           "status": str, "confidence": float,
                           "criteria_results": dict, "enrichments": dict}
      {"type": "done",     "total": int, "matched": int}
      {"type": "error",    "message": str}
    """
    pipeline_start = time.perf_counter()
    log.info("run_webset - query=%r count=%d family=%s", query, count, model_family)
    current_date = _current_date_text()
    loop = asyncio.get_running_loop()
    event_queue: asyncio.Queue[dict] = asyncio.Queue()

    def _push_cost_update(payload: dict[str, Any]) -> None:
        try:
            loop.call_soon_threadsafe(event_queue.put_nowait, {"type": "cost", **payload})
        except RuntimeError:
            pass

    usage_recorder = UsageRecorder(on_update=_push_cost_update)
    modules = create_modules(model_family, usage_recorder=usage_recorder)

    initial_costs = summarize_cost_state(get_cost_totals())
    yield {
        "type": "cost",
        "current_run_cost_usd": 0.0,
        "current_run_breakdown": [],
        "all_time_cost_usd": initial_costs["total_cost_usd"],
        "all_time_breakdown": initial_costs["breakdown"],
    }

    # ── 1. Parse query ────────────────────────────────────────────────────────
    yield {"type": "status", "message": "Parsing query…"}
    try:
        parsed_payload = await parse_webset_query(
            query=query,
            model_family=model_family,
            criteria_override=criteria_override,
            enrichment_override=enrichment_override,
            current_date=current_date,
            modules=modules,
        )
    except Exception as exc:
        log.exception("Query parsing failed: %s", exc)
        yield {"type": "error", "message": f"Query parsing failed: {exc}"}
        return

    entity_type = parsed_payload["entity_type"]
    criteria_texts = parsed_payload["criteria"]
    enrichment_fields = parsed_payload["enrichment_fields"]
    seed_queries = parsed_payload["seed_queries"]

    criteria: list[Criterion] = [Criterion(text=t) for t in criteria_texts]

    yield {"type": "parsed", **parsed_payload}

    # ── 2. Set up inter-loop queues ────────────────────────────────────────────
    proposal_queue: asyncio.Queue[Any] = asyncio.Queue()   # Proposal | _DONE
    verified_queue: asyncio.Queue[Any] = asyncio.Queue()   # Proposal | _DONE

    # ── 3. Run 3 loops concurrently ────────────────────────────────────────────
    async def _run_all() -> None:
        tasks = [
            asyncio.create_task(_proposal_loop(
                loop=loop,
                modules=modules,
                entity_type=entity_type,
                criteria=criteria,
                seed_queries=seed_queries,
                count=count,
                current_date=current_date,
                usage_recorder=usage_recorder,
                proposal_queue=proposal_queue,
                event_queue=event_queue,
            )),
            asyncio.create_task(_verifier_pool(
                loop=loop,
                modules=modules,
                proposal_queue=proposal_queue,
                verified_queue=verified_queue,
                criteria=criteria,
                event_queue=event_queue,
                current_date=current_date,
                concurrency=VERIFIER_CONCURRENCY,
            )),
            asyncio.create_task(_enricher_pool(
                loop=loop,
                modules=modules,
                verified_queue=verified_queue,
                enrichment_fields=enrichment_fields,
                event_queue=event_queue,
                concurrency=ENRICHER_CONCURRENCY,
            )),
        ]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        for r in results:
            if isinstance(r, Exception):
                raise r

    all_task = asyncio.create_task(_run_all())

    # Drain event_queue while the pipeline runs
    seen_proposal_ids: set[str] = set()
    matched_proposal_ids: set[str] = set()
    try:
        while not all_task.done() or not event_queue.empty():
            try:
                event = event_queue.get_nowait()
            except asyncio.QueueEmpty:
                if all_task.done():
                    break
                await asyncio.sleep(0.05)
                continue

            if event.get("type") == "proposal":
                proposal_id = str(event.get("proposal_id", "") or "")
                if proposal_id:
                    seen_proposal_ids.add(proposal_id)
                    if event.get("status") == "matched":
                        matched_proposal_ids.add(proposal_id)
                    else:
                        matched_proposal_ids.discard(proposal_id)

            yield event

        # Propagate any exception from the pipeline
        if not all_task.cancelled():
            exc = all_task.exception()
            if exc is not None:
                raise exc

    except GeneratorExit:
        log.warning("run_webset cancelled")
        all_task.cancel()
        raise
    except Exception as exc:
        log.exception("Pipeline error: %s", exc)
        yield {"type": "error", "message": str(exc)}
        return
    finally:
        if not all_task.done():
            all_task.cancel()

    total = len(seen_proposal_ids)
    matched = len(matched_proposal_ids)
    elapsed = time.perf_counter() - pipeline_start
    log.info("run_webset complete - matched=%d/%d total_time=%.2fs", matched, total, elapsed)
    yield {"type": "done", "total": total, "matched": matched}


# ── Proposal loop ─────────────────────────────────────────────────────────────

async def parse_webset_query(
    query: str,
    model_family: str = DEFAULT_MODEL_FAMILY,
    criteria_override: list[str] | None = None,
    enrichment_override: list[str] | None = None,
    current_date: str | None = None,
    modules: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Parse a natural-language query into a Websets configuration."""

    current_date = current_date or _current_date_text()
    log.info("parse_webset_query - query=%r family=%s", query, model_family)

    modules = modules or get_modules(model_family)
    loop = asyncio.get_running_loop()
    parsed = await loop.run_in_executor(
        None,
        lambda: modules["parse_query"](query=query, current_date=current_date),
    )

    entity_type: str = str(parsed.entity_type or "entity")
    criteria_texts: list[str] = list(criteria_override or parsed.criteria_items or [])
    enrichment_fields: list[str] = list(enrichment_override or parsed.enrichment_fields or [])
    seed_queries: list[str] = list(parsed.seed_queries or [])

    log.info(
        "Parsed - entity_type=%r criteria=%d fields=%d seeds=%d",
        entity_type, len(criteria_texts), len(enrichment_fields), len(seed_queries),
    )

    return {
        "entity_type": entity_type,
        "criteria": criteria_texts,
        "enrichment_fields": enrichment_fields,
        "seed_queries": seed_queries,
    }


async def _proposal_loop(
    loop: asyncio.AbstractEventLoop,
    modules: dict,
    entity_type: str,
    criteria: list[Criterion],
    seed_queries: list[str],
    count: int,
    current_date: str,
    usage_recorder: UsageRecorder | None,
    proposal_queue: asyncio.Queue,
    event_queue: asyncio.Queue,
) -> None:
    """Discover candidate entities and push Proposal objects to proposal_queue."""

    seen_keys: set[str] = set()
    known_names: list[str] = []
    used_queries: list[str] = list(seed_queries)
    criteria_summary = "; ".join(c.text for c in criteria)
    total_proposed = 0

    # First round uses seed queries; subsequent rounds generate new ones.
    current_queries = list(seed_queries[:8])

    for round_num in range(MAX_PROPOSAL_ROUNDS):
        if total_proposed >= count:
            break

        if round_num > 0:
            # Generate fresh queries to avoid repetition
            try:
                num_needed = min(8, count - total_proposed + 2)
                gen_result = await loop.run_in_executor(
                    None,
                    lambda: modules["generate_queries"](
                        entity_type=entity_type,
                        current_date=current_date,
                        criteria_summary=criteria_summary,
                        known_entities=known_names[:20],
                        previous_queries=used_queries[-20:],
                        num_queries=num_needed,
                    ),
                )
                current_queries = list(gen_result.queries or [])
                used_queries.extend(current_queries)
                log.info("[proposal] Round %d: generated %d queries", round_num, len(current_queries))
            except Exception as exc:
                log.warning("[proposal] Query generation failed round %d: %s", round_num, exc)
                break

        if not current_queries:
            break

        await event_queue.put({
            "type": "status",
            "message": f"Searching for {entity_type}s… (round {round_num + 1})",
        })

        # Run Exa and Brave searches in parallel
        try:
            exa_json, brave_json = await asyncio.gather(
                _async_search_exa(current_queries, usage_recorder=usage_recorder),
                _async_search_brave(current_queries, usage_recorder=usage_recorder),
                return_exceptions=True,
            )
            combined: list[dict] = []
            for raw in (exa_json, brave_json):
                if isinstance(raw, Exception):
                    log.warning("[proposal] Search error: %s", raw)
                    continue
                batch = safe_json_loads(raw, [])
                if isinstance(batch, list):
                    combined.extend(batch)
        except Exception as exc:
            log.warning("[proposal] Search gather failed: %s", exc)
            continue

        if not combined:
            log.info("[proposal] Round %d: no results", round_num)
            continue

        # Extract entities from combined search results
        try:
            extract_result = await loop.run_in_executor(
                None,
                lambda: modules["extract_entities"](
                    entity_type=entity_type,
                    search_results=json.dumps(combined[:40]),
                ),
            )
            raw_entities: list[dict] = list(extract_result.entities or [])
        except Exception as exc:
            log.warning("[proposal] Entity extraction failed round %d: %s", round_num, exc)
            continue

        log.info("[proposal] Round %d: extracted %d entities from %d results",
                 round_num, len(raw_entities), len(combined))

        for ent in raw_entities:
            if total_proposed >= count:
                break

            name = str(ent.get("name", "") or "").strip()
            url = str(ent.get("url", "") or "").strip()
            description = str(ent.get("description", "") or "").strip()

            if not name:
                continue

            dedup_keys = proposal_dedup_keys(name, url)
            if dedup_keys and any(key in seen_keys for key in dedup_keys):
                continue
            seen_keys.update(dedup_keys)

            # Build evidence list from the search results that found this entity
            evidence = [
                Evidence(
                    url=r.get("url", ""),
                    title=r.get("title", ""),
                    snippet=r.get("snippet", ""),
                    source=r.get("source", ""),
                )
                for r in combined
                if name.lower() in (r.get("title", "") + r.get("snippet", "")).lower()
            ][:10]

            proposal = Proposal(
                name=name,
                entity_type=entity_type,
                url=url,
                description=description,
                status="pending",
                evidence=evidence,
            )
            known_names.append(name)
            total_proposed += 1
            log.info("[proposal] Queued #%d: %r (%s)", total_proposed, name, url)
            await event_queue.put(_proposal_event(proposal))  # show immediately in UI
            await proposal_queue.put(proposal)

    # Signal verifiers that no more proposals are coming
    await proposal_queue.put(_DONE)
    log.info("[proposal] Loop done — queued %d proposals total", total_proposed)


# ── Verifier pool ─────────────────────────────────────────────────────────────

async def _verifier_pool(
    loop: asyncio.AbstractEventLoop,
    modules: dict,
    proposal_queue: asyncio.Queue,
    verified_queue: asyncio.Queue,
    criteria: list[Criterion],
    event_queue: asyncio.Queue,
    current_date: str,
    concurrency: int,
) -> None:
    """Spawn N workers that each consume from proposal_queue and verify entities."""

    pending_workers = concurrency
    worker_queues: list[asyncio.Queue] = [asyncio.Queue() for _ in range(concurrency)]

    async def _dispatcher() -> None:
        """Fan out proposals to worker queues round-robin."""
        idx = 0
        while True:
            item = await proposal_queue.get()
            if item is _DONE:
                # Broadcast DONE to all workers
                for wq in worker_queues:
                    await wq.put(_DONE)
                break
            await worker_queues[idx % concurrency].put(item)
            idx += 1

    async def _worker(worker_id: int) -> None:
        nonlocal pending_workers
        wq = worker_queues[worker_id]
        while True:
            item = await wq.get()
            if item is _DONE:
                break
            await _verify_one(loop, modules, item, criteria, verified_queue, event_queue, current_date)

        pending_workers -= 1
        if pending_workers == 0:
            await verified_queue.put(_DONE)

    results = await asyncio.gather(_dispatcher(), *[_worker(i) for i in range(concurrency)], return_exceptions=True)
    for r in results:
        if isinstance(r, Exception):
            raise r

    log.info("[verifier] Pool done")


async def _verify_one(
    loop: asyncio.AbstractEventLoop,
    modules: dict,
    proposal: Proposal,
    criteria: list[Criterion],
    verified_queue: asyncio.Queue,
    event_queue: asyncio.Queue,
    current_date: str,
) -> None:
    """Verify a single proposal using verify_agent (ReAct)."""

    log.info("[verifier] Verifying %r (%s)", proposal.name, proposal.url)
    started = time.perf_counter()

    criteria_json = json.dumps([c.text for c in criteria])

    try:
        result = await loop.run_in_executor(
            None,
            lambda: modules["verify_agent"](
                entity_name=proposal.name,
                entity_url=proposal.url,
                entity_description=proposal.description,
                current_date=current_date,
                criteria=criteria_json,
            ),
        )

        verdict = str(result.verdict or "uncertain").lower().strip()
        # Normalise to allowed values
        if verdict not in ("matched", "rejected", "uncertain"):
            verdict = "uncertain"

        confidence = clamp_confidence(result.confidence)
        criteria_results = normalize_criteria_results(result.criteria_results)

        proposal.status = verdict  # type: ignore[assignment]
        proposal.confidence = confidence
        proposal.criteria_results = criteria_results

        elapsed = time.perf_counter() - started
        log.info(
            "[verifier] %r → %s (%.2f) in %.2fs",
            proposal.name, verdict, confidence, elapsed,
        )

    except Exception as exc:
        elapsed = time.perf_counter() - started
        log.exception("[verifier] Error for %r after %.2fs: %s", proposal.name, elapsed, exc)
        proposal.status = "error"
        proposal.confidence = 0.0

    # Emit proposal event (all statuses, so UI can show rejections too)
    await event_queue.put(_proposal_event(proposal))

    if proposal.status == "matched":
        await verified_queue.put(proposal)


# ── Enricher pool ─────────────────────────────────────────────────────────────

async def _enricher_pool(
    loop: asyncio.AbstractEventLoop,
    modules: dict,
    verified_queue: asyncio.Queue,
    enrichment_fields: list[str],
    event_queue: asyncio.Queue,
    concurrency: int,
) -> None:
    """Spawn N workers that enrich matched proposals."""

    if not enrichment_fields:
        # Drain verified_queue until DONE, no enrichment needed
        while True:
            item = await verified_queue.get()
            if item is _DONE:
                break
        log.info("[enricher] No enrichment fields — skipping")
        return

    worker_queues: list[asyncio.Queue] = [asyncio.Queue() for _ in range(concurrency)]

    async def _dispatcher() -> None:
        idx = 0
        while True:
            item = await verified_queue.get()
            if item is _DONE:
                for wq in worker_queues:
                    await wq.put(_DONE)
                break
            await worker_queues[idx % concurrency].put(item)
            idx += 1

    async def _worker(worker_id: int) -> None:
        wq = worker_queues[worker_id]
        while True:
            item = await wq.get()
            if item is _DONE:
                break
            await _enrich_one(loop, modules, item, enrichment_fields, event_queue)

    results = await asyncio.gather(_dispatcher(), *[_worker(i) for i in range(concurrency)], return_exceptions=True)
    for r in results:
        if isinstance(r, Exception):
            raise r

    log.info("[enricher] Pool done")


async def _enrich_one(
    loop: asyncio.AbstractEventLoop,
    modules: dict,
    proposal: Proposal,
    enrichment_fields: list[str],
    event_queue: asyncio.Queue,
) -> None:
    """Enrich a single matched proposal using enrich_agent (ReAct)."""

    log.info("[enricher] Enriching %r", proposal.name)
    started = time.perf_counter()

    fields_json = json.dumps(enrichment_fields)

    try:
        result = await loop.run_in_executor(
            None,
            lambda: modules["enrich_agent"](
                entity_name=proposal.name,
                entity_url=proposal.url,
                field_names=fields_json,
            ),
        )

        enrichments = normalize_enrichments(result.enrichments)
        proposal.enrichments = enrichments

        elapsed = time.perf_counter() - started
        log.info(
            "[enricher] %r enriched %d fields in %.2fs",
            proposal.name, len(enrichments), elapsed,
        )

    except Exception as exc:
        elapsed = time.perf_counter() - started
        log.exception("[enricher] Error for %r after %.2fs: %s", proposal.name, elapsed, exc)

    # Emit updated proposal event with enrichments
    await event_queue.put(_proposal_event(proposal))


# ── Helpers ───────────────────────────────────────────────────────────────────

def _proposal_event(proposal: Proposal) -> dict:
    """Serialize a Proposal to a WebSocket event dict."""
    return {
        "type": "proposal",
        "proposal_id": proposal.proposal_id,
        "name": proposal.name,
        "url": proposal.url,
        "description": proposal.description,
        "evidence": [
            {
                "url": item.url,
                "title": item.title,
                "snippet": item.snippet,
                "source": item.source,
            }
            for item in proposal.evidence
        ],
        "entity_type": proposal.entity_type,
        "status": proposal.status,
        "confidence": proposal.confidence,
        "criteria_results": proposal.criteria_results,
        "enrichments": proposal.enrichments,
    }
