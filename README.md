# Websets

A better version of [Exa's Websets](https://exa.ai/docs/websets/api-guide) — natural language → curated web entity sets, streamed in real time.

Given a query like _"Y Combinator AI startups that raised Series A in 2024"_, the pipeline searches the live web, verifies each result actually matches your criteria, and extracts structured enrichment data. Results stream to the browser as they finish.

The key differentiator from Exa's product is the use of **DSPy RLMs (Recursive Language Models)** for verification and enrichment. Instead of stuffing entire web pages into a prompt — which degrades model quality at scale ("context rot") — RLMs store page content as a variable in a sandboxed Python REPL and let the model write code to navigate it recursively, spawning cheaper sub-LM calls as needed.

## Stack

| Layer | Technology |
|---|---|
| Pipeline | Python, [DSPy](https://dspy.ai) (`ChainOfThought` + `RLM`) |
| Search | [Exa](https://exa.ai) `search_and_contents` + [Brave Search API](https://brave.com/search/api/) |
| Primary LM | `claude-sonnet-4-6` (strong coding ability, best for RLM) |
| Sub-LM | `claude-haiku-4-5` (recursive sub-calls — faster, cheaper) |
| Backend | FastAPI + uvicorn, WebSocket streaming |
| Frontend | React + Vite + Tailwind CSS, Geist font |
| Runtime | Python via `uv`, JS via `bun` |

## How it works

```
User query
  │
  ▼
DSPy ChainOfThought          Parse into: search_query, criteria, enrichment_fields
  │
  ▼
Exa search_and_contents      Semantic search → up to 50 results with full page text
  │
  ▼
DSPy RLM × N (parallel)      For each result:
  │  ├─ verify: does this page actually match the criteria?
  │  ├─ enrich: extract requested fields (founder, funding, location, …)
  │  └─ sub-LM handles recursive context navigation without context rot
  │
  ▼
WebSocket stream              Results pushed to browser as each RLM call completes
  │
  ▼
React spreadsheet UI          Rows appear live; enrichment fields become dynamic columns
```

## UI

After a search completes, results appear as a live-updating spreadsheet. Each row is one candidate entity discovered by Exa + Brave. Columns to the right show per-criterion verdicts and enrichment values extracted by the RLM pipeline.

```
┌────┬──────────────────────────────────────┬──────────────────────┬────────────────────┬──────────────────┬────────────────┐
│  # │ Result                               │ AI/ML company        │ YC-backed          │ Founder          │ Total Raised   │
├────┼──────────────────────────────────────┼──────────────────────┼────────────────────┼──────────────────┼────────────────┤
│  1 │ Cohere                               │ ✅ Match  ████░ 82%  │ ✅ Match  ███░ 76% │ Aidan Gomez      │ $445M          │
│    │ 3 evidence · cohere.com ↗            │                      │                    │                  │                │
│    │ Enterprise LLM platform for…         │                      │                    │                  │                │
├────┼──────────────────────────────────────┼──────────────────────┼────────────────────┼──────────────────┼────────────────┤
│  2 │ Perplexity AI                        │ ✅ Match  █████ 91%  │ ⚪ Skip   ██░░ 45% │ Aravind Srinivas │ $165M          │
│    │ 5 evidence · perplexity.ai ↗         │                      │                    │                  │                │
│    │ Search engine backed by investors…   │                      │                    │                  │                │
├────┼──────────────────────────────────────┼──────────────────────┼────────────────────┼──────────────────┼────────────────┤
│  3 │ Cognition                            │ ✅ Match  ████░ 88%  │ ✅ Match  ████ 84% │ Scott Wu         │ $175M          │
│    │ 2 evidence · cognition.ai ↗          │                      │                    │                  │                │
│    │ AI coding agent (Devin) for…         │                      │                    │                  │                │
├────┼──────────────────────────────────────┼──────────────────────┼────────────────────┼──────────────────┼────────────────┤
│  4 │ Harvey                               │ ⏳ Checking…         │ ⏳ Checking…       │ —                │ —              │
│    │ 1 evidence · harvey.ai ↗             │                      │                    │                  │                │
│    │ Legal AI platform used by Am…        │                      │                    │                  │                │
└────┴──────────────────────────────────────┴──────────────────────┴────────────────────┴──────────────────┴────────────────┘
```

**Column layout:**
- **Result** (leftmost) — entity name, domain link, evidence count, and summary drawn from real Exa/Brave search hits
- **Criteria columns** — one column per match criterion; each cell shows a Match/Skip badge with a confidence bar
- **Enrichment columns** — one column per requested field; values extracted from live web evidence

> **Note on "Discovery Searches":** The chips shown in the header panel are the *input* search queries sent to Exa and Brave — not the results. The actual results (web pages, snippets, titles) are fetched in the background and surfaced as evidence inside each row.

## Running

**Dev** (hot reload on both ends):
```bash
# Terminal 1 — backend
uvicorn main:app --reload --port 8000

# Terminal 2 — frontend (proxies /ws → :8000)
cd frontend && bun run dev
# open http://localhost:5173
```

**Production** (FastAPI serves everything):
```bash
cd frontend && bun run build   # outputs to ../static/
uvicorn main:app --port 8000
# open http://localhost:8000
```

## Environment

```env
ANTHROPIC_API_KEY=...
EXA_API_KEY=...
BRAVE_API_KEY=...    # optional; enables Brave Search alongside Exa
OPENAI_API_KEY=...   # optional; enables GPT model family
```

## Project structure

```
websets/
├── pipeline/
│   ├── orchestrator.py          # Async parse → search → analyze streaming flow
│   ├── runtime.py               # Shared Exa + Brave + DSPy clients/modules
│   ├── signatures.py            # DSPy ParseQuery / AnalyzeResult signatures
│   ├── models.py                # Normalized pipeline data containers
│   ├── utils.py                 # Output normalization helpers
│   └── settings.py              # Env loading, logging, shared constants
├── main.py                      # FastAPI server + WebSocket /ws endpoint
├── frontend/
│   ├── src/
│   │   └── App.tsx              # Spreadsheet UI, WebSocket client, streaming state
│   └── package.json             # JS deps (bun)
├── static/                      # Vite build output (served by FastAPI in production)
├── pyproject.toml               # Python deps (uv)
└── .env                         # API keys (gitignored)
```
