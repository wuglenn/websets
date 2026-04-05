"""
FastAPI server — serves the web UI and exposes a WebSocket streaming endpoint.

Run with:
    uvicorn main:app --reload --port 8000
"""
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from pipeline import run_webset
from pipeline.settings import DEFAULT_RESULT_COUNT, MAX_RESULT_COUNT

app = FastAPI(title="Websets")

STATIC = Path(__file__).parent / "static"
STATIC.mkdir(exist_ok=True)

# Vite builds assets to static/assets/ and references them as /assets/…
if (STATIC / "assets").exists():
    app.mount("/assets", StaticFiles(directory=STATIC / "assets"), name="assets")


@app.get("/", response_class=HTMLResponse)
async def index():
    return (STATIC / "index.html").read_text(encoding="utf-8")


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            data = await websocket.receive_json()

            query = str(data.get("query", "")).strip()
            try:
                count = max(
                    1,
                    min(
                        MAX_RESULT_COUNT,
                        int(data.get("count", DEFAULT_RESULT_COUNT)),
                    ),
                )
            except (TypeError, ValueError):
                count = DEFAULT_RESULT_COUNT

            if not query:
                await websocket.send_json(
                    {"type": "error", "message": "Query cannot be empty."}
                )
                continue

            async for event in run_webset(query, count):
                await websocket.send_json(event)

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "message": str(exc)})
        except Exception:
            pass
