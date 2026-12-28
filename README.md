# dsh-balance-widget

A DeepSeek Harness plugin that adds a balance and session-cost widget to the chat header, immediately to the right of the Team view button.

The chip shows the account balance in rubles, converted at the Central Bank of Russia CNY→RUB rate for the current day, and the current session's estimated cost in rubles. Clicking the chip opens a popover with the balance and its source, the rate and its date, the session cost by model, and the costs of subagent and team-member sessions with a subtree total.

![Balance widget in the session header](docs/preview.svg)

## Installation

Requires DeepSeek Harness `^0.2.3-alpha.3 || ^0.3.0-0` and Node `^22.19.0` or `>=24.0.0`.

Install the bundle into the `web` profile with the DSH plugin manager and choose the repository spec:

- In the Web UI, open the plugin manager and install the bundle `github:d1sable-pc/dsh_balance_CNY_RUB`.
- Or ask an agent session to call `plugin_manager` with `action: "install_bundle"` and `target: "github:d1sable-pc/dsh_balance_CNY_RUB"`.

Then make sure the `dsh-balance-widget` bundle is enabled and reload the Web UI. The plugin exposes no settings; it reads the balance from the existing DSH credentials or DeepSeek account.

CLI alternative: `dsh plugin --profile web add github:d1sable-pc/dsh_balance_CNY_RUB`, then select the `dsh-balance-widget` bundle in the plugin manager.

## Data sources

- **Balance** — read through the DSH credentials service (`DEEPSEEK_API_KEY`, `https://api.deepseek.com/user/balance`) and the optional signed-in DeepSeek account service. When both answer, the better result wins. No keys are stored.
- **CNY→RUB rate** — `https://www.cbr-xml-daily.ru/daily_json.js`, with `https://www.cbr.ru/scripts/XML_daily.asp` as the fallback.
- **Cost** — a local estimate from token usage at DeepSeek list prices (peak and off-peak billing by event time, Chinese 2026 holidays all-day off-peak, legacy rates for retired models, a conservative default for other models). It is not a bill.

The host serves one authenticated route, `GET /plugins/balance-widget/snapshot`, which the browser polls every 30 seconds. Balance and cost snapshots are cached for 30 seconds; the exchange rate is cached for one hour.

## How the cost is computed

Consumption is folded into a session projection, `balanceWidgetCost`, from assistant `usage` records; a retry rolls back the step it replaces. The popover adds every session in the current session's `parentSession` subtree, up to depth 4 and 64 nodes, reading live projections first, cached projections next, and validated logs last. Subagent sessions are labelled with the member name or task title from the `subagent` projection, never with a session id.

## Layout

```
index.js          host plugin: the cost projection, the snapshot route, the balance and rate readers
core.js           pure helpers: pricing, usage→cost fold, subtree traversal, balance and rate parsers
client.js         browser module: the header chip and the popover (dsh.client)
locale/           en and ru dictionaries
docs/             DETAIL.md and the preview illustration
self-check.mjs    offline checks for core helpers, projection fold, and style/locale contracts
cordis.patch.yml  mounts the plugin row into the profile plugin roster
```

## Development

The bundle is plain ESM JavaScript with no build step. Run the offline checks with:

```sh
node self-check.mjs
```

## License

MIT
