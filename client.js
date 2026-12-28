/**
 * Клиентская часть бандла balance-widget, поставляемая через dsh.client.
 *
 * Рендерит компактный чип в слот conversation.session.header.actions
 * с порядком 60 — справа от кнопки Team view (порядок 50). Чип —
 * сплошная акцентная капсула (непрозрачная в покое, при наведении, нажатии и
 * раскрытии), поэтому выделяется в шапке рядом с прозрачным текстом Team view.
 * Чип опрашивает хост-маршрут снимка для баланса аккаунта и курса
 * CNY→RUB Банка России, а затраты сессии читает вживую из проекции balanceWidgetCost.
 * Клик по чипу открывает поповер (монтируется в слот shell.overlay,
 * портал на уровне корня) с шапкой-иконкой, крупным блоком баланса,
 * курсом и его датой, затратами сессии по моделям и затратами поддерева
 * parentSession (субагенты/команда) с метками по имени участника или заголовку задачи;
 * поповер закрывается по клику снаружи и по Escape и вписывается в область просмотра.
 * Все цвета берутся из токенов темы --dsw-alias-* (только непрозрачные поверхности, без
 * backdrop-filter); все строки — из словарей локалей en/ru.
 */
window.__ModuleLoader__.load({
  id: 'dsh-balance-widget',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NAMESPACE = 'balance-widget'

    const dictionaries = {
      en: {
        'widget.title': 'Account balance and session cost',
        'widget.balance': 'Balance',
        'widget.rate': 'CNY→RUB rate',
        'widget.session': 'Session',
        'widget.sessionCost': 'Session cost',
        'widget.sessionCost.estimated': 'Estimated',
        'widget.subagentCosts': 'Subagent costs',
        'widget.subagent': 'Subagent',
        'widget.subtreeTotal': 'Subtree total',
        'widget.tokens': 'Tokens',
        'widget.source': 'Source',
        'widget.source.apikey': 'API key',
        'widget.source.account': 'Account',
        'widget.loading': 'Loading…',
        'widget.error': 'Failed to load data',
        'widget.retry': 'Retry',
        'widget.noData': 'No data',
        'widget.memberDepth': 'Depth',
        'widget.sessions': 'Sessions',
      },
      ru: {
        'widget.title': 'Баланс аккаунта и затраты сессии',
        'widget.balance': 'Баланс',
        'widget.rate': 'Курс CNY→RUB',
        'widget.session': 'Сессия',
        'widget.sessionCost': 'Затраты сессии',
        'widget.sessionCost.estimated': 'Оценка',
        'widget.subagentCosts': 'Затраты субагентов',
        'widget.subagent': 'Субагент',
        'widget.subtreeTotal': 'Итого по поддереву',
        'widget.tokens': 'Токены',
        'widget.source': 'Источник',
        'widget.source.apikey': 'Ключ API',
        'widget.source.account': 'Аккаунт',
        'widget.loading': 'Загрузка…',
        'widget.error': 'Не удалось загрузить данные',
        'widget.retry': 'Повторить',
        'widget.noData': 'Нет данных',
        'widget.memberDepth': 'Глубина',
        'widget.sessions': 'Сессии',
      },
    }

    // Все поверхности — непрозрачные токены темы: никаких полупрозрачных alias-фонов,
    // без --dsw-menu-surface-fill, без backdrop-filter.
    const STYLES = `
[data-balance-widget].bw-chip {
  display: inline-flex; align-items: center; gap: 6px; min-width: 0; height: 28px;
  padding: 0 8px 0 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px;
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family);
  font-size: 13px; line-height: 20px; font-weight: 500; white-space: nowrap;
  font-variant-numeric: tabular-nums; cursor: pointer;
}
.bw-chip-glyph {
  display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
  width: 18px; height: 18px; border-radius: 50%;
  background: var(--dsw-alias-button-info-fill);
  color: var(--dsw-alias-label-on-color);
  font-size: 10px; line-height: 1; font-weight: 500;
}
.bw-chip-main { color: var(--dsw-alias-label-primary); }
.bw-chip-sep { color: var(--dsw-alias-label-secondary); }
.bw-chip-cost { color: var(--dsw-alias-label-secondary); }
.bw-chip-skeleton { width: 48px; height: 12px; border-radius: 4px; background: var(--dsw-alias-interactive-bg-hover-solid); }

/* Нажатие/раскрытие/наведение: сплошная акцентная заливка с контрастным текстом. */
[data-balance-widget].bw-chip[aria-expanded="true"],
.bw-chip:active {
  background: var(--dsw-alias-button-info-fill);
  border-color: var(--dsw-alias-button-info-fill);
}
@media (hover: hover) {
  [data-balance-widget].bw-chip:not(:disabled):hover {
    background: var(--dsw-alias-button-info-fill);
    border-color: var(--dsw-alias-button-info-fill);
  }
}
[data-balance-widget].bw-chip[aria-expanded="true"] .bw-chip-main,
[data-balance-widget].bw-chip[aria-expanded="true"] .bw-chip-sep,
[data-balance-widget].bw-chip[aria-expanded="true"] .bw-chip-cost,
.bw-chip:active .bw-chip-main,
.bw-chip:active .bw-chip-sep,
.bw-chip:active .bw-chip-cost {
  color: var(--dsw-alias-label-on-color);
}
@media (hover: hover) {
  [data-balance-widget].bw-chip:not(:disabled):hover .bw-chip-main,
  [data-balance-widget].bw-chip:not(:disabled):hover .bw-chip-sep,
  [data-balance-widget].bw-chip:not(:disabled):hover .bw-chip-cost {
    color: var(--dsw-alias-label-on-color);
  }
}
[data-balance-widget].bw-chip[aria-expanded="true"] .bw-chip-glyph,
.bw-chip:active .bw-chip-glyph {
  background: var(--dsw-alias-label-on-color);
  color: var(--dsw-alias-button-info-fill);
}
@media (hover: hover) {
  [data-balance-widget].bw-chip:not(:disabled):hover .bw-chip-glyph {
    background: var(--dsw-alias-label-on-color);
    color: var(--dsw-alias-button-info-fill);
  }
}
[data-balance-widget].bw-chip:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

/* Поповер: непрозрачная приподнятая карточка с шапкой-иконкой и блоком баланса. */
.bw-popover {
  box-sizing: border-box; display: flex; flex-direction: column; gap: 10px; padding: 12px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-card-fill);
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family);
  font-size: 13px; line-height: 20px; font-variant-numeric: tabular-nums; overflow-x: hidden; overflow-y: auto;
}
.bw-popover-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.bw-popover-icon {
  display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
  width: 24px; height: 24px; border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-button-info-fill);
  color: var(--dsw-alias-label-on-color);
  font-size: 13px; line-height: 1; font-weight: 500;
}
.bw-popover-title {
  flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary);
}
.bw-hero {
  display: flex; flex-direction: column; gap: 2px; padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-3);
}
.bw-hero-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.bw-hero-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-caption); }
.bw-hero-value { font-size: 20px; line-height: 28px; font-weight: 500; color: var(--dsw-alias-label-primary); white-space: nowrap; }
.bw-hero-sub { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
.bw-divider { height: 1px; flex: 0 0 auto; background: var(--dsw-alias-border-l1); }
.bw-section { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.bw-section-title { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-caption); }
 /* Строки переносятся, а не обрезаются: подпись растёт и может переноситься,
    значение остаётся в одну строку, а подсказка уходит на отдельную строку
    с выравниванием вправо, когда строке не хватает ширины. */
 .bw-row {
   display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; row-gap: 2px; min-width: 0;
 }
 .bw-row-label {
   flex: 1 1 auto; min-width: 96px;
   color: var(--dsw-alias-label-secondary);
   overflow-wrap: break-word;
 }
 .bw-row-value { flex: 0 0 auto; color: var(--dsw-alias-label-primary); white-space: nowrap; }
 .bw-row-hint { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); font-size: 12px; white-space: nowrap; margin-left: auto; }
.bw-muted { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.bw-rate-line { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.bw-rate-line .bw-row-value { flex: 1 1 auto; }
.bw-badge {
  flex: 0 0 auto; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 18px;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-interactive-bg-hover-solid);
}
.bw-center { display: flex; align-items: center; gap: 8px; padding: 2px 0; }
.bw-error-text { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.bw-retry {
  border: 0; padding: 2px 8px; border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-interactive-bg-hover-solid); color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family); font-size: 12px; line-height: 18px; cursor: pointer;
}
@media (hover: hover) {
  .bw-retry:hover { background: var(--dsw-alias-state-business-tertiary); }
}
.bw-retry:active { background: var(--dsw-alias-state-business-tertiary); }
.bw-spinner {
  width: 14px; height: 14px; border-radius: 50%; flex: 0 0 auto;
  border: 2px solid var(--dsw-alias-bg-layer-3); border-top-color: var(--dsw-alias-label-tertiary);
  animation: bw-spin 0.8s linear infinite;
}
@keyframes bw-spin { to { transform: rotate(360deg) } }
@media (prefers-reduced-motion: reduce) { .bw-spinner { animation-duration: 2s; } }
`

    const CURRENCY_SYMBOLS = { CNY: '¥', USD: '$', RUB: '₽' }

    const formatNumber = (value, maxDigits) => {
      if (!Number.isFinite(value)) return '—'
      return new Intl.NumberFormat(undefined, { minimumFractionDigits: 0, maximumFractionDigits: maxDigits }).format(value)
    }

    const formatTokensCompact = (tokens) => {
      if (tokens === null || typeof tokens !== 'object') return '0'
      const total = (tokens.uncachedInput ?? 0) + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0) + (tokens.output ?? 0)
      return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(total)
    }

    // --- Общее состояние чипа в шапке и поповера в оверлее ------

    const store = {
      open: false,
      sessionId: null,
      anchor: null,
      chipElement: null,
      listeners: new Set(),
    }

    const emitStore = () => {
      for (const listener of store.listeners) listener()
    }

    const openPopover = (sessionId, anchor, chipElement) => {
      store.sessionId = sessionId
      store.anchor = anchor
      store.chipElement = chipElement
      store.open = true
      emitStore()
    }

    const closePopover = () => {
      if (!store.open) return
      store.open = false
      emitStore()
    }

    const setAnchor = (anchor) => {
      store.anchor = anchor
      emitStore()
    }

    const selectOpen = (s) => s.open
    const selectAnchor = (s) => s.anchor
    const selectSessionId = (s) => s.sessionId

    function useStore(selector) {
      const [value, setValue] = React.useState(() => selector(store))
      React.useEffect(() => {
        const update = () => setValue(selector(store))
        store.listeners.add(update)
        return () => { store.listeners.delete(update) }
      }, [])
      return value
    }

    function Section({ title, children }) {
      return h('div', { className: 'bw-section' }, [
        h('div', { className: 'bw-section-title' }, title),
        children,
      ])
    }

    function Divider() {
      return h('div', { className: 'bw-divider', 'aria-hidden': true })
    }

    function Row({ label, value, hint, hintTitle }) {
      return h('div', { className: 'bw-row' }, [
        h('span', { className: 'bw-row-label' }, label),
        h('span', { className: 'bw-row-value' }, value),
        hint !== null && hint !== undefined ? h('span', { className: 'bw-row-hint', title: hintTitle ?? undefined }, hint) : null,
      ])
    }

    const rateFor = (rate, currency) => {
      if (rate === null) return null
      const value = rate[String(currency).toLowerCase()]
      return Number.isFinite(value) && value > 0 ? value : null
    }

    /** Компактный чип в шапке: баланс в рублях и живые затраты сессии. */
    function BalanceChip({ t, useProjection, sessionId }) {
      const projection = typeof useProjection === 'function' ? useProjection('balanceWidgetCost') : undefined
      const [snapshot, setSnapshot] = React.useState(null)
      const chipRef = React.useRef(null)
      const open = useStore(selectOpen)

      React.useEffect(() => {
        let cancelled = false
        let timer = null
        const poll = async () => {
          try {
            const response = await fetch('/plugins/balance-widget/snapshot', { headers: { accept: 'application/json' } })
            if (!response.ok) return
            const payload = await response.json()
            if (!cancelled) setSnapshot(payload)
          } catch (error) {
            // Кратковременный сбой сети: сохранить предыдущий снимок; следующий опрос повторит попытку.
            void error
          }
        }
        void poll()
        timer = setInterval(() => { void poll() }, 60_000)
        const onVisible = () => { if (document.visibilityState === 'visible') void poll() }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          cancelled = true
          if (timer !== null) clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
          closePopover()
        }
      }, [])

      const translate = typeof t === 'function' ? t : (key) => dictionaries.en[key] ?? key
      const rate = snapshot && snapshot.rate ? snapshot.rate : null
      const balance = snapshot && snapshot.balance ? snapshot.balance : null
      const costCny = projection && typeof projection.costCny === 'number' ? projection.costCny : null

      const balanceRate = balance !== null ? rateFor(rate, balance.currency) : null
      const balanceRub = balance !== null && balanceRate !== null ? balance.total * balanceRate : null
      const costRate = rateFor(rate, 'CNY')
      const costRub = costCny !== null && costRate !== null ? costCny * costRate : null

      const titleParts = []
      if (balance !== null) {
        const symbol = CURRENCY_SYMBOLS[balance.currency] || ''
        titleParts.push(translate('widget.balance') + ': ' + formatNumber(balance.total, 4) + ' ' + (symbol || balance.currency) +
          (balanceRub !== null ? ' ≈ ' + formatNumber(balanceRub, 2) + ' ₽' : ''))
      }
      if (rate !== null) {
        titleParts.push(translate('widget.rate') + ': ' + formatNumber(rate.cny, 4) + ' ₽ (' + String(rate.date || '').slice(0, 10) + ')')
      }
      if (costCny !== null) {
        titleParts.push(translate('widget.session') + ': ' + formatNumber(costCny, 4) + ' ¥' +
          (costRub !== null ? ' ≈ ' + formatNumber(costRub, 2) + ' ₽' : ''))
      }
      if (snapshot && snapshot.balanceError) titleParts.push(String(snapshot.balanceError))
      const title = titleParts.join(' · ') || translate('widget.noData')

      const loading = snapshot === null
      let mainText = '—'
      if (balanceRub !== null) mainText = formatNumber(balanceRub, 2) + ' ₽'
      else if (balance !== null && balanceRate === null) mainText = formatNumber(balance.total, 2) + ' ' + (CURRENCY_SYMBOLS[balance.currency] || balance.currency)
      const costText = costRub !== null
        ? formatNumber(costRub, 2) + ' ₽'
        : (costCny !== null ? formatNumber(costCny, 4) + ' ¥' : null)

      const onToggle = () => {
        if (store.open) {
          closePopover()
          return
        }
        const element = chipRef.current
        if (element === null) return
        openPopover(sessionId, element.getBoundingClientRect(), element)
      }

      return h('button', {
        type: 'button',
        className: 'bw-chip',
        ref: chipRef,
        title,
        'aria-label': translate('widget.title'),
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        onClick: onToggle,
        'data-balance-widget': true,
      }, [
        h('span', { className: 'bw-chip-glyph', 'aria-hidden': true }, '₽'),
        loading
          ? h('span', { className: 'bw-chip-skeleton', 'aria-hidden': true })
          : h('span', { className: 'bw-chip-main' }, mainText),
        costText !== null && !loading ? h('span', { className: 'bw-chip-sep', 'aria-hidden': true }, '·') : null,
        costText !== null && !loading ? h('span', { className: 'bw-chip-cost' }, costText) : null,
      ])
    }

    /** Поповер с порталом в корне, шапкой-иконкой, блоком баланса и деталями затрат. */
    function BalancePopover({ t }) {
      const open = useStore(selectOpen)
      const sessionId = useStore(selectSessionId)
      const anchor = useStore(selectAnchor)
      const [state, setState] = React.useState({ data: null, loading: false, error: null })
      const [nonce, setNonce] = React.useState(0)
      const [placement, setPlacement] = React.useState('down')
      const panelRef = React.useRef(null)

      React.useEffect(() => {
        if (!open) {
          setState({ data: null, loading: false, error: null })
          return
        }
        let cancelled = false
        const load = async () => {
          if (!sessionId) return
          setState((previous) => ({ data: previous.data, loading: true, error: null }))
          try {
            const response = await fetch('/plugins/balance-widget/snapshot?session=' + encodeURIComponent(sessionId), { headers: { accept: 'application/json' } })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const payload = await response.json()
            if (!cancelled) setState({ data: payload, loading: false, error: null })
          } catch (error) {
            if (!cancelled) setState((previous) => ({ data: previous.data, loading: false, error: String((error && error.message) || error) }))
          }
        }
        void load()
        const timer = setInterval(() => { void load() }, 30_000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [open, sessionId, nonce])

      React.useEffect(() => {
        if (!open) return
        const onPointerDown = (event) => {
          const target = event.target
          if (target instanceof Node && panelRef.current !== null && panelRef.current.contains(target)) return
          if (target instanceof Node && store.chipElement !== null && store.chipElement.contains(target)) return
          closePopover()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') closePopover()
        }
        const refresh = () => {
          if (store.chipElement !== null) setAnchor(store.chipElement.getBoundingClientRect())
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown)
        window.addEventListener('resize', refresh)
        document.addEventListener('scroll', refresh, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown)
          window.removeEventListener('resize', refresh)
          document.removeEventListener('scroll', refresh, true)
        }
      }, [open])

      React.useEffect(() => {
        if (!open || anchor === null) return
        const panel = panelRef.current
        const height = panel === null ? 320 : panel.offsetHeight
        const fitsBelow = anchor.bottom + height + 4 <= window.innerHeight - 12
        setPlacement(fitsBelow ? 'down' : 'up')
      }, [open, anchor, state.data])

      if (!open || anchor === null) return null

      const translate = typeof t === 'function' ? t : (key) => dictionaries.en[key] ?? key
      const margin = 12
      const gap = 4
      const width = Math.min(320, window.innerWidth - margin * 2)
      const maxHeight = Math.min(560, window.innerHeight - margin * 2)
      const right = Math.max(margin, Math.min(window.innerWidth - width - margin, window.innerWidth - anchor.right))
      const style = placement === 'up'
        ? { position: 'fixed', right, bottom: window.innerHeight - anchor.top + gap, width, maxHeight, pointerEvents: 'auto' }
        : { position: 'fixed', top: anchor.bottom + gap, right, width, maxHeight, pointerEvents: 'auto' }

      const data = state.data
      const balance = data && data.balance ? data.balance : null
      const rate = data && data.rate ? data.rate : null
      const costs = data ? data.costs : null
      const cnyRate = rateFor(rate, 'CNY')
      const balanceRate = balance !== null ? rateFor(rate, balance.currency) : null
      const balanceRub = balance !== null && balanceRate !== null ? balance.total * balanceRate : null
      const rootCost = costs !== null && costs.root ? costs.root : null
      const subtree = costs !== null && costs.subtree ? costs.subtree : null

      const renderCost = (costCny) => formatNumber(costCny, 4) + ' ¥' + (cnyRate !== null ? ' ≈ ' + formatNumber(costCny * cnyRate, 2) + ' ₽' : '')

      let body = null
      if (data === null) {
        body = h('div', { className: 'bw-center' }, state.error !== null
          ? [
            h('span', { className: 'bw-error-text' }, translate('widget.error')),
            h('button', { type: 'button', className: 'bw-retry', onClick: () => setNonce((value) => value + 1) }, translate('widget.retry')),
          ]
          : [
            h('span', { className: 'bw-spinner', 'aria-hidden': true }),
            h('span', { className: 'bw-muted' }, translate('widget.loading')),
          ])
      } else {
        const hero = h('div', { className: 'bw-hero' }, [
          h('div', { className: 'bw-hero-top' }, [
            h('span', { className: 'bw-hero-label' }, translate('widget.balance')),
            balance !== null
              ? h('span', { className: 'bw-badge' }, translate(balance.source === 'apikey' ? 'widget.source.apikey' : 'widget.source.account'))
              : null,
          ]),
          balance !== null
            ? h('div', { className: 'bw-hero-value' },
              formatNumber(balance.total, 4) + ' ' + (CURRENCY_SYMBOLS[balance.currency] || balance.currency) +
              (balanceRub !== null ? ' ≈ ' + formatNumber(balanceRub, 2) + ' ₽' : ''))
            : h('div', { className: 'bw-muted' }, data.balanceError ? translate('widget.error') : translate('widget.noData')),
          balance !== null && balanceRub !== null && rate !== null
            ? h('div', { className: 'bw-hero-sub' }, translate('widget.rate') + ' ' + formatNumber(rate.cny, 4) + ' ₽')
            : null,
        ])

        const rateSection = h(Section, { title: translate('widget.rate') },
          rate !== null
            ? h('div', { className: 'bw-rate-line' }, [
              h('span', { className: 'bw-row-value' }, formatNumber(rate.cny, 4) + ' ₽'),
              rate.date ? h('span', { className: 'bw-muted' }, String(rate.date).slice(0, 10)) : null,
            ])
            : h('div', { className: 'bw-muted' }, data.rateError ? translate('widget.error') : translate('widget.noData')))

        const costSection = h(Section, { title: translate('widget.sessionCost') },
          rootCost !== null
            ? [
              h(Row, {
                label: translate('widget.sessionCost.estimated'),
                value: renderCost(rootCost.costCny),
                hint: formatTokensCompact(rootCost.tokens) + ' ' + translate('widget.tokens').toLowerCase(),
              }),
              ...(Array.isArray(rootCost.byModel) ? rootCost.byModel : []).map((row) => h(Row, {
                key: row.model,
                label: row.model,
                value: renderCost(row.costCny),
                hint: formatTokensCompact(row.tokens),
              })),
            ]
            : h('div', { className: 'bw-muted' }, data.costsError ? translate('widget.error') : translate('widget.noData')))

        const subagentSection = h(Section, { title: translate('widget.subagentCosts') },
          subtree === null
            ? h('div', { className: 'bw-muted' }, data.costsError ? translate('widget.error') : translate('widget.noData'))
            : subtree.members.length === 0
              ? h('div', { className: 'bw-muted' }, translate('widget.noData'))
              : [
                ...subtree.members.map((member) => h(Row, {
                  key: member.sessionId,
                  label: member.label ?? translate('widget.subagent'),
                  value: member.costCny !== null ? renderCost(member.costCny) : '—',
                  hint: String(member.depth),
                  hintTitle: translate('widget.memberDepth') + ': ' + member.depth,
                })),
                h(Row, {
                  label: translate('widget.subtreeTotal'),
                  value: renderCost(subtree.totalCostCny),
                  hint: String(subtree.sessionCount) + ' ' + translate('widget.sessions').toLowerCase(),
                }),
              ])

        body = h(React.Fragment, null, [
          hero,
          h(Divider),
          rateSection,
          h(Divider),
          costSection,
          h(Divider),
          subagentSection,
          state.error !== null
            ? h('div', { className: 'bw-center' }, [
              h('span', { className: 'bw-error-text' }, translate('widget.error')),
              h('button', { type: 'button', className: 'bw-retry', onClick: () => setNonce((value) => value + 1) }, translate('widget.retry')),
            ])
            : null,
        ])
      }

      return h('div', {
        ref: panelRef,
        role: 'dialog',
        'aria-label': translate('widget.title'),
        className: 'bw-popover',
        style,
      }, [
        h('div', { className: 'bw-popover-head' }, [
          h('span', { className: 'bw-popover-icon', 'aria-hidden': true }, '₽'),
          h('span', { className: 'bw-popover-title' }, translate('widget.title')),
        ]),
        h(Divider),
        body,
      ])
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-balance-widget-styles', '')
          style.textContent = STYLES
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'balance-widget: styles')
        ctx.effect(() => ctx.locale.register(NAMESPACE, dictionaries), 'balance-widget: dictionaries')
        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'balance-widget',
          order: 60,
          locale: NAMESPACE,
        }, BalanceChip))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'balance-widget-popover',
          order: 70,
          locale: NAMESPACE,
        }, BalancePopover))
      },
    }
  },
})
