---
title: "When a chat's prompt cache expires (2026-12-18)"
area: models
---

# When a chat's prompt cache expires (2026-12-18)

`[implemented 2026-12-18, #5222; desktop and Local Web UI. Unit and render tests; live provider billing unverified. Phones not yet, see below.]`

**Why.** With [prompt caching](prompt-caching-across-providers.md) on, Nekko marks the reusable start of each request with the provider's default cache lifetime: five minutes, refreshed by every request that reads it. While it is warm, a follow-up re-reads the chat at about a tenth of the input price. After five idle minutes it is gone, and the next message pays to write the whole chat to the cache again, about 1.25× the input price. Nothing showed when that happens, so a chat you came back to could cost several times what its last message did.

**The countdown.** While the cache is warm, the composer's bottom row shows a chip before the context meter: a ring that empties over the five minutes and `cache 3:42`. In the last minute the ring and the time turn to the warning tone. Its tooltip says when it expires, how many cached tokens the next message reuses, and, on an API key with a published price, what that message costs warm versus cold. Each reply restarts it. The chip goes away when the cache goes cold; the transcript says so from then on, so the state is shown in one place.

**When it has expired.** Under the last reply a faint rule reads *Cache expired 2:14 PM*, with one line under it: *Your next message re-sends about 48k tokens at full price (about $0.14).* When the conversation itself is at least 20k tokens it adds *Moving on to something new? A new chat is cheaper.* and two buttons:

- **New chat**: a blank chat on the same folder. Nothing from this chat is sent. The cheapest way on.
- **Summarize into new chat**: the existing [compaction to a new chat](../context/seeing-exactly-what-the-model-gets-context-inspector.md). It reads this chat once to write the summary, about what continuing would have cost for that one message, and from then on each message sends only the summary instead of the whole chat. It loses detail; the original chat stays as it was. Not offered for Claude Code or other agent apps, which keep their own context.

Neither is pushed on a short chat, where starting over saves little. Continuing the chat is always fine: after the one full-price message, the cache is warm again.

**Earlier expiries stay in the transcript.** A prompt sent after the cache had gone cold gets a quiet divider above it, *Cache expired · idle 12 min*, so a turn that cost more has its reason beside it.

**Where it applies.** Only where Nekko asks for the cache and knows its lifetime: Anthropic, Amazon Bedrock, Google Vertex and Microsoft Foundry Claude, and Claude models on OpenRouter. Only when the last reply's provider actually reported a cache read or write, when that reply ran on the chat's current provider and model (another model reads none of it), and while Settings > Agent loop > Prompt caching is on. Claude Code, OpenAI and ChatGPT (automatic caching with no fixed lifetime), OpenRouter Gemini and local servers show neither the chip nor the dividers. Hidden while a reply runs, since every model call refreshes the cache.

**How it is worked out.** From the transcript alone: the last reply's saved `turnStats` (its cache read and write counts, its provider and model, and its wall time, added to the prompt's send time to give the last model call). So it survives a reload and sends no request of its own. Token counts come from the Context Inspector estimate; prices from the model pricing table, shown only for API keys on priced models (a subscription bills by its plan).

**What it does not do.** It never keeps a cache warm with pings: that would spend money and quota nobody asked for. It does not ask for the one-hour cache. It does not promise a provider's actual charge or a subscription's percentage; the counts are estimates and caching is the provider's to honour.

**Not yet.** The iPhone and Android chats do not show it; tracked in #5223 (see [the gaps table](../phone/ios-and-android-stay-in-step.md)). A one-hour cache option would need its own lifetime here.
