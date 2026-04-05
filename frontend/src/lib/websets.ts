export type ParsedEvent = {
  type: 'parsed'
  entity_type: string
  criteria: string[]
  enrichment_fields: string[]
  seed_queries: string[]
}

export type CostBreakdownItem = {
  source: string
  call_count: number
  total_tokens: number
  cost_usd: number
}

export type ParsePreview = Omit<ParsedEvent, 'type'> & {
  request_cost_usd?: number
  all_time_cost_usd?: number
  all_time_breakdown?: CostBreakdownItem[]
}

export type CostEvent = {
  type: 'cost'
  current_run_cost_usd: number
  all_time_cost_usd: number
  current_run_breakdown?: CostBreakdownItem[]
  all_time_breakdown?: CostBreakdownItem[]
}

export type ArticleRef = {
  url: string
  title: string
}

export type EvidenceItem = {
  url: string
  title: string
  snippet: string
  source: string
}

export type CriterionResult = {
  verdict: string
  confidence: number
  reasoning: string
  articles?: ArticleRef[]
}

export type EnrichmentEntry = {
  value: string | null
  articles?: ArticleRef[]
}

export type ProposalRow = {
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

export type Phase = 'idle' | 'running' | 'done' | 'error'

export type CellModalState =
  | { type: 'result'; proposalId: string }
  | { type: 'criterion'; proposalId: string; criterion: string }
  | { type: 'enrichment'; proposalId: string; field: string }
  | null

export const MAX_RESULT_COUNT = 50
export const PARSE_DEBOUNCE_MS = 500
export const MODEL_FAMILY = 'gpt'

export function normalizeKey(value: string) {
  return value.trim().toLowerCase()
}

export function mergeColumns(existing: string[], incoming: string[]): string[] {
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

export function getEnrichValue(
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

export function getCriterionResult(
  criteriaResults: Record<string, CriterionResult> | undefined,
  criterion: string,
): CriterionResult | undefined {
  if (!criteriaResults) return undefined

  const normalizeResult = (value: CriterionResult | undefined): CriterionResult | undefined => {
    if (!value) return undefined
    return {
      verdict: value.verdict ?? '',
      confidence: value.confidence ?? 0,
      reasoning: value.reasoning ?? '',
      articles: Array.isArray(value.articles) ? value.articles : [],
    }
  }

  if (criterion in criteriaResults) return normalizeResult(criteriaResults[criterion])
  const target = normalizeKey(criterion)
  for (const [k, v] of Object.entries(criteriaResults)) {
    if (normalizeKey(k) === target) return normalizeResult(v)
  }
  return undefined
}

export function articleLabel(article: ArticleRef) {
  if (article.title?.trim()) return article.title.trim()
  try {
    return new URL(article.url).hostname.replace(/^www\./, '')
  } catch {
    return article.url
  }
}

export function countLabel(count: number, noun = 'source') {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

export function formatUsd(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '$0.00'
  if (value < 1) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

export function sourceLabel(source: string) {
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
