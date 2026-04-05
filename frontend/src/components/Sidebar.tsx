import type { KeyboardEvent } from 'react'
import { Search, Square } from 'lucide-react'

import { EditableList } from './EditableList'
import { CostCard } from './CostCard'
import { cn } from '../lib/cn'
import { MAX_RESULT_COUNT, type CostBreakdownItem } from '../lib/websets'

type SidebarProps = {
  entityType: string
  query: string
  onQueryChange: (value: string) => void
  onQueryKeyDown: (event: KeyboardEvent) => void
  criteriaDraft: string[]
  enrichmentDraft: string[]
  onCriteriaChange: (items: string[]) => void
  onEnrichmentChange: (items: string[]) => void
  count: number
  onCountChange: (value: number) => void
  isRunning: boolean
  onRun: () => void
  onStop: () => void
  currentRunCostUsd: number
  allTimeCostUsd: number
  currentRunBreakdown: CostBreakdownItem[]
  allTimeBreakdown: CostBreakdownItem[]
  statusMsg: string
  phase: 'idle' | 'running' | 'done' | 'error'
}

export function Sidebar({
  entityType,
  query,
  onQueryChange,
  onQueryKeyDown,
  criteriaDraft,
  enrichmentDraft,
  onCriteriaChange,
  onEnrichmentChange,
  count,
  onCountChange,
  isRunning,
  onRun,
  onStop,
  currentRunCostUsd,
  allTimeCostUsd,
  currentRunBreakdown,
  allTimeBreakdown,
  statusMsg,
  phase,
}: SidebarProps) {
  return (
    <aside className="flex w-96 flex-shrink-0 flex-col overflow-y-auto border-l border-gray-200 bg-white">
      <div className="flex-shrink-0 border-b border-gray-100 px-4 pb-3 pt-4">
        <span className="text-[15px] font-semibold tracking-tight text-gray-900">Websets</span>
        {entityType && (
          <p className="mt-1 text-[11px] leading-snug text-gray-400">
            <span className="font-medium text-gray-500">Type: </span>
            {entityType}
          </p>
        )}
      </div>

      <div className="flex-shrink-0 border-b border-gray-100 px-4 py-3">
        <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-gray-400">
          Query
        </label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3 text-gray-300" />
          <textarea
            rows={2}
            className={cn(
              'w-full resize-none rounded-md border border-gray-200 bg-gray-50 py-2 pl-7 pr-3',
              'text-[12px] leading-snug text-gray-800 placeholder-gray-300',
              'focus:border-gray-300 focus:outline-none focus:ring-1 focus:ring-gray-300',
            )}
            placeholder='e.g. "YC AI startups that raised Series A in 2024"'
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={onQueryKeyDown}
            onInput={(event) => {
              const target = event.currentTarget
              target.style.height = 'auto'
              target.style.height = `${target.scrollHeight}px`
            }}
          />
        </div>
      </div>

      <div className="border-b border-gray-100 px-4 py-3">
        <EditableList
          label="Criteria"
          items={criteriaDraft}
          onChange={onCriteriaChange}
          placeholder="Add criterion…"
          disabled={isRunning}
        />
      </div>

      <div className="border-b border-gray-100 px-4 py-3">
        <EditableList
          label="Enrichment fields"
          items={enrichmentDraft}
          onChange={onEnrichmentChange}
          placeholder="Add field…"
          disabled={isRunning}
        />
      </div>

      <div className="flex flex-shrink-0 flex-col gap-2.5 border-b border-gray-100 px-4 py-3">
        <div className="flex-shrink-0">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-gray-400">
            Count
          </label>
          <input
            type="number"
            min={1}
            max={MAX_RESULT_COUNT}
            value={count}
            onChange={(event) =>
              onCountChange(Math.max(1, Math.min(MAX_RESULT_COUNT, +event.target.value || 10)))
            }
            disabled={isRunning}
            className={cn(
              'w-16 rounded border border-gray-200 bg-gray-50 px-2 py-1.5',
              'text-center text-[12px] text-gray-700',
              'focus:outline-none focus:ring-1 focus:ring-gray-300',
              '[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none',
              '[&::-webkit-inner-spin-button]:appearance-none',
              'disabled:cursor-not-allowed disabled:opacity-40',
            )}
          />
        </div>

        {isRunning ? (
          <button
            onClick={onStop}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-red-500 px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-red-600"
          >
            <Square className="size-3 fill-current" />
            Stop
          </button>
        ) : (
          <button
            onClick={onRun}
            disabled={!query.trim()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-gray-900 px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Search className="size-3.5" />
            Search
          </button>
        )}
      </div>

      <div className="flex-shrink-0 border-b border-gray-100 px-4 py-3">
        <CostCard
          currentRunCostUsd={currentRunCostUsd}
          allTimeCostUsd={allTimeCostUsd}
          currentRunBreakdown={currentRunBreakdown}
          allTimeBreakdown={allTimeBreakdown}
        />
      </div>

      {statusMsg && (
        <div className="flex-shrink-0 px-4 py-2">
          <p
            className={cn(
              'text-[11px] leading-snug',
              phase === 'error' ? 'text-red-500' : 'text-gray-400',
            )}
          >
            {statusMsg}
          </p>
        </div>
      )}
    </aside>
  )
}
