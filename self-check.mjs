/**
 * Офлайн-самопроверка бандла balance-widget. Работает под обычным Node
 * без доступа к сети и проверяет чистое ядро (core.js): цены DeepSeek
 * (пиковые/непиковые часы, праздники Китая), свёртку «использование → затраты»
 * (дедупликация, повтор, наследование при форке, разбивка по моделям), обход
 * поддерева parentSession (родитель и потомки, ограничения глубины/узлов,
 * защита cwd, циклы) и парсеры ответов баланса/курса.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  phaseAt,
  priceFor,
  V4_RATES,
  LEGACY_RATES,
  DEFAULT_RATE,
  foldCostView,
  foldTitle,
  foldSubagentLabel,
  formatSubagentLabel,
  memberLabelOf,
  collectSubtree,
  pickBalanceInfo,
  preferBalance,
  parseCbrJsonPayload,
  parseCbrXml,
} from './core.js'

let passed = 0
const test = (name, fn) => {
  fn()
  passed += 1
  console.log('ok - ' + name)
}
const approx = (actual, expected, epsilon = 1e-9) => {
  assert.ok(Math.abs(actual - expected) < epsilon, 'expected ≈ ' + expected + ', got ' + actual)
}

// Опорные моменты по пекинским часам: 5 января 2026 — понедельник, 10 января — суббота,
// 16 февраля — понедельник внутри периода Праздника весны.
const peakMonday = Date.UTC(2026, 0, 5, 2, 0) // 10:00 по Пекину, будний день
const nightMonday = Date.UTC(2026, 0, 5, 23, 0) // 07:00 по Пекину следующего дня
const saturdayNoon = Date.UTC(2026, 0, 10, 4, 0) // 12:00 по Пекину, суббота
const holidayMonday = Date.UTC(2026, 1, 16, 2, 0) // 10:00 по Пекину, праздник

const usageEvent = (usage, seq, time, extra = {}) => ({
  type: 'assistant/message',
  seq,
  time,
  data: { usage: { ...usage }, ...extra },
})
const modelEvent = (model, seq, time) => ({
  type: 'request/header',
  seq,
  time,
  data: { header: { config: { model } } },
})
const retryEvent = (turn, step, seq, time) => ({
  type: 'llm/retry-started',
  seq,
  time,
  data: { turn, step },
})

// --- Цены: фаза тарификации --------------------------------------------------

try {

test('phaseAt: weekday Beijing peak window is peak', () => {
  assert.equal(phaseAt(peakMonday), 'peak')
})
test('phaseAt: night on a weekday is off-peak', () => {
  assert.equal(phaseAt(nightMonday), 'offPeak')
})
test('phaseAt: weekend is off-peak', () => {
  assert.equal(phaseAt(saturdayNoon), 'offPeak')
})
test('phaseAt: CN holiday 2026-02-16 is off-peak', () => {
  assert.equal(phaseAt(holidayMonday), 'offPeak')
})

// --- Цены: таблицы моделей ---------------------------------------------------

test('priceFor: deepseek v4 pro peak rate', () => {
  assert.deepEqual(priceFor('deepseek-v4-pro', 'peak'), V4_RATES.peak.pro)
})
test('priceFor: deepseek v4 flash off-peak rate', () => {
  assert.deepEqual(priceFor('deepseek-v4-flash', 'offPeak'), V4_RATES.offPeak.flash)
})
test('priceFor: legacy deepseek-chat rate', () => {
  assert.deepEqual(priceFor('deepseek-chat', 'peak'), LEGACY_RATES['deepseek-chat'])
})
test('priceFor: non-deepseek model falls back to the default', () => {
  assert.deepEqual(priceFor('anthropic-claude-4', 'peak'), DEFAULT_RATE)
})

// --- Свёртка «использование → затраты» ----------------------------------------------------------

test('fold: peak pro pricing is exact', () => {
  const events = [
    modelEvent('deepseek-v4-pro', 0, peakMonday),
    usageEvent({ inputTokens: 1_000_000, outputTokens: 1000 }, 1, peakMonday),
  ]
  const view = foldCostView(events, 0)
  approx(view.costCny, 9.027) // 1 млн·¥9 + 1 тыс.·¥27 за 1 млн
  assert.equal(view.byModel.length, 1)
  assert.equal(view.byModel[0].model, 'deepseek-v4-pro')
  approx(view.byModel[0].costCny, 9.027)
  assert.equal(view.tokens.uncachedInput, 1_000_000)
  assert.equal(view.tokens.output, 1000)
})

test('fold: off-peak flash pricing', () => {
  const events = [
    modelEvent('deepseek-v4-flash', 0, saturdayNoon),
    usageEvent({ inputTokens: 1_000_000 }, 1, saturdayNoon),
  ]
  const view = foldCostView(events, 0)
  approx(view.costCny, 1) // непиковая flash, cacheMiss ¥1 за 1 млн
})

test('fold: legacy model pricing', () => {
  const events = [
    modelEvent('deepseek-chat', 0, peakMonday),
    usageEvent({ inputTokens: 1_000_000 }, 1, peakMonday),
  ]
  const view = foldCostView(events, 0)
  approx(view.costCny, 1) // legacy, cacheMiss ¥1 за 1 млн
})

test('fold: identical (turn, step) usage is counted once', () => {
  const usage = { inputTokens: 1000 }
  const events = [
    modelEvent('deepseek-v4-pro', 0, peakMonday),
    usageEvent(usage, 1, peakMonday, { turn: 0, step: 0 }),
    usageEvent(usage, 2, peakMonday, { turn: 0, step: 0 }),
  ]
  const view = foldCostView(events, 0)
  approx(view.costCny, 0.009) // 1000·¥9 за 1 млн, однократно
})

test('fold: a retried slot adds anew after llm/retry-started', () => {
  const usage = { inputTokens: 1000 }
  const events = [
    modelEvent('deepseek-v4-pro', 0, peakMonday),
    usageEvent(usage, 1, peakMonday, { turn: 0, step: 0 }),
    retryEvent(0, 0, 2, peakMonday),
    usageEvent(usage, 3, peakMonday, { turn: 0, step: 0 }),
  ]
  const view = foldCostView(events, 0)
  approx(view.costCny, 0.018) // обе попытки учтены
})

test('fold: fork-inherited events are not counted', () => {
  const events = [
    modelEvent('deepseek-v4-pro', 0, peakMonday),
    usageEvent({ inputTokens: 1_000_000 }, 1, peakMonday),
  ]
  const view = foldCostView(events, 2)
  assert.equal(view.costCny, 0)
  assert.equal(view.tokens.uncachedInput, 0)
})

test('fold: per-model breakdown covers both models', () => {
  const events = [
    modelEvent('deepseek-v4-pro', 0, peakMonday),
    usageEvent({ inputTokens: 1000 }, 1, peakMonday, { turn: 0, step: 0 }),
    modelEvent('deepseek-v4-flash', 2, saturdayNoon),
    usageEvent({ inputTokens: 2000 }, 3, saturdayNoon, { turn: 1, step: 0 }),
  ]
  const view = foldCostView(events, 0)
  assert.equal(view.byModel.length, 2)
  assert.deepEqual(view.models, ['deepseek-v4-pro', 'deepseek-v4-flash'])
  approx(view.byModel[0].costCny, 0.009)
  approx(view.byModel[1].costCny, 0.002) // 2000·¥1 за 1 млн
  approx(view.costCny, 0.011)
})

test('fold: title comes from the last session/title event', () => {
  const events = [
    { type: 'session/title', seq: 0, data: { title: 'First' } },
    { type: 'session/title', seq: 1, data: { title: 'Latest title' } },
  ]
  assert.equal(foldTitle(events), 'Latest title')
})

// --- Метки участников-субагентов ---------------------------------------------------

test('label: foldSubagentLabel returns the last descriptor label', () => {
  const events = [
    { type: 'subagent/descriptor', seq: 0, data: { mode: 'continuable', label: 'agent-teams:balance-widget:engineer' } },
    { type: 'subagent/descriptor', seq: 1, data: { mode: 'continuable', label: 'agent-teams:other:reviewer' } },
  ]
  assert.equal(foldSubagentLabel(events), 'agent-teams:other:reviewer')
})

test('label: foldSubagentLabel is null without a descriptor', () => {
  assert.equal(foldSubagentLabel([{ type: 'session/title', seq: 0, data: { title: 'Plain' } }]), null)
})

test('label: foldSubagentLabel skips descriptors without a label', () => {
  const events = [
    { type: 'subagent/descriptor', seq: 0, data: { mode: 'one-shot' } },
    { type: 'subagent/descriptor', seq: 1, data: { mode: 'continuable', label: 'task-name' } },
  ]
  assert.equal(foldSubagentLabel(events), 'task-name')
})

test('label: formatSubagentLabel shortens agent-teams labels to the member', () => {
  assert.equal(formatSubagentLabel('agent-teams:balance-widget:engineer'), 'engineer')
  assert.equal(formatSubagentLabel('agent-teams:team:member'), 'member')
})

test('label: formatSubagentLabel passes other labels through', () => {
  assert.equal(formatSubagentLabel('some-task-label'), 'some-task-label')
  assert.equal(formatSubagentLabel(''), null)
  assert.equal(formatSubagentLabel(42), null)
  assert.equal(formatSubagentLabel(null), null)
})

test('label: memberLabelOf prefers the title over the subagent label', () => {
  assert.equal(memberLabelOf('Build the widget', 'agent-teams:balance-widget:engineer'), 'Build the widget')
  assert.equal(memberLabelOf(null, 'agent-teams:balance-widget:engineer'), 'engineer')
  assert.equal(memberLabelOf('', 'task-name'), 'task-name')
  assert.equal(memberLabelOf(null, null), null)
})

// --- Обход поддерева сессий ------------------------------------------------

const record = (id, parentSession, options = {}) => ({
  header: {
    id,
    parentSession,
    cwd: options.cwd ?? '/w',
    createdAt: options.createdAt ?? 0,
    origin: options.origin,
  },
})

test('subtree: parent and children collected breadth-first', () => {
  const records = [
    record('r', undefined),
    record('c1', 'r', { createdAt: 1 }),
    record('c2', 'r', { createdAt: 2 }),
    record('g1', 'c1', { createdAt: 3 }),
  ]
  const result = collectSubtree(records, 'r')
  assert.equal(result.ok, true)
  assert.deepEqual(result.nodes.map((node) => node.record.header.id), ['r', 'c1', 'c2', 'g1'])
  assert.deepEqual(result.nodes.map((node) => node.depth), [0, 1, 1, 2])
  assert.equal(result.depthReached, 2)
  assert.equal(result.truncated, false)
  assert.equal(result.root.header.id, 'r')
})

test('subtree: depth cap stops deep chains and reports truncation', () => {
  const records = [
    record('r', undefined),
    record('c1', 'r'),
    record('g1', 'c1'),
    record('g2', 'g1'),
  ]
  const result = collectSubtree(records, 'r', { maxDepth: 1 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.nodes.map((node) => node.record.header.id), ['r', 'c1'])
  assert.equal(result.truncated, true)
})

test('subtree: node cap stops wide trees and reports truncation', () => {
  const records = [
    record('r', undefined),
    record('c1', 'r', { createdAt: 1 }),
    record('c2', 'r', { createdAt: 2 }),
    record('c3', 'r', { createdAt: 3 }),
  ]
  const result = collectSubtree(records, 'r', { maxNodes: 2 })
  assert.equal(result.ok, true)
  assert.equal(result.nodes.length, 2)
  assert.equal(result.truncated, true)
})

test('subtree: children outside the root workspace are skipped', () => {
  const records = [
    record('r', undefined, { cwd: '/w' }),
    record('c1', 'r', { cwd: '/w' }),
    record('alien', 'r', { cwd: '/other' }),
  ]
  const result = collectSubtree(records, 'r')
  assert.equal(result.ok, true)
  assert.deepEqual(result.nodes.map((node) => node.record.header.id), ['r', 'c1'])
  assert.equal(result.truncated, false)
})

test('subtree: a duplicated record forming a cycle terminates and dedupes', () => {
  // У каждой сохранённой шапки один parentSession, поэтому достижимый цикл в
  // графе потомков означает повреждённые/дублированные строки корпуса: здесь сессия
  // "a" встречается и как дочерняя у "r", и как дочерняя у "b" (a→b→a).
  const records = [
    record('r', undefined),
    record('a', 'r', { createdAt: 1 }),
    record('b', 'a', { createdAt: 2 }),
    record('a', 'b', { createdAt: 3 }),
  ]
  const result = collectSubtree(records, 'r')
  assert.equal(result.ok, true)
  assert.deepEqual(result.nodes.map((node) => node.record.header.id), ['r', 'a', 'b'])
  assert.equal(result.truncated, false)
})

test('subtree: unknown root reports NO_ROOT', () => {
  const result = collectSubtree([record('r', undefined)], 'missing')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NO_ROOT')
})

// --- Разбор ответов баланса и курса -----------------------------------------

test('pickBalanceInfo: non-zero CNY wallet wins over zero USD', () => {
  const infos = [
    { currency: 'USD', total_balance: 0 },
    { currency: 'CNY', total_balance: 20.62 },
  ]
  const picked = pickBalanceInfo(infos)
  assert.equal(picked.currency, 'CNY')
  assert.equal(picked.total_balance, 20.62)
})

test('pickBalanceInfo: empty list is null', () => {
  assert.equal(pickBalanceInfo([]), null)
})

test('preferBalance: non-zero account beats zero key wallet', () => {
  const key = { ok: true, total: 0, currency: 'USD', source: 'apikey' }
  const account = { ok: true, total: 20.62, currency: 'CNY', source: 'account' }
  assert.equal(preferBalance(key, account), account)
})

test('preferBalance: key road wins a full tie', () => {
  const key = { ok: true, total: 0, currency: 'USD', source: 'apikey' }
  const account = { ok: true, total: 0, currency: 'USD', source: 'account' }
  assert.equal(preferBalance(key, account), key)
})

test('preferBalance: a failed road never beats an ok one', () => {
  const key = { ok: false, code: 'NO_KEY', error: 'none' }
  const account = { ok: true, total: 0, currency: 'USD', source: 'account' }
  assert.equal(preferBalance(key, account), account)
})

test('parseCbrJsonPayload: cbr-xml-daily JSON parses', () => {
  const payload = {
    Date: '2026-12-26',
    Valute: {
      CNY: { Value: 12.327, Nominal: 1 },
      USD: { Value: 101.5, Nominal: 1 },
    },
  }
  const parsed = parseCbrJsonPayload(payload)
  approx(parsed.cny, 12.327)
  approx(parsed.usd, 101.5)
  assert.equal(parsed.date, '2026-12-26')
})

test('parseCbrJsonPayload: missing CNY rejects', () => {
  assert.throws(() => parseCbrJsonPayload({ Valute: { USD: { Value: 101.5 } } }))
})

test('parseCbrXml: windows-1251-style XML parses', () => {
  const xml = [
    '<ValCurs Date="26.12.2026">',
    '<Valute><CharCode>CNY</CharCode><Nominal>1</Nominal><Value>12,3270</Value></Valute>',
    '<Valute><CharCode>USD</CharCode><Nominal>1</Nominal><Value>101,5000</Value></Valute>',
    '</ValCurs>',
  ].join('')
  const parsed = parseCbrXml(xml)
  assert.notEqual(parsed, null)
  approx(parsed.cny, 12.327)
  approx(parsed.usd, 101.5)
  assert.equal(parsed.date, '2026-12-26')
})

test('parseCbrXml: XML without CNY is null', () => {
  const xml = '<ValCurs Date="26.12.2026"><Valute><CharCode>USD</CharCode><Nominal>1</Nominal><Value>101,5000</Value></Valute></ValCurs>'
  assert.equal(parseCbrXml(xml), null)
})

// --- Статический контракт UI и локалей ---------------------------------------------

const bundleDir = new URL('.', import.meta.url)
const rawClientSource = readFileSync(new URL('./client.js', bundleDir), 'utf8')
// Удалить комментарии, чтобы проверки контракта проверяли стили, а не текст.
const clientSource = rawClientSource.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
const enDict = JSON.parse(readFileSync(new URL('./locale/en.json', bundleDir), 'utf8'))
const ruDict = JSON.parse(readFileSync(new URL('./locale/ru.json', bundleDir), 'utf8'))

test('ui: client has no translucent surface tokens or backdrop-filter', () => {
  const forbidden = [
    '--dsw-menu-surface-fill',
    'backdrop-filter',
    'background: transparent',
    'var(--dsw-alias-interactive-bg-hover)',
    'var(--dsw-alias-interactive-bg-active)',
  ]
  for (const token of forbidden) {
    assert.ok(!clientSource.includes(token), 'client.js must not contain ' + token)
  }
})

test('ui: chip and popover are built from opaque theme tokens', () => {
  for (const token of [
    '--dsw-alias-state-business-tertiary',
    '--dsw-alias-button-info-fill',
    '--dsw-alias-label-on-color',
    '--dsw-alias-card-fill',
    '--dsw-alias-bg-layer-3',
    '--dsw-alias-interactive-bg-hover-solid',
  ]) {
    assert.ok(clientSource.includes(token), 'client.js must use ' + token)
  }
})

test('ui: chip keeps height 28px, 13px font, weight 500 and a focus ring', () => {
  assert.ok(clientSource.includes('height: 28px'))
  assert.ok(clientSource.includes('font-size: 13px'))
  assert.ok(clientSource.includes('font-weight: 500'))
  assert.ok(clientSource.includes(':focus-visible'))
  assert.ok(clientSource.includes('font-variant-numeric: tabular-nums'))
})

 test('ui: row labels wrap without truncation, hint wraps right, value stays on one line', () => {
   const ruleOf = (selector) => {
     const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
     const match = clientSource.match(new RegExp(escaped + '\\s*\\{[^}]*\\}', 's'))
     assert.ok(match !== null, 'client.js must define ' + selector)
     return match[0]
   }
   const label = ruleOf('.bw-row-label')
   for (const forbidden of ['text-overflow', 'ellipsis', 'white-space: nowrap', 'overflow: hidden']) {
     assert.ok(!label.includes(forbidden), '.bw-row-label must not use ' + forbidden)
   }
   const row = ruleOf('.bw-row')
   assert.ok(row.includes('flex-wrap: wrap'), '.bw-row must wrap so the hint can drop to its own line')
   const value = ruleOf('.bw-row-value')
   assert.ok(value.includes('white-space: nowrap'), '.bw-row-value must stay on one line')
   const hint = ruleOf('.bw-row-hint')
   assert.ok(hint.includes('white-space: nowrap'), '.bw-row-hint must stay on one line')
   assert.ok(hint.includes('margin-left: auto'), '.bw-row-hint must right-align when it wraps')
   const popover = ruleOf('.bw-popover')
   assert.ok(popover.includes('overflow-x: hidden'), '.bw-popover must not scroll horizontally')
 })
 
test('ui: subagent label falls back to the localized word, never the session id', () => {
  assert.ok(!clientSource.includes('shortId'), 'client.js must not shorten session ids into labels')
  assert.ok(clientSource.includes("translate('widget.subagent')"), 'client.js must fall back to the localized subagent word')
})

test('locale: en and ru dictionaries have equal key sets', () => {
  const keysOf = (dict) => Object.keys(dict).filter((key) => key !== 'meta').sort()
  assert.deepEqual(keysOf(ruDict), keysOf(enDict))
  assert.ok(Object.keys(enDict).includes('widget.subagent'), 'the new widget.subagent key must exist')
})

test('locale: every dictionary key is referenced in client.js', () => {
  for (const key of Object.keys(enDict)) {
    if (key === 'meta') continue
    assert.ok(clientSource.includes("'" + key + "'"), 'client.js must reference ' + key)
  }
})

  console.log('\nSelf-check passed: ' + passed + ' checks')
} catch (error) {
  console.error('\nSelf-check FAILED after ' + passed + ' passed checks:')
  console.error(error)
  process.exitCode = 1
}
