"""Async orchestration for the Websets parse -> search -> analyze flow."""

import asyncio
import time
from typing import Any, AsyncGenerator

from .models import ParsedWebsetQuery
from .runtime import analyze_result, exa, parse_query
from .settings import DEFAULT_RESULT_COUNT, RLM_CONCURRENCY, log
from .utils import clamp_confidence, normalize_enrichments


async def run_webset(
    query: str,
    count: int = DEFAULT_RESULT_COUNT,
) -> AsyncGenerator[dict, None]:
    """
    Async generator that yields streaming events:
      {"type": "status", "message": str}
      {"type": "parsed", "search_query": str, "criteria": str, "enrichment_fields": list}
      {"type": "result", "url": str, "title": str, "matches": bool,
                        "reason": str, "confidence": float, "enrichments": dict}
      {"type": "done", "total": int, "matched": int}
      {"type": "error", "message": str}
    """

    loop = asyncio.get_running_loop()
    pipeline_start = time.perf_counter()
    log.info("run_webset - query=%r count=%d", query, count)

    yield {"type": "status", "message": "Parsing query..."}
    parsed, parse_error = await _parse_query(loop, query)
    if parse_error is not None:
        yield {"type": "error", "message": f"Query parsing failed: {parse_error}"}
        return

    yield {
        "type": "parsed",
        "search_query": parsed.search_query,
        "criteria": parsed.criteria,
        "enrichment_fields": parsed.enrichment_fields,
    }

    yield {"type": "status", "message": f'Searching: "{parsed.search_query}"'}
    candidates, search_error = await _search_candidates(loop, parsed.search_query, count)
    if search_error is not None:
        yield {"type": "error", "message": f"Exa search failed: {search_error}"}
        return

    yield {
        "type": "status",
        "message": (
            f"Found {len(candidates)} candidates - verifying & enriching with RLM..."
        ),
    }

    matched = 0
    done = 0
    total = len(candidates)

    try:
        async for item in _stream_candidate_analyses(loop, candidates, parsed):
            done += 1
            if item.get("matches"):
                matched += 1

            yield item
            log.info(
                "[3/3] Progress %d/%d - matched=%d url=%s",
                done,
                total,
                matched,
                item["url"],
            )

            if done < total:
                yield {
                    "type": "status",
                    "message": f"Analyzed {done}/{total} - {matched} matched so far...",
                }
    except GeneratorExit:
        log.warning("run_webset cancelled after %d/%d results", done, total)
        raise

    total_elapsed = time.perf_counter() - pipeline_start
    log.info(
        "run_webset complete - matched=%d/%d total_time=%.2fs",
        matched,
        total,
        total_elapsed,
    )
    yield {"type": "done", "total": total, "matched": matched}


async def _parse_query(
    loop: asyncio.AbstractEventLoop,
    query: str,
) -> tuple[ParsedWebsetQuery | None, str | None]:
    log.info("[1/3] Parsing query with DSPy ChainOfThought")
    started = time.perf_counter()
    try:
        parsed = await loop.run_in_executor(None, lambda: parse_query(user_query=query))
    except Exception as exc:
        log.exception("[1/3] Query parsing failed: %s", exc)
        return None, str(exc)

    normalized = ParsedWebsetQuery(
        search_query=str(parsed.search_query),
        criteria=str(parsed.criteria),
        enrichment_fields=list(parsed.enrichment_fields or []),
    )
    log.info(
        "[1/3] Parsed in %.2fs - search_query=%r fields=%s",
        time.perf_counter() - started,
        normalized.search_query,
        normalized.enrichment_fields,
    )
    log.debug("[1/3] criteria=%s", normalized.criteria)
    return normalized, None


async def _search_candidates(
    loop: asyncio.AbstractEventLoop,
    search_query: str,
    count: int,
) -> tuple[list[Any] | None, str | None]:
    log.info("[2/3] Exa search - query=%r num_results=%d", search_query, count)
    started = time.perf_counter()
    try:
        search_results = await loop.run_in_executor(
            None,
            lambda: exa.search_and_contents(
                search_query,
                num_results=count,
                text=True,
                summary=True,
            ),
        )
    except Exception as exc:
        log.exception("[2/3] Exa search failed: %s", exc)
        return None, str(exc)

    candidates = list(search_results.results)
    log.info(
        "[2/3] Exa returned %d results in %.2fs",
        len(candidates),
        time.perf_counter() - started,
    )
    for index, result in enumerate(candidates, start=1):
        log.debug(
            "[2/3] [%d] %s content_len=%d",
            index,
            result.url,
            len((result.text or "")),
        )
    return candidates, None


async def _stream_candidate_analyses(
    loop: asyncio.AbstractEventLoop,
    candidates: list[Any],
    parsed: ParsedWebsetQuery,
) -> AsyncGenerator[dict, None]:
    log.info(
        "[3/3] Starting RLM analysis - concurrency=%d candidates=%d",
        RLM_CONCURRENCY,
        len(candidates),
    )
    semaphore = asyncio.Semaphore(RLM_CONCURRENCY)
    queue: asyncio.Queue[dict] = asyncio.Queue()
    tasks = [
        asyncio.create_task(_analyze_candidate(loop, semaphore, queue, candidate, parsed))
        for candidate in candidates
    ]
    log.info("[3/3] Dispatched %d RLM tasks", len(tasks))

    try:
        for _ in candidates:
            yield await queue.get()
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


async def _analyze_candidate(
    loop: asyncio.AbstractEventLoop,
    semaphore: asyncio.Semaphore,
    queue: asyncio.Queue[dict],
    candidate: Any,
    parsed: ParsedWebsetQuery,
) -> None:
    async with semaphore:
        content = ((candidate.text or candidate.summary or "")).strip()
        content_len = len(content)
        log.info("[3/3] RLM start - %s content_chars=%d", candidate.url, content_len)
        started = time.perf_counter()

        try:
            output = await loop.run_in_executor(
                None,
                lambda: analyze_result(
                    criteria=parsed.criteria,
                    enrichment_fields=parsed.enrichment_fields,
                    url=candidate.url,
                    title=candidate.title or "",
                    content=content,
                ),
            )
            elapsed = time.perf_counter() - started
            enrichments = normalize_enrichments(output.enrichments)
            if not isinstance(output.enrichments, dict) and not enrichments:
                log.warning(
                    "[3/3] Could not parse enrichments as JSON for %s: %r",
                    candidate.url,
                    output.enrichments,
                )
            log.info(
                "[3/3] RLM done - %s matches=%s confidence=%.2f elapsed=%.2fs",
                candidate.url,
                output.matches,
                clamp_confidence(output.confidence),
                elapsed,
            )
            log.debug("[3/3] reason=%s", output.reason)
            log.debug("[3/3] enrichments=%s", enrichments)

            item = {
                "type": "result",
                "url": candidate.url,
                "title": candidate.title or candidate.url,
                "matches": bool(output.matches),
                "reason": str(output.reason),
                "confidence": clamp_confidence(output.confidence),
                "enrichments": enrichments,
            }
        except Exception as exc:
            elapsed = time.perf_counter() - started
            log.exception("[3/3] RLM error after %.2fs - %s", elapsed, candidate.url)
            item = {
                "type": "result",
                "url": candidate.url,
                "title": candidate.title or candidate.url,
                "matches": False,
                "reason": f"Analysis error: {exc}",
                "confidence": 0.0,
                "enrichments": {},
            }

        await queue.put(item)
