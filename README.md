# Websets

An experiment in making a dupe of Exa Websets.

This repo is not the Exa product, and it is not trying to present itself as one. It is a small research prototype that explores the same core interaction:

- type a natural-language query
- turn it into entity criteria + enrichment fields
- search the web for candidate entities
- verify which candidates actually match
- stream the results into a spreadsheet-style UI

![Websets demo](images/demo.png)

Example query:

> YC AI startups that raised Series A in 2024

The app will try to:

- infer what counts as the target entity set
- generate search queries
- discover candidate companies from Exa + Brave
- verify each candidate against the criteria
- extract enrichment fields like founder, funding, location, and so on
- stream rows and updates into the browser as work completes

## Framing

The point of this project is experimentation, not product parity.

It is best understood as:

- a rough clone / dupe of the Exa Websets idea
- a playground for DSPy-based verification and enrichment
- a simple end-to-end app for testing search + extraction workflows

It is not:

- an official Exa integration beyond using Exa's APIs
- a polished production system
- a faithful reimplementation of Exa's internal architecture

## What is interesting here

The main experiment is using DSPy modules to do more than simple retrieval + one-shot extraction.

The pipeline separates the job into stages:

1. Parse the user query into entity type, criteria, enrichment fields, and seed searches.
2. Search the web to find candidate entities.
3. Verify each candidate against the requested criteria.
4. Enrich matched entities with structured fields.
5. Stream results live to the frontend.

This gives the app a shape that feels similar to Exa Websets, while keeping the internals easy to inspect and modify.

## Current stack

| Layer | Technology |
|---|---|
| Backend | FastAPI, uvicorn, WebSocket streaming |
| Pipeline | Python, DSPy |
| Search | Exa API, Brave Search API |
| Default model family | OpenAI GPT |
| Current default model | `openai/gpt-5.4-nano` |
| Frontend | React, Vite, Tailwind CSS |
| Package managers | `uv` for Python, `bun` for frontend |

## How it works

```text
User query
  ->
Parse query into:
  entity_type, criteria, enrichment_fields, seed_queries
  ->
Search Exa + Brave
  ->
Extract candidate entities
  ->
Deduplicate
  ->
Verify each candidate against the criteria
  ->
Enrich matched entities
  ->
Stream proposal updates over WebSocket
  ->
Render spreadsheet UI in the browser
```

## UI

The frontend is intentionally simple:

- left side: live results table
- right side: query, editable criteria, editable enrichment fields, count control, run/stop controls, and cost tracking

Each row represents one candidate entity. Criteria and enrichment fields become dynamic columns. Clicking a cell opens the detailed evidence view.

## Cost tracking

The app tracks:

- current run cost
- all-time cost
- cost breakdown by source

Today that includes:

- OpenAI model usage
- Exa search requests
- Exa content fetches
- Brave search requests

The all-time ledger is stored locally in `pipeline/usage_totals.json` and ignored by git.

## Running locally

### Development

Backend:

```bash
uvicorn main:app --reload --port 8000
```

Frontend:

```bash
cd frontend
bun run dev
```

Then open:

```text
http://localhost:5173
```

### Production-style local run

Build the frontend:

```bash
cd frontend
bun run build
```

Then serve everything from FastAPI:

```bash
uvicorn main:app --port 8000
```

Open:

```text
http://localhost:8000
```

## Environment

Create a `.env` file with:

```env
EXA_API_KEY=...
OPENAI_API_KEY=...
BRAVE_API_KEY=...

# optional if you want to use the alternate model family from the backend
ANTHROPIC_API_KEY=...
```

Notes:

- `EXA_API_KEY` is required
- `OPENAI_API_KEY` is required for the current default setup
- `BRAVE_API_KEY` is optional but improves discovery breadth
- `ANTHROPIC_API_KEY` is only needed if you intentionally switch the backend model family

## Repo layout

```text
websets/
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   ├── lib/
│   │   └── App.tsx
│   └── package.json
├── pipeline/
│   ├── costs.py
│   ├── models.py
│   ├── orchestrator.py
│   ├── runtime.py
│   ├── settings.py
│   ├── signatures.py
│   └── utils.py
├── main.py
├── pyproject.toml
└── README.md
```

## Caveats

- Search and extraction quality are highly dependent on the underlying model and search results.
- This is a prototype. Expect rough edges.
- The implementation is intentionally small and inspectable, not deeply optimized.
- "Dupe" here means copying the workflow shape, not reproducing Exa's actual internals.

## Summary

If you want the shortest description of this repo:

> It is an experiment in building a rough Exa Websets dupe with FastAPI, React, DSPy, Exa, and Brave.
