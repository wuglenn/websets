import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { CellDetailModal } from './components/CellDetailModal'
import { ResultsPane } from './components/ResultsPane'
import { Sidebar } from './components/Sidebar'
import {
  getCriterionResult,
  getEnrichValue,
  mergeColumns,
  MODEL_FAMILY,
  PARSE_DEBOUNCE_MS,
  type CellModalState,
  type CostBreakdownItem,
  type CostEvent,
  type ParsePreview,
  type ParsedEvent,
  type Phase,
  type ProposalRow,
} from './lib/websets'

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

  const enrichCols = useMemo(() => {
    const fromProposals = proposals.flatMap((row) => Object.keys(row.enrichments ?? {}))
    return mergeColumns(enrichmentDraft, fromProposals)
  }, [enrichmentDraft, proposals])

  const criteriaCols = criteriaDraft

  const sortedProposals = useMemo(() => {
    const rank = (status: ProposalRow['status']) =>
      status === 'matched' ? 0 : status === 'pending' ? 1 : 2
    return [...proposals].sort((a, b) => rank(a.status) - rank(b.status))
  }, [proposals])

  const selectedProposal = useMemo(
    () =>
      selectedCell
        ? proposals.find((row) => row.proposal_id === selectedCell.proposalId) ?? null
        : null,
    [proposals, selectedCell],
  )

  const selectedCriterionResult = useMemo(
    () =>
      selectedCell?.type === 'criterion' && selectedProposal
        ? getCriterionResult(selectedProposal.criteria_results, selectedCell.criterion)
        : undefined,
    [selectedCell, selectedProposal],
  )

  const selectedEnrichmentEntry = useMemo(
    () =>
      selectedCell?.type === 'enrichment' && selectedProposal
        ? getEnrichValue(selectedProposal.enrichments, selectedCell.field)
        : undefined,
    [selectedCell, selectedProposal],
  )

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return wsRef.current

    const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${protocol}://${location.host}/ws`)

    ws.onmessage = (event) => {
      const payload = JSON.parse(event.data)

      switch (payload.type) {
        case 'cost': {
          const cost = payload as CostEvent
          setCurrentRunCostUsd(cost.current_run_cost_usd ?? 0)
          setAllTimeCostUsd(cost.all_time_cost_usd ?? 0)
          setCurrentRunBreakdown(cost.current_run_breakdown ?? [])
          setAllTimeBreakdown(cost.all_time_breakdown ?? [])
          break
        }

        case 'status':
          setStatusMsg(payload.message)
          break

        case 'parsed': {
          const parsed = payload as ParsedEvent
          setEntityType(parsed.entity_type ?? '')
          setCriteriaDraft(parsed.criteria ?? [])
          setEnrichmentDraft(parsed.enrichment_fields ?? [])
          break
        }

        case 'proposal': {
          const row = payload as ProposalRow
          setProposals((prev) => {
            const index = prev.findIndex((entry) => entry.proposal_id === row.proposal_id)
            if (index >= 0) {
              const next = [...prev]
              next[index] = { ...next[index], ...row }
              return next
            }
            return [...prev, row]
          })
          break
        }

        case 'done':
          setPhase('done')
          setStatusMsg(`Done — ${payload.matched} matched of ${payload.total}`)
          break

        case 'error':
          setPhase('error')
          setStatusMsg(`Error: ${payload.message}`)
          break
      }
    }

    ws.onerror = () => {
      setPhase('error')
      setStatusMsg('WebSocket error.')
    }

    ws.onclose = () => {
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

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) run()
    if (event.key === 'Escape') stop()
  }

  return (
    <div className="flex h-screen overflow-hidden bg-white text-gray-800">
      <ResultsPane
        proposals={proposals}
        sortedProposals={sortedProposals}
        criteriaCols={criteriaCols}
        enrichCols={enrichCols}
        stats={stats}
        phase={phase}
        statusMsg={statusMsg}
        isRunning={isRunning}
        onSelectCell={setSelectedCell}
      />

      <Sidebar
        entityType={entityType}
        query={query}
        onQueryChange={setQuery}
        onQueryKeyDown={onKeyDown}
        criteriaDraft={criteriaDraft}
        enrichmentDraft={enrichmentDraft}
        onCriteriaChange={setCriteriaDraft}
        onEnrichmentChange={setEnrichmentDraft}
        count={count}
        onCountChange={setCount}
        isRunning={isRunning}
        onRun={run}
        onStop={stop}
        currentRunCostUsd={currentRunCostUsd}
        allTimeCostUsd={allTimeCostUsd}
        currentRunBreakdown={currentRunBreakdown}
        allTimeBreakdown={allTimeBreakdown}
        statusMsg={statusMsg}
        phase={phase}
      />

      {selectedCell && selectedProposal && (
        <CellDetailModal
          selectedCell={selectedCell}
          proposal={selectedProposal}
          criterionResult={selectedCriterionResult}
          enrichmentEntry={selectedEnrichmentEntry}
          onClose={() => setSelectedCell(null)}
        />
      )}
    </div>
  )
}
