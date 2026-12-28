/**
 * Хостовая часть бандла balance-widget.
 *
 * Регистрирует:
 * - проекцию сессии `balanceWidgetCost`, которая сворачивает использование токенов по (turn, step)
 *   и оценивает его в CNY по прайс-листу DeepSeek (пиковые/непиковые часы по времени события);
 *   представление для передачи (итоги и разбивка по моделям) публикуется клиенту;
 * - веб-маршрут GET /plugins/balance-widget/snapshot, отдающий баланс аккаунта
 *   (сначала путь по API-ключу, путь по авторизованному аккаунту как запасной вариант, побеждает лучший результат),
 *   курс CNY→RUB (и USD→RUB) Банка России на текущий день с датой, а если
 *   query-параметр `session` задаёт сессию — агрегированные затраты
 *   всего поддерева parentSession этой сессии (субагенты и участники команды), с
 *   защитой от циклов, ограничениями глубины/числа узлов, 30-секундным кешем и ограниченным числом чтений холодных журналов.
 *
 * API-ключи не хранятся: путь по ключу читает DEEPSEEK_API_KEY через сервис учётных
 * данных DSH, путь по аккаунту использует опциональный сервис deepseekAccount
 * через ctx.get (не внедряется, поэтому хосты без него всё равно загружаются).
 */
import { z } from 'zod'
import {
  BALANCE_URL,
  RATE_JSON_URL,
  RATE_XML_URL,
  round6,
  initCostState,
  applyCostEvent,
  viewCostState,
  foldCostView,
  foldTitle,
  foldSubagentLabel,
  memberLabelOf,
  collectSubtree,
  pickBalanceInfo,
  preferBalance,
  parseCbrXml,
  parseCbrJsonPayload,
} from './core.js'

/** Идентификатор плагина Cordis. */
export const name = 'balance-widget'

/** Сервисы, необходимые плагину. */
export const inject = ['sessionProjections']

/** Обновлять баланс не чаще раза в 30 с, курс Банка России — не чаще раза в час. */
const BALANCE_TTL_MS = 30_000
const RATE_TTL_MS = 3_600_000
const ACCOUNT_TIMEOUT_MS = 15_000

/** Ограничения и кеш агрегации поддерева. */
const SUBTREE_TTL_MS = 30_000
const SUBTREE_MAX_DEPTH = 4
const SUBTREE_MAX_NODES = 64
const SUBTREE_MAX_READS = 8
const SUBTREE_TIMEOUT_MS = 1500
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const finiteOrNull = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

// --- Проекция затрат сессии ------------------------------------------------

const bucketShape = z.object({
  uncachedInputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  outputTokens: z.number(),
})

const tokenViewShape = z.object({
  uncachedInput: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
})

// Живой механизм проекции сравнивает два последних сырых представления через Object.is, поэтому
// представление переиспользует ссылку на результат при неизменном состоянии.
let viewCacheState = null
let viewCacheValue = null

const costProjection = {
  key: 'balanceWidgetCost',
  stateSchema: z.object({
    currentModel: z.string().nullable(),
    currentProvider: z.string().nullable(),
    last: z.object({
      turn: z.number(),
      step: z.number(),
      model: z.string(),
      buckets: bucketShape,
      phase: z.string(),
    }).nullable(),
    byModel: z.record(z.string(), bucketShape),
    phaseBuckets: z.record(z.string(), z.object({
      peak: bucketShape.optional(),
      offPeak: bucketShape.optional(),
    })),
    modelOrder: z.array(z.string()),
    inheritedEventCount: z.number().int().nonnegative(),
  }),
  init: (_header, inheritedEventCount) => initCostState(inheritedEventCount),
  apply: (state, event) => applyCostEvent(state, event),
  wire: {
    viewSchema: z.object({
      costCny: z.number(),
      currency: z.string(),
      tokens: tokenViewShape,
      models: z.array(z.string()),
      currentModel: z.string().nullable(),
      byModel: z.array(z.object({
        model: z.string(),
        costCny: z.number(),
        tokens: tokenViewShape,
      })),
    }),
    view: (state) => {
      if (state === viewCacheState) return viewCacheValue
      const result = viewCostState(state)
      viewCacheState = state
      viewCacheValue = result
      return result
    },
  },
  stateVersion: 1,
}

// --- Баланс аккаунта ---------------------------------------------------------

/** Путь по API-ключу: учётные данные DEEPSEEK_API_KEY → GET /user/balance. */
async function fetchApiKeyBalance(ctx) {
  let credentials = null
  try { credentials = ctx.get('credentials') ?? null } catch { credentials = null }
  let credential = null
  if (credentials !== null && typeof credentials.resolve === 'function') {
    try { credential = await credentials.resolve('DEEPSEEK_API_KEY') } catch { credential = undefined }
  }
  if (!credential || typeof credential.value !== 'string' || credential.value === '') {
    return { ok: false, code: 'NO_KEY', error: 'no DEEPSEEK_API_KEY credential' }
  }
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response
    try {
      response = await fetch(BALANCE_URL, {
        headers: { Authorization: 'Bearer ' + credential.value },
        signal: AbortSignal.timeout(8000),
      })
    } catch (error) {
      lastError = error
      if (attempt === 0) { await sleep(500) }
      continue
    }
    if (!response.ok) {
      lastError = new Error('HTTP ' + response.status)
      if (response.status < 500) break
      if (attempt === 0) { await sleep(500) }
      continue
    }
    let data
    try {
      data = await response.json()
    } catch {
      return { ok: false, code: 'PARSE', error: 'balance response is not JSON' }
    }
    const info = pickBalanceInfo(data && data.balance_infos)
    if (!info || info.total_balance === undefined || !Number.isFinite(Number(info.total_balance))) {
      return { ok: false, code: 'SHAPE', error: 'unexpected balance payload' }
    }
    return {
      ok: true,
      total: Number(info.total_balance),
      currency: String(info.currency || 'CNY').toUpperCase(),
      source: 'apikey',
      granted: finiteOrNull(info.granted_balance),
      toppedUp: finiteOrNull(info.topped_up_balance),
      updatedAt: new Date().toISOString(),
    }
  }
  return {
    ok: false, code: 'HTTP',
    error: 'balance request failed: ' + String(lastError && lastError.message ? lastError.message : lastError).slice(0, 200),
  }
}

/** Путь по авторизованному аккаунту: опциональный сервис deepseekAccount (кошелёк пополнения + бонусные кошельки). */
async function fetchAccountBalance(ctx) {
  let account = null
  try { account = typeof ctx.get === 'function' ? ctx.get('deepseekAccount') : null } catch { account = null }
  if (!account || typeof account.getBalance !== 'function') {
    return { ok: false, code: 'NO_SERVICE', error: 'no deepseekAccount service' }
  }
  let result
  try {
    result = await Promise.race([
      account.getBalance({
        version: 'balance-widget@1.0.0',
        locale: 'en_US',
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      }),
      sleep(ACCOUNT_TIMEOUT_MS).then(() => ({ status: 'timeout' })),
    ])
  } catch (error) {
    return { ok: false, code: 'CALL_FAILED', error: String(error && error.message ? error.message : error).slice(0, 200) }
  }
  if (!result || result.status !== 'ready') {
    return { ok: false, code: 'NOT_READY', error: 'account balance not ready' }
  }
  const normal = Array.isArray(result.value) ? result.value : []
  const bonus = Array.isArray(result.bonusWallets) ? result.bonusWallets : []
  const wallets = normal.concat(bonus).filter((wallet) => wallet && Number.isFinite(Number(wallet.balance)))
  if (wallets.length === 0) {
    return { ok: false, code: 'NO_WALLETS', error: 'account has no wallets' }
  }
  const currencyOf = (wallet) => String(wallet.currency || 'CNY').toUpperCase()
  const nonzero = wallets.filter((wallet) => Number(wallet.balance) > 0)
  const picked = nonzero.find((wallet) => currencyOf(wallet) === 'CNY') || nonzero[0] || wallets.find((wallet) => currencyOf(wallet) === 'CNY') || wallets[0]
  const currency = currencyOf(picked)
  const total = wallets.filter((wallet) => currencyOf(wallet) === currency).reduce((sum, wallet) => sum + Number(wallet.balance), 0)
  return {
    ok: true,
    total: round6(total),
    currency,
    source: 'account',
    updatedAt: new Date().toISOString(),
  }
}

// --- Курс Банка России -------------------------------------------------------

async function fetchCbrJson() {
  const response = await fetch(RATE_JSON_URL, {
    headers: { accept: 'application/json, application/javascript, text/plain, */*' },
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return parseCbrJsonPayload(JSON.parse(await response.text()))
}

async function fetchCbrXml() {
  const response = await fetch(RATE_XML_URL, { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const buffer = await response.arrayBuffer()
  // Официальный XML в windows-1251: сначала декодировать latin1, затем перекодировать байты.
  const latin1 = new TextDecoder('latin1').decode(buffer)
  const bytes = Uint8Array.from(latin1, (character) => character.charCodeAt(0))
  const xml = new TextDecoder('windows-1251').decode(bytes)
  const parsed = parseCbrXml(xml)
  if (parsed === null) throw new Error('no CNY rate in XML payload')
  return parsed
}

// --- Кеши и маршрут снимка --------------------------------------------

let balanceCache = { data: null, error: null, at: 0 }
let balanceInflight = null

const getBalanceSnapshot = (ctx) => {
  const now = Date.now()
  if (balanceCache.data && now - balanceCache.at < BALANCE_TTL_MS) return Promise.resolve(balanceCache)
  if (balanceInflight !== null) return balanceInflight
  balanceInflight = (async () => {
    // Оба пути выполняются параллельно: кошелёк по ключу может быть нулевым USD-кошельком,
    // пока авторизованный аккаунт держит реальный баланс в CNY (наблюдалось в этом профиле),
    // поэтому побеждает лучший результат, а не строгий порядок путей.
    const [keyResult, accountResult] = await Promise.all([fetchApiKeyBalance(ctx), fetchAccountBalance(ctx)])
    const result = preferBalance(keyResult, accountResult)
    balanceCache = result.ok
      ? { data: result, error: null, at: Date.now() }
      : { data: null, error: result.error || 'balance unavailable', at: Date.now() }
    return balanceCache
  })().finally(() => { balanceInflight = null })
  return balanceInflight
}

let rateCache = { data: null, error: null, at: 0 }
let rateInflight = null

const getRateSnapshot = () => {
  const now = Date.now()
  if (rateCache.data && now - rateCache.at < RATE_TTL_MS) return Promise.resolve(rateCache)
  if (rateInflight !== null) return rateInflight
  rateInflight = (async () => {
    let data = null
    let error = null
    try {
      data = await fetchCbrJson()
    } catch (jsonError) {
      try {
        data = await fetchCbrXml()
      } catch (xmlError) {
        error = 'rate unavailable: ' + String(jsonError && jsonError.message ? jsonError.message : jsonError).slice(0, 200) + '; XML: ' + String(xmlError && xmlError.message ? xmlError.message : xmlError).slice(0, 200)
        data = rateCache.data // сохранить последний удачный курс
      }
    }
    rateCache = { data, error, at: Date.now() }
    return rateCache
  })().finally(() => { rateInflight = null })
  return rateInflight
}

// --- Агрегация поддерева ------------------------------------------------------

const subtreeCache = new Map()
const subtreeInflight = new Map()
const SUBTREE_CACHE_MAX_ENTRIES = 50

/**
 * Агрегирует затраты сессии и всего её поддерева parentSession.
 * Живые узлы читаются из состояния проекции в памяти, холодные — из
 * кеша проекции; узел без кешированного состояния сворачивается из
 * валидированного журнала, с ограничением SUBTREE_MAX_READS чтений на запрос. Каждому члену
 * поддерева также назначается отображаемое имя: сначала заголовок сессии, затем метка
 * дескриптора субагента ('agent-teams:<team>:<member>' сокращается до '<member>');
 * без них клиент подставляет локализованное слово "Субагент".
 * Результат кешируется на SUBTREE_TTL_MS для каждого корня.
 * @returns {{ ok: true, root: object|null, subtree: object } | { ok: false, code: string, error?: string }}
 */
async function aggregateSubtree(ctx, rootId) {
  let query = null
  try { query = ctx.get('sessionQuery') } catch { query = null }
  if (query === null || typeof query.listSessions !== 'function' || typeof query.readSession !== 'function') {
    return { ok: false, code: 'NO_SESSION_QUERY', error: 'sessionQuery service unavailable' }
  }
  let sessions = null
  try { sessions = ctx.get('sessions') } catch { sessions = null }
  const liveSessionOf = (id) => (sessions !== null && typeof sessions.get === 'function' ? sessions.get(id) : undefined)
  let records
  try {
    records = await query.listSessions(AbortSignal.timeout(SUBTREE_TIMEOUT_MS))
  } catch (error) {
    return { ok: false, code: 'LIST_FAILED', error: String(error && error.message ? error.message : error).slice(0, 200) }
  }
  const collected = collectSubtree(records, rootId, { maxDepth: SUBTREE_MAX_DEPTH, maxNodes: SUBTREE_MAX_NODES })
  if (!collected.ok) return collected
  let readsUsed = 0
  const subagentLabelOf = (value) => (
    value !== null && typeof value === 'object' &&
    typeof value.label === 'string' && value.label !== ''
      ? value.label
      : null
  )
  const readNodeCost = async (record) => {
    const header = record.header
    const live = liveSessionOf(header.id)
    if (live !== undefined) {
      try {
        const snapshot = ctx.sessionProjections.getProjections(live, ['balanceWidgetCost', 'title', 'subagent'])
        const view = snapshot && snapshot.values ? snapshot.values.balanceWidgetCost : undefined
        if (view === undefined) return { cost: null, title: null, subagentLabel: null, error: 'LIVE_NO_VALUE' }
        const title = snapshot.values.title
        const subagentLabel = subagentLabelOf(snapshot.values.subagent)
        return {
          cost: view,
          title: typeof title === 'string' && title !== '' ? title : null,
          subagentLabel,
        }
      } catch {
        return { cost: null, title: null, subagentLabel: null, error: 'LIVE_READ_FAILED' }
      }
    }
    let cached
    try {
      cached = ctx.sessionProjections.getProjectionsFromCache(header, ['balanceWidgetCost', 'title', 'subagent'])
    } catch { cached = undefined }
    if (cached !== undefined && cached.values !== undefined) {
      const view = cached.values.balanceWidgetCost
      if (view !== undefined) {
        const title = cached.values.title
        let subagentLabel = null
        if (cached.values.subagent !== undefined) {
          subagentLabel = subagentLabelOf(cached.values.subagent)
        } else if (readsUsed < SUBTREE_MAX_READS) {
          // Для этой сессии нет контрольной строки 'subagent': метка сворачивается из
          // валидированного журнала, в рамках того же бюджета чтений.
          readsUsed += 1
          try {
            const log = await query.readSession(header.id)
            subagentLabel = foldSubagentLabel(log.events)
          } catch { subagentLabel = null }
        }
        return { cost: view, title: typeof title === 'string' && title !== '' ? title : null, subagentLabel }
      }
    }
    if (readsUsed >= SUBTREE_MAX_READS) return { cost: null, title: null, subagentLabel: null, error: 'READ_LIMIT' }
    readsUsed += 1
    try {
      const log = await query.readSession(header.id)
      return {
        cost: foldCostView(log.events, log.inheritedEventCount),
        title: foldTitle(log.events),
        subagentLabel: foldSubagentLabel(log.events),
      }
    } catch {
      return { cost: null, title: null, subagentLabel: null, error: 'READ_FAILED' }
    }
  }
  const members = []
  let rootNode = null
  let totalCostCny = 0
  const totalTokens = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  const byModelMap = new Map()
  for (const { record, depth } of collected.nodes) {
    const result = await readNodeCost(record)
    const label = memberLabelOf(result.title, result.subagentLabel)
    if (depth === 0) {
      rootNode = result.cost === null
        ? null
        : { ...result.cost, sessionId: record.header.id, label }
    } else {
      members.push({
        sessionId: record.header.id,
        label,
        origin: record.header.origin ?? null,
        depth,
        costCny: result.cost === null ? null : result.cost.costCny,
        tokens: result.cost === null ? null : result.cost.tokens,
        error: result.error ?? null,
      })
    }
    if (result.cost === null) continue
    totalCostCny += result.cost.costCny
    totalTokens.uncachedInput += result.cost.tokens.uncachedInput
    totalTokens.cacheRead += result.cost.tokens.cacheRead
    totalTokens.cacheWrite += result.cost.tokens.cacheWrite
    totalTokens.output += result.cost.tokens.output
    for (const row of result.cost.byModel) {
      const existing = byModelMap.get(row.model)
      if (existing === undefined) {
        byModelMap.set(row.model, { model: row.model, costCny: row.costCny, tokens: { ...row.tokens } })
      } else {
        existing.costCny += row.costCny
        existing.tokens.uncachedInput += row.tokens.uncachedInput
        existing.tokens.cacheRead += row.tokens.cacheRead
        existing.tokens.cacheWrite += row.tokens.cacheWrite
        existing.tokens.output += row.tokens.output
      }
    }
  }
  return {
    ok: true,
    root: rootNode,
    subtree: {
      sessionCount: collected.nodes.length,
      depthReached: collected.depthReached,
      truncated: collected.truncated,
      totalCostCny: round6(totalCostCny),
      totalTokens,
      byModel: [...byModelMap.values()].map((row) => ({ model: row.model, costCny: round6(row.costCny), tokens: row.tokens })),
      members,
    },
  }
}

const getSubtreeCosts = (ctx, rootId) => {
  const now = Date.now()
  const cached = subtreeCache.get(rootId)
  if (cached !== undefined && now - cached.at < SUBTREE_TTL_MS) return Promise.resolve(cached.value)
  const inflight = subtreeInflight.get(rootId)
  if (inflight !== undefined) return inflight
  const promise = aggregateSubtree(ctx, rootId)
    .then((value) => {
      if (value.ok) {
        if (subtreeCache.size >= SUBTREE_CACHE_MAX_ENTRIES && !subtreeCache.has(rootId)) {
          const oldest = subtreeCache.keys().next().value
          if (oldest !== undefined) subtreeCache.delete(oldest)
        }
        subtreeCache.set(rootId, { value, at: Date.now() })
      }
      return value
    })
    .finally(() => { subtreeInflight.delete(rootId) })
  subtreeInflight.set(rootId, promise)
  return promise
}

/**
 * Регистрирует проекцию затрат и маршрут снимка баланса, курса и поддерева.
 * @param {import('@deepseek-ai/cordis').Context} ctx - контекст профиля, в котором монтируется плагин.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.sessionProjections.register(costProjection), 'balance-widget: cost projection')

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/plugins/balance-widget/snapshot',
      handler: async (request, response) => {
        let sessionParam = null
        try {
          sessionParam = new URL(request.url, 'http://localhost').searchParams.get('session')
        } catch { sessionParam = null }
        const [balance, rate] = await Promise.all([getBalanceSnapshot(ctx), getRateSnapshot()])
        const payload = {
          balance: balance.data,
          balanceError: balance.error,
          rate: rate.data,
          rateError: rate.error,
          generatedAt: new Date().toISOString(),
          costs: null,
          costsError: null,
        }
        if (sessionParam !== null && SESSION_ID_PATTERN.test(sessionParam)) {
          const costs = await getSubtreeCosts(ctx, sessionParam)
          if (costs.ok) {
            payload.costs = { root: costs.root, subtree: costs.subtree }
          } else {
            payload.costsError = costs.error ?? costs.code ?? 'subtree aggregation failed'
          }
        } else if (sessionParam !== null) {
          payload.costsError = 'invalid session id'
        }
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify(payload))
      },
    }), 'balance-widget: snapshot route')
  })
}
