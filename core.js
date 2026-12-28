/**
 * Pure, dependency-free core of the balance-widget bundle: DeepSeek list
 * pricing, the usage→cost fold, session-subtree traversal, and the balance
 * and CBR-rate parsers. Import-free on purpose: the host plugin (index.js)
 * and the offline self-check (self-check.mjs) share exactly this behavior.
 */

export const BALANCE_URL = 'https://api.deepseek.com/user/balance'
export const RATE_JSON_URL = 'https://www.cbr-xml-daily.ru/daily_json.js'
export const RATE_XML_URL = 'https://www.cbr.ru/scripts/XML_daily.asp'

export const round6 = (value) => Math.round(value * 1e6) / 1e6

// --- Token buckets ----------------------------------------------------------

export const zeroBuckets = () => ({ uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 })

export const bucketsOf = (usage) => ({
  uncachedInputTokens: usage.inputTokens ?? 0,
  cacheReadTokens: usage.cacheReadTokens ?? 0,
  cacheWriteTokens: usage.cacheWriteTokens ?? 0,
  outputTokens: usage.outputTokens ?? 0,
})

export const bucketsEqual = (a, b) =>
  a.uncachedInputTokens === b.uncachedInputTokens &&
  a.cacheReadTokens === b.cacheReadTokens &&
  a.cacheWriteTokens === b.cacheWriteTokens &&
  a.outputTokens === b.outputTokens

export const addBuckets = (a, b) => ({
  uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  outputTokens: a.outputTokens + b.outputTokens,
})

export const subBuckets = (a, b) => ({
  uncachedInputTokens: a.uncachedInputTokens - b.uncachedInputTokens,
  cacheReadTokens: a.cacheReadTokens - b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens - b.cacheWriteTokens,
  outputTokens: a.outputTokens - b.outputTokens,
})

export const phaseAdd = (map, model, phase, buckets) => {
  const current = map[model] ?? {}
  return { ...map, [model]: { ...current, [phase]: addBuckets(current[phase] ?? zeroBuckets(), buckets) } }
}

export const phaseSub = (map, model, phase, buckets) => {
  const current = map[model]
  if (current === undefined || current[phase] === undefined) return map
  return { ...map, [model]: { ...current, [phase]: subBuckets(current[phase], buckets) } }
}

// --- Pricing ----------------------------------------------------------------

/** DeepSeek list prices, CNY per 1M tokens (api-docs.deepseek.com/quick_start/pricing,
 * 2026-09-10 revision; same values as dsh-api-dashboard 1.7.2 V4_RATES). */
export const V4_RATES = {
  peak: {
    flash: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    pro: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
  },
  offPeak: {
    flash: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
    pro: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
  },
}

/** Retired standard-priced DeepSeek models, kept for old sessions. */
export const LEGACY_RATES = {
  'deepseek-chat': { cacheHit: 0.1, cacheMiss: 1, output: 2 },
  'deepseek-reasoner': { cacheHit: 0.2, cacheMiss: 2, output: 8 },
}

/** Conservative CNY fallback for models outside the DeepSeek table. */
export const DEFAULT_RATE = { cacheHit: 0.1, cacheMiss: 1, output: 2 }

export const priceFor = (model, phase) => {
  if (LEGACY_RATES[model]) return LEGACY_RATES[model]
  if (typeof model === 'string' && model.startsWith('deepseek')) {
    const tier = model.includes('pro') ? 'pro' : 'flash'
    return V4_RATES[phase === 'peak' ? 'peak' : 'offPeak'][tier]
  }
  return DEFAULT_RATE
}

/** Chinese public holidays 2026: all-day off-peak per the official pricing page. */
export const CN_HOLIDAY_RANGES_2026 = [
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
]

/** Peak or off-peak DeepSeek billing phase at the given epoch milliseconds (Beijing time). */
export const phaseAt = (timestamp) => {
  const date = new Date(timestamp + 8 * 3600 * 1000)
  const weekday = date.getUTCDay()
  const hour = date.getUTCHours()
  const ymd = date.toISOString().slice(0, 10)
  if (weekday === 0 || weekday === 6) return 'offPeak'
  if (CN_HOLIDAY_RANGES_2026.some(([from, to]) => ymd >= from && ymd <= to)) return 'offPeak'
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18) ? 'peak' : 'offPeak'
}

/** The usage sample one event carries, mirroring dsh-api-dashboard usageOfEvent. */
export const usageOfEvent = (event) => {
  if (event.type === 'assistant/message' && event.data.usage !== undefined) return event.data.usage
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
  const stream = event.data.stream
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const record = stream[i]
    if (record !== null && typeof record === 'object' && record.type === 'chunk' && record.chunk?.type === 'usage') {
      return record.chunk.usage
    }
  }
  return undefined
}

// --- Cost state fold ---------------------------------------------------------

export const initCostState = (inheritedEventCount) => ({
  currentModel: null,
  currentProvider: null,
  last: null,
  byModel: {},
  phaseBuckets: {},
  modelOrder: [],
  inheritedEventCount: Number.isSafeInteger(inheritedEventCount) && inheritedEventCount >= 0 ? inheritedEventCount : 0,
})

export const applyCostEvent = (state, event) => {
  if (event.type === 'llm/retry-started') {
    const turn = event.data?.turn
    const step = event.data?.step
    if (state.last !== null && state.last.turn === turn && state.last.step === step) {
      // A retried attempt keeps its usage in the totals; the next attempt adds anew.
      return { ...state, last: null }
    }
    return state
  }
  let nextModel = state.currentModel
  let nextProvider = state.currentProvider
  if (event.type === 'request/header') {
    const model = event.data?.header?.config?.model
    if (typeof model === 'string' && model !== '') nextModel = model
    const provider = event.data?.header?.config?.provider
    if (typeof provider === 'string' && provider !== '') nextProvider = provider
  } else if (event.type === 'request/context') {
    const model = event.data?.model
    if (typeof model === 'string' && model !== '') nextModel = model
    const provider = event.data?.provider
    if (typeof provider === 'string' && provider !== '') nextProvider = provider
  }
  const modelChanged = nextModel !== state.currentModel || nextProvider !== state.currentProvider
  const usage = usageOfEvent(event)
  if (usage === undefined) {
    return modelChanged ? { ...state, currentModel: nextModel, currentProvider: nextProvider } : state
  }
  // Fork-inherited usage belongs to the ancestor session, not this one.
  if (state.inheritedEventCount > 0 && Number.isSafeInteger(event.seq) && event.seq < state.inheritedEventCount) {
    return modelChanged ? { ...state, currentModel: nextModel, currentProvider: nextProvider } : state
  }
  const buckets = bucketsOf(usage)
  const model = nextModel ?? 'unknown'
  const turn = event.data?.turn
  const step = event.data?.step
  const slotUsable = Number.isSafeInteger(turn) && Number.isSafeInteger(step)
  const previous = slotUsable && state.last !== null && state.last.turn === turn && state.last.step === step ? state.last : null
  if (previous !== null && previous.model === model && bucketsEqual(previous.buckets, buckets)) {
    return modelChanged ? { ...state, currentModel: nextModel, currentProvider: nextProvider } : state
  }
  const eventTime = Number.isFinite(event?.time) ? event.time : Date.now()
  const phase = phaseAt(eventTime)
  let byModel = state.byModel
  let phaseBuckets = state.phaseBuckets
  if (previous !== null) {
    byModel = { ...byModel, [previous.model]: subBuckets(byModel[previous.model] ?? zeroBuckets(), previous.buckets) }
    phaseBuckets = phaseSub(phaseBuckets, previous.model, previous.phase, previous.buckets)
  }
  byModel = { ...byModel, [model]: addBuckets(byModel[model] ?? zeroBuckets(), buckets) }
  phaseBuckets = phaseAdd(phaseBuckets, model, phase, buckets)
  const isNewModel = !(model in state.byModel)
  return {
    ...state,
    currentModel: nextModel,
    currentProvider: nextProvider,
    last: slotUsable ? { turn, step, model, buckets, phase } : state.last,
    byModel,
    phaseBuckets,
    modelOrder: isNewModel ? [...state.modelOrder, model] : state.modelOrder,
  }
}

const tokenViewOf = (buckets) => ({
  uncachedInput: buckets.uncachedInputTokens,
  cacheRead: buckets.cacheReadTokens,
  cacheWrite: buckets.cacheWriteTokens,
  output: buckets.outputTokens,
})

const costOf = (buckets, price) =>
  (buckets.uncachedInputTokens * price.cacheMiss +
    buckets.cacheWriteTokens * price.cacheMiss +
    buckets.cacheReadTokens * price.cacheHit +
    buckets.outputTokens * price.output) / 1e6

const costOfModel = (state, model) => {
  const total = state.byModel[model]
  const slots = state.phaseBuckets[model]
  let cost = 0
  if (slots !== undefined) {
    if (slots.peak !== undefined) cost += costOf(slots.peak, priceFor(model, 'peak'))
    if (slots.offPeak !== undefined) cost += costOf(slots.offPeak, priceFor(model, 'offPeak'))
  } else if (total !== undefined) {
    cost += costOf(total, priceFor(model, 'offPeak'))
  }
  return cost
}

/** The wire view of a folded cost state: totals plus a per-model breakdown. */
export const viewCostState = (state) => {
  const order = Array.isArray(state.modelOrder) ? state.modelOrder : []
  const tokens = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  const byModel = []
  let costCny = 0
  for (const model of order) {
    const total = state.byModel[model]
    const modelCost = costOfModel(state, model)
    costCny += modelCost
    if (total === undefined) continue
    tokens.uncachedInput += total.uncachedInputTokens
    tokens.cacheRead += total.cacheReadTokens
    tokens.cacheWrite += total.cacheWriteTokens
    tokens.output += total.outputTokens
    byModel.push({ model, costCny: round6(modelCost), tokens: tokenViewOf(total) })
  }
  return { costCny: round6(costCny), currency: 'CNY', tokens, models: order, currentModel: state.currentModel, byModel }
}

/** Fold a raw event log into the cost wire view, mirroring the live projection exactly. */
export const foldCostView = (events, inheritedEventCount) => {
  let state = initCostState(inheritedEventCount)
  for (const event of events) state = applyCostEvent(state, event)
  return viewCostState(state)
}

/** Latest logged title text, or null. */
export const foldTitle = (events) => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event.type === 'session/title' && typeof event.data?.title === 'string' && event.data.title !== '') {
      return event.data.title
    }
  }
  return null
}

/** Latest subagent/descriptor label from a raw event log, or null. */
export const foldSubagentLabel = (events) => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event.type === 'subagent/descriptor' && typeof event.data?.label === 'string' && event.data.label !== '') {
      return event.data.label
    }
  }
  return null
}

/**
 * Short member name for a subagent descriptor label: the agent-teams form
 * 'agent-teams:<team>:<member>' renders as '<member>'; other labels pass
 * through unchanged.
 * @param {unknown} label - the raw descriptor label.
 * @returns {string|null} the display name, or null for an unusable label.
 */
export const formatSubagentLabel = (label) => {
  if (typeof label !== 'string' || label === '') return null
  const parts = label.split(':')
  if (parts.length >= 3 && parts[0] === 'agent-teams') {
    const member = parts[parts.length - 1]
    return member !== '' ? member : label
  }
  return label
}

/**
 * Preferred member label: the session title first, then the subagent member
 * name. Null when neither exists; the client then falls back to its localized
 * "Subagent" word — never the session id.
 * @param {unknown} title - the session title projection value.
 * @param {unknown} subagentLabel - the subagent descriptor label.
 * @returns {string|null}
 */
export const memberLabelOf = (title, subagentLabel) => {
  if (typeof title === 'string' && title !== '') return title
  return formatSubagentLabel(subagentLabel)
}

// --- Session subtree traversal ----------------------------------------------

export const DEFAULT_SUBTREE_MAX_DEPTH = 4
export const DEFAULT_SUBTREE_MAX_NODES = 64

/**
 * Collect the parentSession subtree of a root session, breadth-first, from a
 * session-record corpus. Guards: a visited set stops any cycle or duplicated
 * record from looping; a depth cap stops deep chains; a node cap stops wide
 * trees (both report `truncated`); when the root has a cwd, children from a
 * different workspace are not traversed. Siblings are sorted by createdAt,
 * then id, so the result is deterministic.
 * @param {Array} records - corpus rows with a `header` (`id`, `parentSession`,
 *   optional `cwd`, `createdAt`, `origin`).
 * @param {string} rootId - the root session id.
 * @param {{ maxDepth?: number, maxNodes?: number }} options - traversal caps.
 * @returns {{ ok: true, root: object, nodes: Array<{ record: object, depth: number }>, depthReached: number, truncated: boolean } | { ok: false, code: string }}
 */
export const collectSubtree = (records, rootId, options = {}) => {
  const maxDepth = Number.isSafeInteger(options.maxDepth) && options.maxDepth > 0 ? options.maxDepth : DEFAULT_SUBTREE_MAX_DEPTH
  const maxNodes = Number.isSafeInteger(options.maxNodes) && options.maxNodes > 0 ? options.maxNodes : DEFAULT_SUBTREE_MAX_NODES
  if (!Array.isArray(records)) return { ok: false, code: 'BAD_RECORDS' }
  const root = records.find((record) =>
    record !== null && typeof record === 'object' &&
    record.header !== null && typeof record.header === 'object' &&
    record.header.id === rootId)
  if (root === undefined) return { ok: false, code: 'NO_ROOT' }
  const rootCwd = root.header.cwd
  const byParent = new Map()
  for (const record of records) {
    if (record === null || typeof record !== 'object') continue
    const header = record.header
    if (header === null || typeof header !== 'object') continue
    const parentId = header.parentSession
    if (typeof parentId !== 'string' || parentId === '') continue
    let siblings = byParent.get(parentId)
    if (siblings === undefined) {
      siblings = []
      byParent.set(parentId, siblings)
    }
    siblings.push(record)
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => {
      const at = Number(a.header.createdAt) || 0
      const bt = Number(b.header.createdAt) || 0
      if (at !== bt) return at - bt
      return String(a.header.id) < String(b.header.id) ? -1 : 1
    })
  }
  const visited = new Set([rootId])
  const nodes = [{ record: root, depth: 0 }]
  const queue = [{ record: root, depth: 0 }]
  let truncated = false
  let depthReached = 0
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor]
    const children = byParent.get(current.record.header.id)
    if (children === undefined) continue
    for (const child of children) {
      const childId = child.header.id
      if (visited.has(childId)) continue // cycle or duplicate: one node per session
      const childDepth = current.depth + 1
      if (childDepth > maxDepth) { truncated = true; continue }
      if (rootCwd !== undefined && child.header.cwd !== rootCwd) continue // workspace guard
      if (nodes.length >= maxNodes) { truncated = true; break }
      visited.add(childId)
      nodes.push({ record: child, depth: childDepth })
      queue.push({ record: child, depth: childDepth })
      if (childDepth > depthReached) depthReached = childDepth
    }
  }
  return { ok: true, root, nodes, depthReached, truncated }
}

// --- Balance parsing ----------------------------------------------------------

export const pickBalanceInfo = (infos) => {
  if (!Array.isArray(infos) || infos.length === 0) return null
  const num = (info) => (info && info.total_balance !== undefined ? Number(info.total_balance) : NaN)
  return (
    infos.find((info) => info && info.currency === 'CNY' && num(info) > 0) ||
    infos.find((info) => num(info) > 0) ||
    infos.find((info) => info && info.currency === 'CNY') ||
    infos[0]
  )
}

/**
 * Pick the better of two road results: a non-zero balance wins over zero,
 * a CNY wallet wins over USD, and on a tie the key road wins.
 */
export const preferBalance = (keyResult, accountResult) => {
  const score = (result) => {
    if (!result || !result.ok) return -1
    return (result.total > 0 ? 2 : 0) + (result.currency === 'CNY' ? 1 : 0)
  }
  const keyScore = score(keyResult)
  const accountScore = score(accountResult)
  if (keyScore > accountScore) return keyResult
  if (accountScore > keyScore) return accountResult
  if (keyResult && keyResult.ok) return keyResult
  return accountResult
}

// --- CBR rate parsing ----------------------------------------------------------

/** Parse a windows-1251 XML value like 12,3270. */
export const xmlNumber = (value) => {
  const number = Number(String(value).trim().replace(',', '.'))
  return Number.isFinite(number) ? number : null
}

export const parseCbrXml = (xml) => {
  const dateMatch = xml.match(/<ValCurs Date="([^"]+)"/)
  const block = (code) => {
    const open = xml.indexOf('<CharCode>' + code + '</CharCode>')
    if (open === -1) return null
    const end = xml.indexOf('</Valute>', open)
    if (end === -1) return null
    return xml.slice(open, end)
  }
  const valueOf = (body, tag) => {
    if (body === null) return null
    const open = body.indexOf('<' + tag + '>')
    if (open === -1) return null
    const start = open + tag.length + 2
    const close = body.indexOf('</' + tag + '>', start)
    if (close === -1) return null
    return xmlNumber(body.slice(start, close))
  }
  const cnyBlock = block('CNY')
  const usdBlock = block('USD')
  const cnyValue = valueOf(cnyBlock, 'Value')
  if (cnyValue === null) return null
  const cnyNominal = valueOf(cnyBlock, 'Nominal')
  const usdValue = valueOf(usdBlock, 'Value')
  const usdNominal = valueOf(usdBlock, 'Nominal')
  return {
    cny: cnyValue / (cnyNominal || 1),
    usd: usdValue === null ? null : usdValue / (usdNominal || 1),
    date: dateMatch ? dateMatch[1].split('.').reverse().join('-') : '',
    source: RATE_XML_URL,
    updatedAt: new Date().toISOString(),
  }
}

export const parseCbrJsonPayload = (data) => {
  const cny = data && data.Valute && data.Valute.CNY
  const usd = data && data.Valute && data.Valute.USD
  if (!cny || !Number.isFinite(Number(cny.Value))) throw new Error('no CNY rate in payload')
  return {
    cny: Number(cny.Value) / (Number(cny.Nominal) || 1),
    usd: usd && Number.isFinite(Number(usd.Value)) ? Number(usd.Value) / (Number(usd.Nominal) || 1) : null,
    date: String(data.Date || ''),
    source: RATE_JSON_URL,
    updatedAt: new Date().toISOString(),
  }
}
