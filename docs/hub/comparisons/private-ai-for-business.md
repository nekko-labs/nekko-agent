# What can private AI for business do offline?

Start with one task: pull a date, owner and budget out of a memo. A local model can process text on the computer that runs it after setup. That is a different decision from whether a hosted service trains on your data, how long it retains it, or who can administer access.

## Switch or stay

<dl class="compare-choices">
<div><dt>Try Nekko Agent with a local model</dt><dd>Choose where the model runs and start with a small text task. Review storage, backups, sync and connected tools separately.</dd></div>
<div><dt>Keep a hosted business workspace</dt><dd>Stay if your team needs its existing collaboration, access controls or managed deployment. Check the provider's terms and your team's agreement separately from where inference runs.</dd></div>
</dl>

## Check one synthetic memo

> The pilot starts April 12. Mia owns onboarding. Budget is $4200.

1. In a fresh profile with no accounts or connectors, install an approved local model before disconnecting. Select the local model and confirm that it runs on this computer, not on a connected computer or a hosted provider.
2. Disconnect from the internet. Paste the memo into a new text chat and ask: “Extract the pilot start date, the onboarding owner and the budget. Use only the memo.”
3. Check the reply against the memo: **April 12**, **Mia**, **$4200**. These are the expected values, not measured output.

[Set up a local model](/docs/local-models)

## Observed local result

The standalone `llama-completion` runtime from llama.cpp build `b13097` (`99cb21352`) returned this final answer using an already-cached Muse-Glimmer-1.5-30B model in GGUF `Q4_K_M`, on an Apple M1 Max with 64 GB unified memory and macOS 27.2.1:

> Start: April 12  
> Owner: Mia  
> Budget: $4200

The process used a fresh temporary home, read the model from disk and ran under a macOS sandbox that denied networking. The successful run used the bundled model chat template, a 2,048-token context, a 640-token generation limit and temperature 0. An earlier 128-token run ended without a final answer. This checks one extraction in a standalone runtime. It does not verify Nekko Agent's app integration, chat storage, backups, sync, tool traffic or deployment controls.

## Follow the data

| Step | Boundary to check before using real documents |
| --- | --- |
| Prompt and reply | A local model on this computer processes the text locally. Selecting an online provider changes where the request is processed. |
| Chat records | Check where the app saves the chat and who can read that folder. A local model does not decide how records are retained. |
| Backups | Review the backup destination and who can restore or read it. A copy has its own access boundary. |
| Sync and remote runs | Leave sync and remote execution off for this trial. Enabling them can move data to another service or device. |
| Connected tools | Leave them disconnected. A tool can send data beyond the selected model. Review actual tool permissions before enabling it. |

This checklist is not a compliance assessment or a claim that the app is air-gapped.

## Sources

- [Nekko Agent local models](/docs/local-models)
- [Nekko Agent storage and backups](/docs/storage)
- [Nekko Agent privacy policy](/privacy)
- [llama.cpp b13097](https://github.com/ggml-org/llama.cpp/releases/tag/b13097)
- [OpenAI business data privacy](https://openai.com/business-data/)
