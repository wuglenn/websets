import { Loader2 } from 'lucide-react'

import { cn } from '../lib/cn'
import {
  countLabel,
  getCriterionResult,
  getEnrichValue,
  normalizeKey,
  type Phase,
  type ProposalRow,
  type CellModalState,
  type CriterionResult,
  type EnrichmentEntry,
} from '../lib/websets'

type ResultsPaneProps = {
  proposals: ProposalRow[]
  sortedProposals: ProposalRow[]
  criteriaCols: string[]
  enrichCols: string[]
  stats: {
    matched: number
    total: number
  }
  phase: Phase
  statusMsg: string
  isRunning: boolean
  onSelectCell: (cell: Exclude<CellModalState, null>) => void
}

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
      className={cn('inline-block size-1.5 flex-shrink-0 rounded-full', styles[status] ?? styles.pending)}
    />
  )
}

function ResultCellContent({ row }: { row: ProposalRow }) {
  const hostname = (() => {
    try {
      return new URL(row.url).hostname.replace(/^www\./, '')
    } catch {
      return row.url
    }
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
    return <span className="text-[12px] text-gray-200">—</span>
  }

  const verdict = normalizeKey(result.verdict ?? '')
  const isYes = verdict === 'yes' || verdict === 'matched'
  const isNo = verdict === 'no' || verdict === 'rejected'
  const pct = Math.round((result.confidence ?? 0) * 100)

  return (
    <div className="flex flex-col gap-1">
      <span
        className={cn(
          'text-[11px] font-semibold',
          isYes ? 'text-green-600' : isNo ? 'text-red-500' : 'text-amber-500',
        )}
      >
        {isYes ? '✓ Match' : isNo ? '✕ No match' : '? Uncertain'}
      </span>
      <div className="flex items-center gap-1">
        <div className="h-[3px] w-12 overflow-hidden rounded-full bg-gray-100">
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
        <span className="line-clamp-2 text-[12px] text-gray-600">{String(value)}</span>
      ) : (
        <span className="text-[12px] text-gray-200">-</span>
      )}
      <span className="text-[10px] text-gray-400">{countLabel(entry?.articles?.length ?? 0)}</span>
    </div>
  )
}

function ProposalRowComp({
  row,
  index,
  criteriaCols,
  enrichCols,
  onSelectCell,
}: {
  row: ProposalRow
  index: number
  criteriaCols: string[]
  enrichCols: string[]
  onSelectCell: (cell: Exclude<CellModalState, null>) => void
}) {
  const isPending = row.status === 'pending'
  const isMatched = row.status === 'matched'
  const isNoMatch = row.status === 'rejected' || row.status === 'uncertain' || row.status === 'error'

  return (
    <tr
      className={cn(
        'animate-[fadeIn_0.2s_ease_both] border-b border-gray-100 transition-colors',
        isMatched
          ? 'bg-white hover:bg-green-50/30'
          : isPending
            ? 'bg-gray-50/40 opacity-70'
            : isNoMatch
              ? 'bg-gray-50/60 opacity-40 hover:opacity-60'
              : 'bg-white',
      )}
    >
      <td className="align-top border-r border-gray-100 px-3 py-2.5 text-[11px] tabular-nums text-gray-300">
        {index + 1}
      </td>

      <td className="align-top max-w-[260px]">
        <button
          onClick={() => onSelectCell({ type: 'result', proposalId: row.proposal_id })}
          className="block h-full w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-gray-50/60"
        >
          <ResultCellContent row={row} />
        </button>
      </td>

      {criteriaCols.map((criterion) => (
        <td key={criterion} className="align-top border-l border-gray-100">
          <button
            onClick={() =>
              onSelectCell({ type: 'criterion', proposalId: row.proposal_id, criterion })
            }
            className="block h-full w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-gray-50/60"
          >
            <VerdictCell
              result={getCriterionResult(row.criteria_results, criterion)}
              pending={isPending}
            />
          </button>
        </td>
      ))}

      {enrichCols.map((field) => {
        const entry = getEnrichValue(row.enrichments, field)
        return (
          <td key={field} className="align-top max-w-[180px] border-l border-gray-200">
            <button
              onClick={() =>
                onSelectCell({ type: 'enrichment', proposalId: row.proposal_id, field })
              }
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

export function ResultsPane({
  proposals,
  sortedProposals,
  criteriaCols,
  enrichCols,
  stats,
  phase,
  statusMsg,
  isRunning,
  onSelectCell,
}: ResultsPaneProps) {
  return (
    <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
      <div className="flex h-8 flex-shrink-0 items-center border-b border-gray-100 bg-gray-50/60 px-4">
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

      <div className="flex-1 overflow-auto">
        {proposals.length === 0 && phase === 'idle' && (
          <div className="flex h-full select-none flex-col items-center justify-center text-gray-300">
            <span className="text-[13px]">Enter a query in the sidebar and press Search.</span>
          </div>
        )}

        {proposals.length === 0 && isRunning && (
          <div className="flex h-full items-center justify-center">
            <Loader2 className="size-5 animate-spin text-gray-300" />
          </div>
        )}

        {proposals.length > 0 && (
          <table className="w-full border-collapse text-[13px]">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-gray-200 bg-gray-50">
                <th className="w-9 border-r border-gray-100 px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                  #
                </th>
                <th className="min-w-[200px] max-w-[260px] px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                  Result
                </th>
                {criteriaCols.map((criterion) => (
                  <th
                    key={criterion}
                    title={criterion}
                    className="min-w-[140px] max-w-[200px] border-l border-gray-100 px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-400"
                  >
                    <span className="block max-w-[180px] truncate">{criterion}</span>
                  </th>
                ))}
                {enrichCols.map((field) => (
                  <th
                    key={field}
                    title={field}
                    className="min-w-[120px] max-w-[180px] border-l border-gray-200 px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-400"
                  >
                    <span className="block max-w-[160px] truncate">{field}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedProposals.map((row, index) => (
                <ProposalRowComp
                  key={row.proposal_id}
                  row={row}
                  index={index}
                  criteriaCols={criteriaCols}
                  enrichCols={enrichCols}
                  onSelectCell={onSelectCell}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
