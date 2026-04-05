import { ExternalLink, X } from 'lucide-react'

import {
  articleLabel,
  type ArticleRef,
  type CellModalState,
  type EnrichmentEntry,
  type ProposalRow,
  type CriterionResult,
} from '../lib/websets'

type CellDetailModalProps = {
  selectedCell: Exclude<CellModalState, null>
  proposal: ProposalRow
  criterionResult?: CriterionResult
  enrichmentEntry?: EnrichmentEntry
  onClose: () => void
}

function SourceList({ articles }: { articles?: ArticleRef[] }) {
  if (!articles?.length) {
    return <p className="text-[12px] text-gray-400">No sources attached.</p>
  }

  return (
    <div className="mt-3 flex flex-col gap-2">
      {articles.map((article, index) => (
        <a
          key={`${article.url}-${index}`}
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

export function CellDetailModal({
  selectedCell,
  proposal,
  criterionResult,
  enrichmentEntry,
  onClose,
}: CellDetailModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl bg-white shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-[16px] font-semibold text-gray-900">
              {proposal.name}
            </h2>
            {proposal.url && (
              <a
                href={proposal.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1 text-[12px] text-blue-500 hover:text-blue-600"
              >
                <ExternalLink className="size-3" />
                <span className="truncate">{proposal.url}</span>
              </a>
            )}
          </div>
          <button
            onClick={onClose}
            className="text-gray-300 transition-colors hover:text-gray-500"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="px-5 py-4">
          {selectedCell.type === 'result' && (
            <>
              <p className="text-[13px] leading-6 text-gray-600">
                {proposal.description || 'No description available.'}
              </p>
              <SourceList
                articles={(proposal.evidence ?? []).map((item) => ({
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
                    {criterionResult?.verdict || 'unknown'}
                  </span>
                </p>
                <p>
                  Confidence:{' '}
                  <span className="font-medium text-gray-900">
                    {Math.round((criterionResult?.confidence ?? 0) * 100)}%
                  </span>
                </p>
                <p>{criterionResult?.reasoning || 'No reasoning available.'}</p>
              </div>
              <SourceList articles={criterionResult?.articles} />
            </>
          )}

          {selectedCell.type === 'enrichment' && (
            <>
              <p className="text-[12px] font-semibold uppercase tracking-wider text-gray-400">
                {selectedCell.field}
              </p>
              <div className="mt-3 text-[13px] text-gray-600">
                <p>{enrichmentEntry?.value || 'No value available.'}</p>
              </div>
              <SourceList articles={enrichmentEntry?.articles} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
