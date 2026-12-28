![Balance widget in the session header](preview.svg)

## What it shows

The widget sits in the session header to the right of the Team view button. The chip shows:

- the account balance in rubles, converted at the current day’s Central Bank of Russia CNY→RUB rate (falls back to the source currency when no rate is available);
- the current session’s live estimated cost, also in rubles.

Clicking the chip opens a popover with:

- the balance and its source (API key or signed-in account);
- the CNY→RUB rate and its date;
- the session cost with a per-model breakdown;
- subagent and team-member costs (the whole parentSession subtree) with a subtree total.

## How the cost is computed

Costs are a local estimate from token usage at DeepSeek list prices (peak/off-peak billing by event time, Chinese 2026 holidays all-day off-peak, legacy rates for retired models, a conservative default for other models). They are not a bill. The live projection covers the current session; cold subagent sessions are read from the projection cache or folded from their validated logs, with a 30-second cache, depth/node caps, and cycle protection.

## How the balance is read

Both roads run in parallel: the DEEPSEEK_API_KEY credential through the DSH credentials service, and the signed-in DeepSeek account through the optional deepseekAccount service. The better result wins (non-zero over zero, CNY over USD). No keys are stored.
