import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Search, ExternalLink, Square, Plus, X } from 'lucide-react'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

const cn = (...args: Parameters<typeof clsx>) => twMerge(clsx(...args))

// ── Types ──────────────────────────────────────────────────────────────────

type ParsedEvent = {
  type: 'parsed'
  entity_type: string
  criteria: string[]
  enrichment_fields: string[]
  seed_queries: string[]
}

type ParsePreview = Omit<ParsedEvent, 'type'> & {
  request_cost_usd?: number
  all_time_cost_usd?: number
  all_time_breakdown?: CostBreakdownItem[]
}

type CostBreakdownItem = {
  source: string
  call_count: number
  total_tokens: number
  cost_usd: number
}

type CostEvent = {
  type: 'cost'
  current_run_cost_usd: number
  all_time_cost_usd: number
  current_run_breakdown?: CostBreakdownItem[]
  all_time_breakdown?: CostBreakdownItem[]
}

type ArticleRef = {
  url: string
  title: string
}

type EvidenceItem = {
  url: string
  title: string
  snippet: string
  source: string
}

type CriterionResult = {
  verdict: string
  confidence: number
  reasoning: string
  articles?: ArticleRef[]
}

type EnrichmentEntry = {
  value: string | null
  articles?: ArticleRef[]
}

type ProposalRow = {
  proposal_id: string
  name: string
  url: string
  description: string
  evidence?: EvidenceItem[]
  entity_type: string
  status: 'pending' | 'matched' | 'rejected' | 'uncertain' | 'error'
  confidence: number
  criteria_results: Record<string, CriterionResult>
  enrichments: Record<string, EnrichmentEntry | string | null>
}

type Phase = 'idle' | 'running' | 'done' | 'error'
type CellModalState =
  | { type: 'result'; proposalId: string }
  | { type: 'criterion'; proposalId: string; criterion: string }
  | { type: 'enrichment'; proposalId: string; field: string }
  | null

const MAX_RESULT_COUNT = 50
const PARSE_DEBOUNCE_MS = 500
const MODEL_FAMILY = 'gpt'

// ── Helpers ────────────────────────────────────────────────────────────────

function normalizeKey(value: string) {
  return value.trim().toLowerCase()
}

function mergeColumns(existing: string[], incoming: string[]): string[] {
  const seen = new Set(existing.map(normalizeKey))
  const merged = [...existing]
  for (const raw of incoming) {
    const col = String(raw ?? '').trim()
    if (!col) continue
    const key = normalizeKey(col)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(col)
  }
  return merged
}

function getEnrichValue(
  enrichments: Record<string, EnrichmentEntry | string | null> | undefined,
  column: string,
): EnrichmentEntry | undefined {
  if (!enrichments) return undefined

  const normalizeEntry = (value: EnrichmentEntry | string | null | undefined): EnrichmentEntry | undefined => {
    if (value == null) return undefined
    if (typeof value === 'string') return { value, articles: [] }
    return {
      value: value.value ?? null,
      articles: Array.isArray(value.articles) ? value.articles : [],
    }
  }

  if (column in enrichments) return normalizeEntry(enrichments[column])
  const target = normalizeKey(column)
  for (const [k, v] of Object.entries(enrichments)) {
    if (normalizeKey(k) === target) return normalizeEntry(v)
  }
  return undefined
}

function getCriterionResult(
  criteria_results: Record<string, CriterionResult> | undefined,
  criterion: string,
): CriterionResult | undefined {
  if (!criteria_results) return undefined

  const normalizeResult = (value: CriterionResult | undefined): CriterionResult | undefined => {
    if (!value) return undefined
    return {
      verdict: value.verdict ?? '',
      confidence: value.confidence ?? 0,
      reasoning: value.reasoning ?? '',
      articles: Array.isArray(value.articles) ? value.articles : [],
    }
  }

  if (criterion in criteria_results) return normalizeResult(criteria_results[criterion])
  const target = normalizeKey(criterion)
  for (const [k, v] of Object.entries(criteria_results)) {
    if (normalizeKey(k) === target) return normalizeResult(v)
  }
  return undefined
}

function articleLabel(article: ArticleRef) {
  if (article.title?.trim()) return article.title.trim()
  try {
    return new URL(article.url).hostname.replace(/^www\./, '')
  } catch {
    return article.url
  }
}

function countLabel(count: number, noun = 'source') {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function formatUsd(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '$0.00'
  if (value < 1) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

function sourceLabel(source: string) {
  switch (source) {
    case 'exa/search':
      return 'Exa search'
    case 'exa/get_contents':
      return 'Exa contents'
    case 'brave/search':
      return 'Brave search'
    case 'openai/gpt-5.4-nano':
      return 'GPT-5.4-nano'
    default:
      return source
  }
}

// ── Tiny UI primitives ─────────────────────────────────────────────────────

function StatusDot({ status }: { status: ProposalRow['status'] }) {
  const styles: Record<string, string> = {
    matched: 'bg-green-500',
    rejected: 'bg-red-400',
    uncertain: 'bg-amber-400',
    pending: 'bg-gray-200',
    error: 'bg-red-300',
  }
  return (
    <span
      className={cn('inline-block size-1.5 rounded-full flex-shrink-0', styles[status] ?? styles.pending)}
    />
  )
}

function SourceList({ articles }: { articles?: ArticleRef[] }) {
  if (!articles?.length) {
    return <p className="text-[12px] text-gray-400">No sources attached.</p>
  }

  return (
    <div className="mt-3 flex flex-col gap-2">
      {articles.map((article, idx) => (
        <a
          key={`${article.url}-${idx}`}
          href={article.url}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg border border-gray-200 px-3 py-2 text-[12px] text-gray-600 transition-colors hover:border-blue-200 hover:text-blue-600"
        >
          <span className="flex items-center gap-2">
            <ExternalLink className="size-3 flex-shrink-0" />
            <span className="truncate font-medium">{articleLabel(article)}</span>
          </span>
          {article.url && (
            <span className="mt-1 block truncate text-[11px] text-gray-400">{article.url}</span>
          )}
        </a>
      ))}
    </div>
  )
}

function CostBreakdownList({
  items,
  emptyLabel,
}: {
  items: CostBreakdownItem[]
  emptyLabel: string
}) {
  if (!items.length) {
    return <p className="text-[11px] text-gray-400">{emptyLabel}</p>
  }

  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <div key={item.source} className="flex items-start justify-between gap-3 text-[11px]">
          <div className="min-w-0">
            <div className="truncate text-gray-600">{sourceLabel(item.source)}</div>
            <div className="text-[10px] text-gray-400">
              {item.call_count} call{item.call_count === 1 ? '' : 's'}
            </div>
          </div>
          <div className="flex-shrink-0 tabular-nums text-gray-700">
            {formatUsd(item.cost_usd)}
          </div>
        </div>
      ))}
    </div>
  )
}

function ResultCellContent({ row }: { row: ProposalRow }) {
  const hostname = (() => {
    try { return new URL(row.url).hostname.replace(/^www\./, '') }
    catch { return row.url }
  })()
  const sourceCount = row.evidence?.length ?? 0

  return (
    <div className="flex items-start gap-1.5">
      <StatusDot status={row.status} />
      <div className="min-w-0">
        <span className="block truncate font-medium leading-snug text-gray-800">{row.name}</span>
        {hostname && <span className="block truncate text-[11px] text-gray-400">{hostname}</span>}
        <span className="mt-1 block text-[10px] text-gray-400">{countLabel(sourceCount)}</span>
      </div>
    </div>
  )
}

function VerdictCell({ result, pending }: { result?: CriterionResult; pending: boolean }) {
  if (pending) {
    return <Loader2 className="size-3 animate-spin text-gray-300" />
  }
  if (!result) {
    return <span className="text-gray-200 text-[12px]">—</span>
  }

  const v = normalizeKey(result.verdict ?? '')
  const isYes = v === 'yes' || v === 'matched'
  const isNo = v === 'no' || v === 'rejected'
  const pct = Math.round((result.confidence ?? 0) * 100)

  return (
    <div className="flex flex-col gap-1">
      <span
        className={cn(
          'text-[11px] font-semibold',
          isYes ? 'text-green-600' : isNo ? 'text-red-500' : 'text-amber-500',
        )}
      >
        {isYes ? '✓ Match' : isNo ? '✗ No match' : '? Uncertain'}
      </span>
      <div className="flex items-center gap-1">
        <div className="h-[3px] w-12 rounded-full bg-gray-100 overflow-hidden">
          <div
            className={cn(
              'h-full rounded-full',
              isYes ? 'bg-green-500' : isNo ? 'bg-red-400' : 'bg-amber-400',
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="text-[10px] tabular-nums text-gray-400">{pct}%</span>
      </div>
      <span className="text-[10px] text-gray-400">{countLabel(result.articles?.length ?? 0)}</span>
    </div>
  )
}

function EnrichmentCellContent({ entry }: { entry?: EnrichmentEntry }) {
  const value = entry?.value
  return (
    <div className="flex flex-col gap-1">
      {value != null && String(value) !== 'null' && String(value).trim() !== '' ? (
        <span className="text-[12px] text-gray-600 line-clamp-2">{String(value)}</span>
      ) : (
        <span className="text-gray-200 text-[12px]">-</span>
      )}
      <span className="text-[10px] text-gray-400">{countLabel(entry?.articles?.length ?? 0)}</span>
    </div>
  )
}

// ── Editable list ──────────────────────────────────────────────────────────

function EditableList({
  label,
  items,
  onChange,
  placeholder,
  disabled,
}: {
  label: string
  items: string[]
  onChange: (items: string[]) => void
  placeholder: string
  disabled?: boolean
}) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const autoResize = (el: HTMLTextAreaElement | null) => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }

  const add = () => {
    const trimmed = draft.trim()
    if (!trimmed) return
    onChange([...items, trimmed])
    setDraft('')
    inputRef.current?.focus()
  }

  const remove = (i: number) => onChange(items.filter((_, j) => j !== i))

  const update = (i: number, val: string) => {
    const updated = [...items]
    updated[i] = val
    onChange(updated)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400">
        {label}
      </span>

      {items.map((item, i) => (
        <div key={i} className="flex items-start gap-1.5 group">
          <textarea
            ref={autoResize}
            rows={1}
            value={item}
            disabled={disabled}
            onChange={(e) => {
              autoResize(e.currentTarget)
              update(i, e.target.value)
            }}
            onInput={(e) => autoResize(e.currentTarget)}
            className={cn(
              'flex-1 resize-none overflow-hidden rounded border border-gray-200 bg-white px-2 py-1.5',
              'text-[12px] text-gray-700 leading-snug',
              'focus:outline-none focus:ring-1 focus:ring-gray-300',
              'disabled:opacity-50 disabled:cursor-not-allowed',
            )}
          />
          {!disabled && (
            <button
              onClick={() => remove(i)}
              className="mt-[3px] text-gray-300 hover:text-red-400 transition-colors flex-shrink-0 opacity-0 group-hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      ))}

      {!disabled && (
        <div className="flex items-center gap-1">
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); add() }
            }}
            placeholder={placeholder}
            className={cn(
              'flex-1 rounded border border-dashed border-gray-200 bg-transparent px-2 py-1',
              'text-[12px] text-gray-600 placeholder-gray-300',
              'focus:outline-none focus:border-gray-300',
            )}
          />
          <button
            onClick={add}
            disabled={!draft.trim()}
            className="text-gray-300 hover:text-gray-600 disabled:opacity-0 transition-colors flex-shrink-0"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}

// ── Main App ───────────────────────────────────────────────────────────────

export default function App() {
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(10)
  const [phase, setPhase] = useState<Phase>('idle')
  const [statusMsg, setStatusMsg] = useState('')
  const [entityType, setEntityType] = useState('')
  const [proposals, setProposals] = useState<ProposalRow[]>([])
  const [criteriaDraft, setCriteriaDraft] = useState<string[]>([])
  const [enrichmentDraft, setEnrichmentDraft] = useState<string[]>([])
  const [isParsingDrafts, setIsParsingDrafts] = useState(false)
  const [selectedCell, setSelectedCell] = useState<CellModalState>(null)
  const [currentRunCostUsd, setCurrentRunCostUsd] = useState(0)
  const [allTimeCostUsd, setAllTimeCostUsd] = useState(0)
  const [currentRunBreakdown, setCurrentRunBreakdown] = useState<CostBreakdownItem[]>([])
  const [allTimeBreakdown, setAllTimeBreakdown] = useState<CostBreakdownItem[]>([])

  const wsRef = useRef<WebSocket | null>(null)
  const parseRequestRef = useRef(0)
  const isRunning = phase === 'running'

  const stats = useMemo(
    () => ({
      total: proposals.length,
      matched: proposals.filter((row) => row.status === 'matched').length,
    }),
    [proposals],
  )

  // Enrichment columns: driven by draft (user intent) + any keys that arrived via proposals
  const enrichCols = useMemo(() => {
    const fromProposals = proposals.flatMap((r) => Object.keys(r.enrichments ?? {}))
    return mergeColumns(enrichmentDraft, fromProposals)
  }, [enrichmentDraft, proposals])

  // Criteria columns: whatever the current draft says
  const criteriaCols = criteriaDraft

  // Sort: matched → pending → everything else (greyed, sunk to bottom)
  const sortedProposals = useMemo(() => {
    const rank = (s: ProposalRow['status']) =>
      s === 'matched' ? 0 : s === 'pending' ? 1 : 2
    return [...proposals].sort((a, b) => rank(a.status) - rank(b.status))
  }, [proposals])

  const selectedProposal = useMemo(
    () => (selectedCell ? proposals.find((row) => row.proposal_id === selectedCell.proposalId) ?? null : null),
    [proposals, selectedCell],
  )
  const selectedCriterionResult = useMemo(
    () => (
      selectedCell?.type === 'criterion' && selectedProposal
        ? getCriterionResult(selectedProposal.criteria_results, selectedCell.criterion)
        : undefined
    ),
    [selectedCell, selectedProposal],
  )
  const selectedEnrichmentEntry = useMemo(
    () => (
      selectedCell?.type === 'enrichment' && selectedProposal
        ? getEnrichValue(selectedProposal.enrichments, selectedCell.field)
        : undefined
    ),
    [selectedCell, selectedProposal],
  )

  // ── WebSocket ──────────────────────────────────────────────────────────

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return wsRef.current

    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/ws`)

    ws.onmessage = (e) => {
      const ev = JSON.parse(e.data)
      switch (ev.type) {
        case 'cost': {
          const cost = ev as CostEvent
          setCurrentRunCostUsd(cost.current_run_cost_usd ?? 0)
          setAllTimeCostUsd(cost.all_time_cost_usd ?? 0)
          setCurrentRunBreakdown(cost.current_run_breakdown ?? [])
          setAllTimeBreakdown(cost.all_time_breakdown ?? [])
          break
        }

        case 'status':
          setStatusMsg(ev.message)
          break

        case 'parsed': {
          const p = ev as ParsedEvent
          setEntityType(p.entity_type ?? '')
          // Populate drafts from parsed output (replace — user can then edit for re-runs)
          setCriteriaDraft(p.criteria ?? [])
          setEnrichmentDraft(p.enrichment_fields ?? [])
          break
        }

        case 'proposal': {
          const row = ev as ProposalRow
          setProposals((prev) => {
            const idx = prev.findIndex((r) => r.proposal_id === row.proposal_id)
            if (idx >= 0) {
              const updated = [...prev]
              updated[idx] = { ...updated[idx], ...row }
              return updated
            }
            return [...prev, row]
          })
          break
        }

        case 'done':
          setPhase('done')
          setStatusMsg(`Done — ${ev.matched} matched of ${ev.total}`)
          break

        case 'error':
          setPhase('error')
          setStatusMsg(`Error: ${ev.message}`)
          break
      }
    }

    ws.onerror = () => {
      setPhase('error')
      setStatusMsg('WebSocket error.')
    }

    ws.onclose = () => {
      setPhase((prev) => {
        if (prev === 'running') { setStatusMsg('Stopped.'); return 'done' }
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

  useEffect(() => {
    let cancelled = false

    ;(async () => {
      try {
        const response = await fetch('/api/costs')
        if (!response.ok) return
        const data = (await response.json()) as {
          all_time_cost_usd?: number
          all_time_breakdown?: CostBreakdownItem[]
        }
        if (!cancelled && typeof data.all_time_cost_usd === 'number') {
          setAllTimeCostUsd(data.all_time_cost_usd)
          setAllTimeBreakdown(data.all_time_breakdown ?? [])
        }
      } catch {
        // Keep the sidebar quiet if the totals endpoint is unavailable.
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  // ── Run / Stop ─────────────────────────────────────────────────────────

  useEffect(() => {
    if (isRunning) {
      setIsParsingDrafts(false)
      return
    }

    const trimmedQuery = query.trim()
    const requestId = ++parseRequestRef.current

    if (!trimmedQuery) {
      setIsParsingDrafts(false)
      setEntityType('')
      setCriteriaDraft([])
      setEnrichmentDraft([])
      return
    }

    const controller = new AbortController()
    const timeoutId = window.setTimeout(async () => {
      setIsParsingDrafts(true)
      try {
        const response = await fetch('/api/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: trimmedQuery,
            model_family: MODEL_FAMILY,
          }),
          signal: controller.signal,
        })

        if (!response.ok) {
          throw new Error(`Parse failed with status ${response.status}`)
        }

        const parsed = (await response.json()) as ParsePreview
        if (parseRequestRef.current !== requestId) return

        setEntityType(parsed.entity_type ?? '')
        setCriteriaDraft(parsed.criteria ?? [])
        setEnrichmentDraft(parsed.enrichment_fields ?? [])
        if (typeof parsed.all_time_cost_usd === 'number') {
          setAllTimeCostUsd(parsed.all_time_cost_usd)
          setAllTimeBreakdown(parsed.all_time_breakdown ?? [])
        }
      } catch (error) {
        if (controller.signal.aborted || parseRequestRef.current !== requestId) return
        console.error('Failed to generate criteria/enrichment from query', error)
      } finally {
        if (parseRequestRef.current === requestId) {
          setIsParsingDrafts(false)
        }
      }
    }, PARSE_DEBOUNCE_MS)

    return () => {
      controller.abort()
      window.clearTimeout(timeoutId)
    }
  }, [query, isRunning])

  const run = useCallback(() => {
    if (!query.trim() || isRunning) return

    setPhase('running')
    setStatusMsg('Connecting…')
    setEntityType('')
    setProposals([])
    setSelectedCell(null)
    setCurrentRunCostUsd(0)
    setCurrentRunBreakdown([])

    const payload = {
      query: query.trim(),
      count,
      model_family: MODEL_FAMILY,
      ...(criteriaDraft.length > 0 && { criteria: criteriaDraft }),
      ...(enrichmentDraft.length > 0 && { enrichment_fields: enrichmentDraft }),
    }

    const send = (ws: WebSocket) => ws.send(JSON.stringify(payload))
    const ws = connect()
    if (ws.readyState === WebSocket.OPEN) send(ws)
    else ws.addEventListener('open', () => send(ws), { once: true })
  }, [query, count, criteriaDraft, enrichmentDraft, isRunning, connect])

  const stop = useCallback(() => wsRef.current?.close(), [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run()
    if (e.key === 'Escape') stop()
  }

  // ── Render ─────────────────────────────────────────────────────────────

  return (
    <div className="h-screen flex overflow-hidden bg-white text-gray-800">
      {/* ── Left: Spreadsheet ──────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Stats bar */}
        <div className="border-b border-gray-100 bg-gray-50/60 px-4 h-8 flex items-center flex-shrink-0">
          <span className="text-[11px] text-gray-400">
            <span className="font-semibold text-green-600">{stats.matched}</span> matched /{' '}
            <span className="font-semibold text-gray-600">{stats.total}</span> found
            {isRunning && (
              <span className="ml-2 inline-flex items-center gap-1 text-gray-400">
                <Loader2 className="size-3 animate-spin" /> running
              </span>
            )}
            {phase === 'done' && <span className="ml-2 text-gray-300">· complete</span>}
            {statusMsg && phase !== 'done' && (
              <span className={cn('ml-3', phase === 'error' ? 'text-red-500' : 'text-gray-400')}>
                {statusMsg}
              </span>
            )}
          </span>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-auto">
          {proposals.length === 0 && phase === 'idle' && (
            <div className="flex flex-col items-center justify-center h-full text-gray-300 select-none">
              <span className="text-[13px]">Enter a query in the sidebar and press Search.</span>
            </div>
          )}
          {proposals.length === 0 && isRunning && (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="size-5 animate-spin text-gray-300" />
            </div>
          )}
          {proposals.length > 0 && (
            <table className="w-full text-[13px] border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider w-9 border-r border-gray-100">
                    #
                  </th>
                  <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider min-w-[200px] max-w-[260px]">
                    Result
                  </th>
                  {criteriaCols.map((c) => (
                    <th
                      key={c}
                      title={c}
                      className="px-3 py-2 text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider min-w-[140px] max-w-[200px] border-l border-gray-100"
                    >
                      <span className="truncate block max-w-[180px]">{c}</span>
                    </th>
                  ))}
                  {enrichCols.map((c) => (
                    <th
                      key={c}
                      title={c}
                      className="px-3 py-2 text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider min-w-[120px] max-w-[180px] border-l border-gray-200"
                    >
                      <span className="truncate block max-w-[160px]">{c}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedProposals.map((row, i) => (
                  <ProposalRowComp
                    key={row.proposal_id}
                    row={row}
                    index={i}
                    criteriaCols={criteriaCols}
                    enrichCols={enrichCols}
                    onOpenResult={() => setSelectedCell({ type: 'result', proposalId: row.proposal_id })}
                    onOpenCriterion={(criterion) =>
                      setSelectedCell({ type: 'criterion', proposalId: row.proposal_id, criterion })
                    }
                    onOpenEnrichment={(field) =>
                      setSelectedCell({ type: 'enrichment', proposalId: row.proposal_id, field })
                    }
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* ── Right: Sidebar ─────────────────────────────────────────────── */}
      <aside className="w-96 flex-shrink-0 border-l border-gray-200 flex flex-col bg-white overflow-y-auto">
        {/* Branding */}
        <div className="px-4 pt-4 pb-3 border-b border-gray-100 flex-shrink-0">
          <span className="text-[15px] font-semibold tracking-tight text-gray-900">Websets</span>
          {entityType && (
            <p className="mt-1 text-[11px] text-gray-400 leading-snug">
              <span className="font-medium text-gray-500">Type: </span>
              {entityType}
            </p>
          )}
        </div>

        {/* Query */}
        <div className="px-4 py-3 border-b border-gray-100 flex-shrink-0">
          <label className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 block mb-1.5">
            Query
          </label>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 text-gray-300 size-3 pointer-events-none" />
            <textarea
              rows={2}
              className={cn(
                'w-full resize-none rounded-md border border-gray-200 bg-gray-50 pl-7 pr-3 py-2',
                'text-[12px] leading-snug placeholder-gray-300 text-gray-800',
                'focus:outline-none focus:ring-1 focus:ring-gray-300 focus:border-gray-300',
              )}
              placeholder='e.g. "YC AI startups that raised Series A in 2024"'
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
        </div>

        {/* Criteria */}
        <div className="px-4 py-3 border-b border-gray-100">
          <EditableList
            label="Criteria"
            items={criteriaDraft}
            onChange={setCriteriaDraft}
            placeholder="Add criterion…"
            disabled={isRunning}
          />
        </div>

        {/* Enrichment */}
        <div className="px-4 py-3 border-b border-gray-100">
          <EditableList
            label="Enrichment fields"
            items={enrichmentDraft}
            onChange={setEnrichmentDraft}
            placeholder="Add field…"
            disabled={isRunning}
          />
        </div>

        {/* Controls */}
        <div className="px-4 py-3 border-b border-gray-100 flex-shrink-0 flex flex-col gap-2.5">
          <div className="flex-shrink-0">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 block mb-1">
              Count
            </label>
            <input
              type="number"
              min={1}
              max={MAX_RESULT_COUNT}
              value={count}
              onChange={(e) =>
                setCount(Math.max(1, Math.min(MAX_RESULT_COUNT, +e.target.value || 10)))
              }
              disabled={isRunning}
              className={cn(
                'w-16 rounded border border-gray-200 bg-gray-50 px-2 py-1.5',
                'text-[12px] text-center text-gray-700',
                'focus:outline-none focus:ring-1 focus:ring-gray-300',
                '[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none',
                '[&::-webkit-inner-spin-button]:appearance-none',
                'disabled:opacity-40 disabled:cursor-not-allowed',
              )}
            />
          </div>

          {/* Run / Stop */}
          {isRunning ? (
            <button
              onClick={stop}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 bg-red-500 text-white text-[13px] font-medium hover:bg-red-600 transition-colors"
            >
              <Square className="size-3 fill-current" />
              Stop
            </button>
          ) : (
            <button
              onClick={run}
              disabled={!query.trim()}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 bg-gray-900 text-white text-[13px] font-medium hover:bg-gray-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Search className="size-3.5" />
              Search
            </button>
          )}
        </div>

        <div className="px-4 py-3 border-b border-gray-100 flex-shrink-0">
          <div className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400">
              Cost
            </p>
            <div className="mt-2 flex items-center justify-between gap-3 text-[12px]">
              <span className="text-gray-500">Current run</span>
              <span className="font-medium tabular-nums text-gray-800">
                {formatUsd(currentRunCostUsd)}
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-3 text-[12px]">
              <span className="text-gray-500">All time</span>
              <span className="font-medium tabular-nums text-gray-800">
                {formatUsd(allTimeCostUsd)}
              </span>
            </div>
            <div className="mt-3 border-t border-gray-200 pt-3">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                Current run breakdown
              </p>
              <CostBreakdownList
                items={currentRunBreakdown}
                emptyLabel="No billed calls yet."
              />
            </div>
            <div className="mt-3 border-t border-gray-200 pt-3">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                All-time breakdown
              </p>
              <CostBreakdownList
                items={allTimeBreakdown}
                emptyLabel="No recorded costs yet."
              />
            </div>
          </div>
        </div>

        {/* Status */}
        {statusMsg && (
          <div className="px-4 py-2 flex-shrink-0">
            <p className={cn(
              'text-[11px] leading-snug',
              phase === 'error' ? 'text-red-500' : 'text-gray-400',
            )}>
              {statusMsg}
            </p>
          </div>
        )}
      </aside>

      {selectedCell && selectedProposal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 px-4"
          onClick={() => setSelectedCell(null)}
        >
          <div
            className="w-full max-w-lg rounded-xl bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-5 py-4">
              <div className="min-w-0">
                <h2 className="truncate text-[16px] font-semibold text-gray-900">
                  {selectedProposal.name}
                </h2>
                {selectedProposal.url && (
                  <a
                    href={selectedProposal.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex items-center gap-1 text-[12px] text-blue-500 hover:text-blue-600"
                  >
                    <ExternalLink className="size-3" />
                    <span className="truncate">{selectedProposal.url}</span>
                  </a>
                )}
              </div>
              <button
                onClick={() => setSelectedCell(null)}
                className="text-gray-300 transition-colors hover:text-gray-500"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="px-5 py-4">
              {selectedCell.type === 'result' && (
                <>
                  <p className="text-[13px] leading-6 text-gray-600">
                    {selectedProposal.description || 'No description available.'}
                  </p>
                  <SourceList
                    articles={(selectedProposal.evidence ?? []).map((item) => ({
                      url: item.url,
                      title: item.title,
                    }))}
                  />
                </>
              )}

              {selectedCell.type === 'criterion' && (
                <>
                  <p className="text-[12px] font-semibold uppercase tracking-wider text-gray-400">
                    {selectedCell.criterion}
                  </p>
                  <div className="mt-3 flex flex-col gap-2 text-[13px] text-gray-600">
                    <p>
                      Verdict:{' '}
                      <span className="font-medium text-gray-900">
                        {selectedCriterionResult?.verdict || 'unknown'}
                      </span>
                    </p>
                    <p>
                      Confidence:{' '}
                      <span className="font-medium text-gray-900">
                        {Math.round((selectedCriterionResult?.confidence ?? 0) * 100)}%
                      </span>
                    </p>
                    <p>{selectedCriterionResult?.reasoning || 'No reasoning available.'}</p>
                  </div>
                  <SourceList articles={selectedCriterionResult?.articles} />
                </>
              )}

              {selectedCell.type === 'enrichment' && (
                <>
                  <p className="text-[12px] font-semibold uppercase tracking-wider text-gray-400">
                    {selectedCell.field}
                  </p>
                  <div className="mt-3 text-[13px] text-gray-600">
                    <p>{selectedEnrichmentEntry?.value || 'No value available.'}</p>
                  </div>
                  <SourceList articles={selectedEnrichmentEntry?.articles} />
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Proposal row ───────────────────────────────────────────────────────────

function ProposalRowComp({
  row,
  index,
  criteriaCols,
  enrichCols,
  onOpenResult,
  onOpenCriterion,
  onOpenEnrichment,
}: {
  row: ProposalRow
  index: number
  criteriaCols: string[]
  enrichCols: string[]
  onOpenResult: () => void
  onOpenCriterion: (criterion: string) => void
  onOpenEnrichment: (field: string) => void
}) {
  const isPending = row.status === 'pending'
  const isMatched = row.status === 'matched'
  const isNoMatch = row.status === 'rejected' || row.status === 'uncertain' || row.status === 'error'

  return (
    <tr
      className={cn(
        'border-b border-gray-100 transition-colors',
        'animate-[fadeIn_0.2s_ease_both]',
        isMatched
          ? 'bg-white hover:bg-green-50/30'
          : isPending
            ? 'bg-gray-50/40 opacity-70'
            : isNoMatch
              ? 'bg-gray-50/60 opacity-40 hover:opacity-60'
              : 'bg-white',
      )}
    >
      {/* # */}
      <td className="px-3 py-2.5 text-[11px] text-gray-300 tabular-nums border-r border-gray-100 align-top">
        {index + 1}
      </td>

      {/* Result */}
      <td className="align-top max-w-[260px]">
        <button
          onClick={onOpenResult}
          className="block h-full w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-gray-50/60"
        >
          <ResultCellContent row={row} />
        </button>
      </td>

      {/* Criteria columns */}
      {criteriaCols.map((c) => (
        <td key={c} className="align-top border-l border-gray-100">
          <button
            onClick={() => onOpenCriterion(c)}
            className="block h-full w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-gray-50/60"
          >
            <VerdictCell
              result={getCriterionResult(row.criteria_results, c)}
              pending={isPending}
            />
          </button>
        </td>
      ))}

      {/* Enrichment columns */}
      {enrichCols.map((c) => {
        const entry = getEnrichValue(row.enrichments, c)
        return (
          <td key={c} className="align-top border-l border-gray-200 max-w-[180px]">
            <button
              onClick={() => onOpenEnrichment(c)}
              className="block h-full w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-gray-50/60"
            >
              <EnrichmentCellContent entry={entry} />
            </button>
          </td>
        )
      })}
    </tr>
  )
}


