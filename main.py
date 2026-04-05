"""
FastAPI server — serves the web UI and exposes a WebSocket streaming endpoint.

Run with:
    uvicorn main:app --reload --port 8000

WebSocket message protocol:
  Client → Server:
    {
      "query": str,
      "count": int,                         // optional, default 10
      "model_family": str,                  // optional, "claude" | "gpt"
      "criteria": list[str],                // optional override
      "enrichment_fields": list[str]        // optional override
    }

  Server → Client (streaming events):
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
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from pipeline import parse_webset_query, run_webset
from pipeline.costs import UsageRecorder, get_cost_totals, summarize_cost_state
from pipeline.runtime import create_modules
from pipeline.settings import DEFAULT_RESULT_COUNT, DEFAULT_MODEL_FAMILY, MAX_RESULT_COUNT


class ParseRequest(BaseModel):
    query: str
    model_family: str = DEFAULT_MODEL_FAMILY

app = FastAPI(title="Websets")

STATIC = Path(__file__).parent / "static"
STATIC.mkdir(exist_ok=True)

# Vite builds assets to static/assets/ and references them as /assets/…
if (STATIC / "assets").exists():
    app.mount("/assets", StaticFiles(directory=STATIC / "assets"), name="assets")


@app.get("/", response_class=HTMLResponse)
async def index():
    return (STATIC / "index.html").read_text(encoding="utf-8")


@app.post("/api/parse")
async def parse_endpoint(payload: ParseRequest):
    query = payload.query.strip()
    if not query:
        return {
            "entity_type": "",
            "criteria": [],
            "enrichment_fields": [],
            "seed_queries": [],
            "request_cost_usd": 0.0,
            "all_time_cost_usd": float(get_cost_totals().get("total_cost_usd", 0.0)),
            "all_time_breakdown": summarize_cost_state(get_cost_totals())["breakdown"],
        }

    usage_recorder = UsageRecorder()
    parsed = await parse_webset_query(
        query=query,
        model_family=payload.model_family.strip() or DEFAULT_MODEL_FAMILY,
        modules=create_modules(
            payload.model_family.strip() or DEFAULT_MODEL_FAMILY,
            usage_recorder=usage_recorder,
        ),
    )
    totals = summarize_cost_state(get_cost_totals())
    return {
        **parsed,
        "request_cost_usd": float(usage_recorder.snapshot().get("current_run_cost_usd", 0.0)),
        "all_time_cost_usd": totals["total_cost_usd"],
        "all_time_breakdown": totals["breakdown"],
    }


@app.get("/api/costs")
async def costs_endpoint():
    totals = summarize_cost_state(get_cost_totals())
    return {
        "all_time_cost_usd": totals["total_cost_usd"],
        "all_time_tokens": totals["total_tokens"],
        "all_time_breakdown": totals["breakdown"],
    }


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            data = await websocket.receive_json()

            query = str(data.get("query", "")).strip()
            if not query:
                await websocket.send_json(
                    {"type": "error", "message": "Query cannot be empty."}
                )
                continue

            try:
                count = max(1, min(MAX_RESULT_COUNT, int(data.get("count", DEFAULT_RESULT_COUNT))))
            except (TypeError, ValueError):
                count = DEFAULT_RESULT_COUNT

            model_family = str(data.get("model_family", DEFAULT_MODEL_FAMILY)).strip() or DEFAULT_MODEL_FAMILY

            # Optional user overrides for criteria / enrichment fields
            raw_criteria = data.get("criteria")
            criteria_override: list[str] | None = None
            if isinstance(raw_criteria, list) and raw_criteria:
                criteria_override = [str(c) for c in raw_criteria if str(c).strip()]

            raw_fields = data.get("enrichment_fields")
            enrichment_override: list[str] | None = None
            if isinstance(raw_fields, list) and raw_fields:
                enrichment_override = [str(f) for f in raw_fields if str(f).strip()]

            async for event in run_webset(
                query=query,
                count=count,
                model_family=model_family,
                criteria_override=criteria_override,
                enrichment_override=enrichment_override,
            ):
                await websocket.send_json(event)

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "message": str(exc)})
        except Exception:
            pass
