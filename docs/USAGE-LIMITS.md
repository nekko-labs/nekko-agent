# Usage limits and price estimates

This page explains where Nekko Agent's usage numbers come from and what they mean.

## Where the limit numbers come from

The app does not guess your usage. It asks the provider:

- **Claude (Anthropic API key)** - Every response on an API key carries the standard `anthropic-ratelimit-requests-*`, `-input-tokens-*` and `-output-tokens-*` headers: that key's own per-minute limits. The engine daemon reads them after each turn. Nekko Agent never reads Claude plan (Pro/Max) limits with your login.

- **Claude plan (your Claude Code)** - The usage your own Claude Code prints in its stream while it works (`rate_limit_event`) or for `/usage` (its `usage_report`). Nekko updates the desktop and Local Web UI as soon as a report arrives and saves the latest report locally for each verified subscription account. It never asks Claude for plan usage on its own, so the numbers are only as fresh as Claude Code's last report.

- **ChatGPT (Codex subscription)** - The host polls `GET https://chatgpt.com/backend-api/wham/usage` with the current Bearer token and `ChatGPT-Account-Id`. The endpoint returns optional `primary_window` and `secondary_window` usage, plus plan type and credits. These are slots, not fixed periods: a primary window can be weekly, and either slot can be absent or null. Each window's `limit_window_seconds` determines its identity and label. Reported durations of 18,000 and 604,800 seconds become `5-hour` and `7-day`, respectively, regardless of slot; other positive integer durations get explicit duration labels. Missing or invalid durations retain the usage/reset data under neutral `Primary usage` or `Secondary usage` labels; neither the slot nor time until reset is used to guess a period.

  Source: OpenAI's public Codex source at commit `b741e480e203f037ca726bc2a76d99a8e8668e66`: [nullable window slots](https://github.com/openai/codex/blob/b741e480e203f037ca726bc2a76d99a8e8668e66/codex-rs/codex-backend-openapi-models/src/models/rate_limit_status_details.rs#L21-L34), [window duration field](https://github.com/openai/codex/blob/b741e480e203f037ca726bc2a76d99a8e8668e66/codex-rs/codex-backend-openapi-models/src/models/rate_limit_window_snapshot.rs#L14-L22), [duration conversion](https://github.com/openai/codex/blob/b741e480e203f037ca726bc2a76d99a8e8668e66/codex-rs/backend-client/src/client.rs#L741-L753), and [duration-driven labels with neutral fallbacks](https://github.com/openai/codex/blob/b741e480e203f037ca726bc2a76d99a8e8668e66/codex-rs/tui/src/chatwidget/rate_limits.rs#L103-L145). Nekko uses exact reported durations rather than Codex's approximate label matching.

All of these are normalized into the same `SubscriptionLimits` shape in `packages/shared/src/limits.ts`. That shape has no unknown/general-duration scope: ChatGPT durations of at least seven days use `weekly`, shorter durations use `session`, and unknown durations use `session` only as a compatibility fallback. The displayed label, not that fallback scope, describes the reported period.

## Live reads, not estimates

Numbers come from provider responses or reports, not local usage estimates. Where a provider offers a usage read, Nekko can refresh it on a throttled poll. For Claude subscriptions, Refresh rereads the last Claude Code report; it does not request new numbers from Anthropic. Unknown windows are not shown.

## Limits in the model picker

The desktop and web model dropdown shows reported usage windows beneath the corresponding provider/account heading. Each meter names its window and percent used; Warning and Limited are labeled, and hovering reveals the reported reset time. A stale snapshot says so. While loading it says **Reading usage limits…**; if nothing is reported, it says **Usage limits not reported**, never 0% or unlimited. Local models and providers without a supported usage read have no quota meter.

Provider groups have dividers and more breathing room. The dropdown has 12px inner padding and a 500px maximum height (up from 384px), still constrained to the space above or below the composer. Search, source filters, favorites and defaults work as before; pinning all of an account's models does not hide its usage.

## Utilization and Budget on the Agents wall

Utilization lists every enabled cloud provider on its own row. Personal and Team Claude subscriptions get separate rows, even on one email. Each says when its usage was last reported or that no usage has been reported yet. In Models, you can expand both Claude accounts to compare their details. A direct Claude sign-in left over from an older build points to adding an API key in Models.

Each quota bar is green through 60% used, yellow above 60% and below 80%, and red from 80% used. ChatGPT bars show how much quota is left, but their colour still follows how much you've used: for example, **40% left** is still green. These colours don't change the provider's limits.

Budget defaults to **1m**. Its ranges use inclusive **UTC** days: today, 1wk (7 days), 1m (30), 6m (180), 1y (365), and all-time through today. The active button has an accent tint and pressed state. All recorded details follow that selection: estimated API spend, input/output tokens, top agent by API cost, local tokens, local/subscription savings, fallback and unpriced-token counts, and which used models appear in the pricing comparison. Catalog unit prices and the selected fallback are reference/configuration values, not range totals. Older hosts without daily detail show unavailable details rather than substituting lifetime totals.

Budget leads with two numbers. **API & cloud spend** shows metered usage, using provider-reported costs where available and token-price estimates otherwise. It does not read invoices or count your monthly subscription fees. Local-model and subscription tokens do not contribute to this number. **Estimated savings** compares those tokens to API prices, with separate rows for **Local model savings** and **Plan usage value**. Click the **Top paid agent** name to open its chat; if the chat is unavailable, the row shows only its recorded cost.

Savings are API-price comparisons, not net savings after subscription fees, hardware or electricity. Local models without a paid catalog price use the fallback selected under **Cloud pricing comparison**. If no fallback is selected, those tokens are excluded from savings. Hosted free models are not assigned a paid comparison.

The 2026-10-13 batch is implemented, unit and fixture interaction tested with TS/Rust daily-summary golden parity coverage. Image and motion inspection are pending; parent-owned landing is still outstanding.

## Off-label caveat

The ChatGPT usage endpoint used here is reverse-engineered from the Codex CLI's subscription flow. They can change, move, or stop returning data at any time. Nekko Agent is not affiliated with Anthropic or OpenAI, and the readouts are provided as a convenience for subscribers, not as an official feature of those services.

## Prices are list estimates, not a bill

`MODEL_PRICING` in `packages/shared/src/limits.ts` is a table of published list prices, matched by model id substring. The per-model labels (`$X/$Y per MTok`) and the session total in the chat header are estimates only.

Your actual provider bill may differ because of taxes, discounts, cached-token pricing, batch pricing, enterprise agreements, image or tool-token costs, or mid-rate changes. Local models (Ollama, LM Studio, vLLM) and subscription providers are shown as `Free` or `Included in plan` because they are not metered through an API key in Nekko Agent.

## When the prompt cache expires

On Claude models (Anthropic, Bedrock, Vertex, Foundry, and Claude on OpenRouter) with prompt caching on, each reply leaves the chat cached for five minutes. While it is warm, a chip next to the context meter counts down (`cache 3:42`), and your next message re-reads the chat at about a tenth of the input price. After five idle minutes the cache expires: a line under the last reply says so, and says roughly what the next message will cost to re-send at full price.

Continuing is fine: after that one message the cache is warm again. If the chat is long and you are moving on to something else, a **New chat** is the cheapest way on. **Summarize into new chat** reads the chat once to write a summary, then sends only the summary from there on. Claude Code, OpenAI and local models manage their own caches, so they show neither.

## On the iPhone

The iPhone's **Usage and limits** reads every paired computer that is online (its usage summary, its providers and each enabled provider's limits) and adds the chats that run on the iPhone itself. Each computer's numbers come from that computer, so its prices are the estimates above. The iPhone's own chats use your API keys straight from the phone: it counts the tokens each provider reports at the end of a reply (Anthropic's `message_start` and `message_delta` usage, OpenAI's and OpenRouter's `stream_options.include_usage`) and keeps that count on the phone. It has no price table, so it shows tokens only. An OpenAI-compatible server is not asked for usage, because some turn down fields they don't know.

Under the model in **New chat**, and above the message box in an open chat, one quiet line shows the chosen provider's tightest limit whenever it's known, such as *34% of 5-hour limit · resets 19:40*. It turns amber from 75% and red at the limit, with **Switch model**. A computer's providers report it through the computer, polled every 30 seconds while the line shows. A key on the iPhone itself reports its per-minute token and request budget in the headers of each answer (OpenAI's `x-ratelimit-*`, Anthropic's `anthropic-ratelimit-*`), so its line appears after the first reply and is kept in memory only. Nothing shows while no limit is known.

### Picking a model on a connected computer

On iPhone and Android, the usage line reads again when you first pick a model or switch models, even within the same provider. It shows the tightest limit that applies to your choice: shared limits count, but windows reported for another model family do not. Without a concrete model, only shared limits can appear. The paired computer still manages when it polls the provider.

## When a reply hits a limit

On desktop and in the Local Web UI, the usage-limit notification shows when it appeared in your local time and, when known, which provider or subscription hit the limit. The reset time in the error message tells you when you can try again, not when the error happened.

## Limits are provider-side

Nekko Agent can only read and surface the limits that Anthropic, OpenAI and OpenRouter return. It cannot raise, reset, or bypass them. If a window is reported as rate limited, that state comes from the provider; Nekko Agent does not create or remove the limit.
