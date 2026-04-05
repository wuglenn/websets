import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, Search, ChevronRight, ExternalLink, Square } from 'lucide-react'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

const cn = (...args: Parameters<typeof clsx>) => twMerge(clsx(...args))

// ── Types ──────────────────────────────────────────────────────────────────

type ParsedEvent = {
  type: 'parsed'
  search_query: string
  criteria: string
  enrichment_fields: string[]
}

type ResultRow = {
  url: string
  title: string
  matches: boolean
  reason: string
  confidence: number
  enrichments: Record<string, string | null>
}

type Phase = 'idle' | 'running' | 'done' | 'error'

function normalizeColumnKey(value: string) {
  return value.trim().toLowerCase()
}

const RESERVED_COLUMN_KEYS = new Set(
  ['#', 'title', 'url', 'match', 'confidence', 'reason'].map(normalizeColumnKey)
)

function mergeEnrichmentColumns(existing: string[], incoming: string[]) {
  const merged = [...existing]
  const seen = new Set(existing.map(normalizeColumnKey))

  for (const raw of incoming) {
    const col = String(raw ?? '').trim()
    if (!col) continue

    const key = normalizeColumnKey(col)
    if (RESERVED_COLUMN_KEYS.has(key) || seen.has(key)) continue

    seen.add(key)
    merged.push(col)
  }

  return merged
}

function getEnrichmentValue(
  enrichments: Record<string, string | null> | undefined,
  column: string
) {
  if (!enrichments) return undefined
  if (column in enrichments) return enrichments[column]

  const target = normalizeColumnKey(column)
  for (const [key, value] of Object.entries(enrichments)) {
    if (normalizeColumnKey(key) === target) return value
  }

  return undefined
}

// ── Tiny UI primitives ─────────────────────────────────────────────────────

function Badge({ match }: { match: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[3px] px-[6px] py-[2px] text-[11px] font-semibold tracking-wide',
        match
          ? 'bg-green-50 text-green-700 ring-1 ring-inset ring-green-200'
          : 'bg-red-50 text-red-600 ring-1 ring-inset ring-red-200'
      )}
    >
      {match ? 'Match' : 'Skip'}
    </span>
  )
}

function ConfidenceBar({ value }: { value: number }) {
  const pct = Math.round(value * 100)
  return (
    <div className="flex items-center gap-1.5">
      <div className="h-[3px] w-16 rounded-full bg-gray-100 overflow-hidden flex-shrink-0">
        <div
          className={cn(
            'h-full rounded-full transition-all duration-500',
            value >= 0.7 ? 'bg-green-500' : value >= 0.4 ? 'bg-amber-400' : 'bg-red-400'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[11px] tabular-nums text-gray-400">{pct}%</span>
    </div>
  )
}

// ── Main App ───────────────────────────────────────────────────────────────

export default function App() {
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(10)
  const [phase, setPhase] = useState<Phase>('idle')
  const [statusMsg, setStatusMsg] = useState('')
  const [parsed, setParsed] = useState<ParsedEvent | null>(null)
  const [results, setResults] = useState<ResultRow[]>([])
  const [enrichCols, setEnrichCols] = useState<string[]>([])
  const [stats, setStats] = useState({ matched: 0, total: 0 })

  const wsRef = useRef<WebSocket | null>(null)
  const queryRef = useRef(query)
  queryRef.current = query

  // ── WebSocket ────────────────────────────────────────────────────────────

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return wsRef.current

    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    // In dev, Vite proxies /ws → localhost:8000; in prod, same host serves both
    const ws = new WebSocket(`${proto}://${location.host}/ws`)

    ws.onmessage = (e) => {
      const ev = JSON.parse(e.data)
      switch (ev.type) {
        case 'status':
          setStatusMsg(ev.message)
          break
        case 'parsed':
          setParsed(ev)
          setEnrichCols((prev) => mergeEnrichmentColumns(prev, ev.enrichment_fields ?? []))
          break
        case 'result': {
          const row: ResultRow = ev
          setResults((prev) => [...prev, row])
          setStats((s) => ({
            total: s.total + 1,
            matched: s.matched + (row.matches ? 1 : 0),
          }))
          setEnrichCols((prev) =>
            mergeEnrichmentColumns(prev, Object.keys(row.enrichments ?? {}))
          )
          break
        }
        case 'done':
          setPhase('done')
          setStatusMsg(`Done — ${ev.matched} matched out of ${ev.total}`)
          break
        case 'error':
          setPhase('error')
          setStatusMsg(`Error: ${ev.message}`)
          break
      }
    }

    ws.onerror = () => {
      setPhase('error')
      setStatusMsg('WebSocket connection error.')
    }

    ws.onclose = () => {
      // If the socket closes while we're still running, the user stopped it
      setPhase((prev) => {
        if (prev === 'running') {
          setStatusMsg('Stopped.')
          return 'done'
        }
        return prev
      })
    }

    wsRef.current = ws
    return ws
  }, [])

  useEffect(() => {
    connect()
    return () => wsRef.current?.close()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Run ──────────────────────────────────────────────────────────────────

  const run = useCallback(() => {
    if (!query.trim() || phase === 'running') return

    // Reset state
    setPhase('running')
    setStatusMsg('Connecting…')
    setParsed(null)
    setResults([])
    setEnrichCols([])
    setStats({ matched: 0, total: 0 })

    const send = (ws: WebSocket) => {
      ws.send(JSON.stringify({ query: query.trim(), count }))
    }

    const ws = connect()
    if (ws.readyState === WebSocket.OPEN) {
      send(ws)
    } else {
      ws.addEventListener('open', () => send(ws), { once: true })
    }
  }, [query, count, phase, connect])

  const stop = useCallback(() => {
    wsRef.current?.close()
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run()
    if (e.key === 'Escape') stop()
  }

  // ── Render ───────────────────────────────────────────────────────────────

  const isRunning = phase === 'running'

  return (
    <div className="min-h-screen bg-white flex flex-col">
      {/* ── Toolbar ──────────────────────────────────────────────────────── */}
      <header className="border-b border-gray-200 bg-white sticky top-0 z-20">
        <div className="max-w-[1400px] mx-auto px-4 h-12 flex items-center gap-3">
          <span className="text-[13px] font-semibold text-gray-800 mr-1 tracking-tight">
            Websets
          </span>

          {/* Query input */}
          <div className="relative flex-1 max-w-xl">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 size-3.5 pointer-events-none" />
            <textarea
              rows={1}
              className={cn(
                'w-full resize-none rounded-md border border-gray-200 bg-gray-50 pl-8 pr-3 py-[7px]',
                'text-[13px] leading-snug placeholder-gray-400 text-gray-800',
                'focus:outline-none focus:ring-1 focus:ring-gray-300 focus:border-gray-300',
                'transition-colors overflow-hidden'
              )}
              placeholder='e.g. "Y Combinator AI startups that raised Series A in 2024"'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              onInput={(e) => {
                const t = e.currentTarget
                t.style.height = 'auto'
                t.style.height = `${t.scrollHeight}px`
              }}
            />
          </div>

          {/* Count */}
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <span className="text-[11px] text-gray-400 font-medium">Results</span>
            <input
              type="number"
              min={1}
              max={50}
              value={count}
              onChange={(e) => setCount(Math.max(1, Math.min(50, +e.target.value || 10)))}
              className={cn(
                'w-14 rounded-md border border-gray-200 bg-gray-50 px-2 py-[7px]',
                'text-[13px] text-center text-gray-800',
                'focus:outline-none focus:ring-1 focus:ring-gray-300',
                '[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none',
                '[&::-webkit-inner-spin-button]:appearance-none'
              )}
            />
          </div>

          {/* Run / Stop button */}
          {isRunning ? (
            <button
              onClick={stop}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-[7px]',
                'bg-red-500 text-white text-[13px] font-medium',
                'hover:bg-red-600 transition-colors flex-shrink-0'
              )}
            >
              <Square className="size-3 fill-current" />
              Stop
            </button>
          ) : (
            <button
              onClick={run}
              disabled={!query.trim()}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-[7px]',
                'bg-gray-900 text-white text-[13px] font-medium',
                'hover:bg-gray-700 transition-colors',
                'disabled:opacity-40 disabled:cursor-not-allowed',
                'flex-shrink-0'
              )}
            >
              Search
            </button>
          )}

          {/* Status */}
          {statusMsg && (
            <span
              className={cn(
                'ml-1 text-[12px] truncate max-w-[260px] flex-shrink',
                phase === 'error' ? 'text-red-500' : 'text-gray-400'
              )}
            >
              {statusMsg}
            </span>
          )}
        </div>
      </header>

      {/* ── Criteria strip ───────────────────────────────────────────────── */}
      {parsed && (
        <div className="border-b border-gray-100 bg-gray-50/60 px-4 py-2">
          <div className="max-w-[1400px] mx-auto flex items-start gap-4 flex-wrap text-[12px]">
            <CriteriaChip label="Search" value={parsed.search_query} />
            <ChevronRight className="size-3.5 text-gray-300 mt-[3px] flex-shrink-0" />
            <CriteriaChip label="Criteria" value={parsed.criteria} />
            {parsed.enrichment_fields.length > 0 && (
              <>
                <ChevronRight className="size-3.5 text-gray-300 mt-[3px] flex-shrink-0" />
                <CriteriaChip
                  label="Enrich"
                  value={parsed.enrichment_fields.join(' · ')}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Body ─────────────────────────────────────────────────────────── */}
      <main className="flex-1 overflow-auto">
        {results.length === 0 && phase === 'idle' && (
          <div className="flex flex-col items-center justify-center h-64 text-gray-300 select-none">
            <span className="text-[13px]">Enter a query above and press Search.</span>
          </div>
        )}

        {results.length === 0 && phase === 'running' && (
          <div className="flex items-center justify-center h-64">
            <Loader2 className="size-5 animate-spin text-gray-300" />
          </div>
        )}

        {results.length > 0 && (
          <ResultsTable
            results={results}
            enrichCols={enrichCols}
            stats={stats}
            phase={phase}
          />
        )}
      </main>
    </div>
  )
}

// ── Criteria chip ──────────────────────────────────────────────────────────

function CriteriaChip({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-1.5 min-w-0">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 flex-shrink-0">
        {label}
      </span>
      <span className="text-gray-600 leading-snug">{value}</span>
    </div>
  )
}

// ── Results table ──────────────────────────────────────────────────────────

function ResultsTable({
  results,
  enrichCols,
  stats,
  phase,
}: {
  results: ResultRow[]
  enrichCols: string[]
  stats: { matched: number; total: number }
  phase: Phase
}) {
  const fixedCols = ['#', 'Title', 'URL', 'Match', 'Confidence', 'Reason'] as const

  return (
    <div className="overflow-auto">
      <table className="w-full text-[13px] border-collapse min-w-[800px]">
        <thead className="sticky top-0 z-10">
          <tr className="bg-gray-50 border-b border-gray-200">
            {/* Row number */}
            <th className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider w-10 border-r border-gray-100">
              #
            </th>
            <th className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider min-w-[180px] max-w-[240px]">
              Title
            </th>
            <th className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider min-w-[140px] max-w-[200px]">
              URL
            </th>
            <th className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider w-20">
              Match
            </th>
            <th className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider w-28">
              Confidence
            </th>
            <th className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider min-w-[220px]">
              Reason
            </th>
            {enrichCols.map((col) => (
              <th
                key={col}
                className="px-3 py-2 text-left text-[11px] font-semibold text-gray-400 uppercase tracking-wider min-w-[120px] max-w-[200px] border-l border-gray-100"
              >
                {col}
              </th>
            ))}
          </tr>
          {/* Stats sub-row */}
          <tr className="bg-white border-b border-gray-100">
            <td
              colSpan={fixedCols.length + enrichCols.length}
              className="px-3 py-1"
            >
              <span className="text-[11px] text-gray-400">
                <span className="font-semibold text-green-600">{stats.matched}</span> matched /{' '}
                <span className="font-semibold text-gray-600">{stats.total}</span> analyzed
                {phase === 'running' && (
                  <span className="ml-2 inline-flex items-center gap-1 text-gray-400">
                    <Loader2 className="size-3 animate-spin" /> running
                  </span>
                )}
                {phase === 'done' && (
                  <span className="ml-2 text-gray-300">· complete</span>
                )}
              </span>
            </td>
          </tr>
        </thead>
        <tbody>
          {results.map((row, i) => (
            <ResultRowComp key={row.url + i} row={row} index={i} enrichCols={enrichCols} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Result row ─────────────────────────────────────────────────────────────

function ResultRowComp({
  row,
  index,
  enrichCols,
}: {
  row: ResultRow
  index: number
  enrichCols: string[]
}) {
  const hostname = (() => {
    try { return new URL(row.url).hostname.replace(/^www\./, '') }
    catch { return row.url }
  })()

  return (
    <tr
      className={cn(
        'border-b border-gray-100 transition-colors group',
        'animate-[fadeIn_0.2s_ease_both]',
        row.matches
          ? 'bg-white hover:bg-green-50/40'
          : 'bg-white opacity-55 hover:opacity-80 hover:bg-gray-50/50'
      )}
    >
      {/* Row # */}
      <td className="px-3 py-2.5 text-[11px] text-gray-300 tabular-nums border-r border-gray-100 align-top">
        {index + 1}
      </td>

      {/* Title */}
      <td className="px-3 py-2.5 align-top max-w-[240px]">
        <span className="line-clamp-2 font-medium text-gray-800 leading-snug">
          {row.title}
        </span>
      </td>

      {/* URL */}
      <td className="px-3 py-2.5 align-top max-w-[200px]">
        <a
          href={row.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-gray-400 hover:text-blue-600 transition-colors group/link"
        >
          <span className="truncate block max-w-[150px] text-[12px]">{hostname}</span>
          <ExternalLink className="size-3 flex-shrink-0 opacity-0 group-hover/link:opacity-100 transition-opacity" />
        </a>
      </td>

      {/* Match badge */}
      <td className="px-3 py-2.5 align-top">
        <Badge match={row.matches} />
      </td>

      {/* Confidence */}
      <td className="px-3 py-2.5 align-top">
        <ConfidenceBar value={row.confidence} />
      </td>

      {/* Reason */}
      <td className="px-3 py-2.5 align-top text-gray-500 leading-snug max-w-[300px]">
        <span className="line-clamp-2">{row.reason}</span>
      </td>

      {/* Enrichment columns */}
      {enrichCols.map((col) => {
        const val = getEnrichmentValue(row.enrichments, col)
        return (
          <td
            key={col}
            className="px-3 py-2.5 align-top text-gray-600 border-l border-gray-100 max-w-[200px]"
          >
            {val != null && String(val) !== 'null' && String(val).trim() !== '' ? (
              <span className="line-clamp-2 text-[12px]">{String(val)}</span>
            ) : (
              <span className="text-gray-200">—</span>
            )}
          </td>
        )
      })}
    </tr>
  )
}
