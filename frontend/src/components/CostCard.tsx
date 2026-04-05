import { formatUsd, sourceLabel, type CostBreakdownItem } from '../lib/websets'

type CostCardProps = {
  currentRunCostUsd: number
  allTimeCostUsd: number
  currentRunBreakdown: CostBreakdownItem[]
  allTimeBreakdown: CostBreakdownItem[]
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

export function CostCard({
  currentRunCostUsd,
  allTimeCostUsd,
  currentRunBreakdown,
  allTimeBreakdown,
}: CostCardProps) {
  return (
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
  )
}
