---
title: Nekko Cloud model hosting and publisher roadmap
area: models
status: planned
---

# Nekko Cloud model hosting and publisher roadmap

Tracking: [#4815](https://github.com/nekko-labs/nekko-agent/issues/4815). Related: [Nekko Cloud plans and billing](../platform/plans-and-billing.md), [models and providers](models-providers.md), and [local model setup](running-a-model-with-nothing-else-installed.md).

## Intent and status

`[planned; hypotheses unvalidated]` Explore whether Nekko Cloud can help publishers reach people who run models locally, while earning sustainable revenue from optional hosted distribution, private catalogs, and enterprise support. Preserve the local-first experience and the ability to use existing providers. This is a roadmap for decisions, not authorization to build or launch hosting, activate billing, procure infrastructure, make offers, or promise dates, prices, support, or compliance.

Existing Cloud billing is separately gated and its actual prices and terms are held outside this repository. Enterprise is currently a contact-us offering with plans set by hand, not organization seat management. The examples below are invented arithmetic, not current or proposed customer prices, configured terms, or a change to that spec. A catalog, hosted inference, and a paid plan are separate choices: none implies the others exist.

## Users and value

- **Model publishers** need discovery among relevant users, a reliable path from listing to use, control over releases and terms, and useful aggregate feedback without access to people's private work.
- **Individual users** need clear provenance, license and hardware requirements, a choice of local or remote execution, predictable costs, and no hidden change of provider or data destination.
- **Organizations** may need an approved private catalog, access management, auditability, predictable contracting, and support. Those are prospective needs, not existing capabilities or compliance claims.

### Publisher pitch to test

“Bring your model to people already choosing and running models in Nekko. Give them a clear, attributed route from discovery to a compatible download or an explicitly chosen endpoint. You retain your rights and release control; we can explore private distribution and commercial support together. We will agree the terms and what aggregate reporting is available before a pilot.”

Test this as an interview proposition, not a guarantee of reach, conversion, placement, hosting, exclusivity, or revenue. Ask publishers what distribution they already use, the users they cannot reach, their licensing constraints, what metrics they trust, and which responsibilities they would pay for.

## Revenue hypotheses and illustrative economics

| Hypothesis | Customer value to validate | Candidate revenue model | Principal risk |
| --- | --- | --- | --- |
| Publisher distribution | Qualified discovery and successful model adoption | Optional publisher service or promotion fee, subject to transparent labeling | Paying for placement could erode trust; no guaranteed demand |
| Private catalogs | Curated access and release control for organizations | Organization subscription or contracted catalog service | Administration and security costs exceed willingness to pay |
| Hosted usage | Convenient opt-in access when local hardware is unsuitable | Usage-based fee, with a disclosed hosting and publisher cost allocation | Compute volatility, abuse and idle capacity destroy margin |
| Enterprise support | Procurement, onboarding and operational help | Contracted support tier or services | Support load and bespoke obligations outgrow the team |

**Illustrative calculation only:** if a hypothetical private catalog contract brought in 100 units per month and attributable hosting, support, payment and publisher costs totaled 65 units, contribution would be 35 units, or 35%. Separately, a hypothetical 10-unit usage charge with 6 units of compute and 2 units of other variable costs leaves 2 units before fixed costs. These invented units illustrate the calculation, not a price recommendation, forecast or revenue-share promise. Model actual costs, taxes, refunds, idle capacity and support time before any offer; actual prices and terms remain outside this repository under the billing spec.

## Phases and decision gates

All thresholds below are **proposed pilot targets**, to be agreed by the product owner before collecting results. A gate requires a recorded decision and evidence, not automatic progression.

| Phase | Work to explore | Evidence and proposed go/no-go gate |
| --- | --- | --- |
| 0. Discovery | Interview prospective publishers and buyers; map licenses, competing distribution, demand and operational costs. No service or paid offer. | At least 5 publisher and 5 buyer interviews, with consent and documented unmet needs; at least 2 publishers willing to discuss a defined pilot and 2 buyers expressing a specific purchase intent. Stop or revise if demand or rights are insufficient. |
| 1. Design and economics | Specify a bounded pilot, data flows, opt-in and access controls; calculate contribution under low/base/high demand and failure scenarios. Resolve roles, contractual rights, support capacity and a spend ceiling. | Product owner, engineering/security and commercial/legal reviewers approve the written pilot and exit plan. Base-case contribution after attributable variable costs must be positive, and downside spend must fit an explicitly approved cap. No go without rights or privacy review. |
| 2. Limited pilot | Only after separate approval and implementation work, invite a small, named cohort with explicit terms. Measure discovery through successful first use, retention, costs and support; keep catalog and hosting choices separate. | Review at a pre-agreed end date. Proposed targets: at least 2 active publishers, 5 participating organizations or users appropriate to the cohort, 50% of invited participants completing first use, and 30% of activated participants returning within 30 days. Report denominators and uncertainty; no go if security, rights or spend controls fail, regardless of adoption. |
| 3. Commercial decision | Compare publisher outcomes, buyer demand and full costs; decide whether to stop, repeat, or separately propose expansion and paid plans or enterprise support. | Require a signed-off unit-economics model, operational owner and support plan, reconciled usage and billing design, legal/privacy review, and a rollback and customer migration plan. Positive pilot contribution alone is not proof of sustainable profit. Launch and pricing require separate approval. |

These small-sample targets are learning signals, not statistically reliable forecasts. Record cohort size, dates, definitions, exclusions and reasons for withdrawals. A missing measurement is unknown, not a pass.

## Pilot measures

- **Publisher funnel:** publishers contacted, consenting interviews, eligible models, signed pilot participants, published releases and publisher retention. Capture reasons for refusal or withdrawal.
- **User funnel:** eligible invitations, views, intentional model selections, successful first local download or explicitly selected hosted run, and 30-day return. Break down local and hosted paths; do not treat a listing view as a successful run.
- **Commercial:** qualified buyer intent, signed pilot agreements where applicable, attributable revenue and refunds, compute and storage, publisher payments, payment fees, support hours, and contribution by cohort. No hypothetical revenue counts as booked revenue.
- **Trust and operations:** access-control failures, licensing complaints, reported incidents, availability and latency if hosting is separately approved, support response and resolution time, and opt-out/deletion requests. Set baselines and targets before the pilot; do not promise an SLA without an approved contract and measured capability.
- Collect the minimum necessary aggregate metrics with a clear notice and applicable consent. Do not collect prompts, outputs, private catalog contents or identifiable usage for publisher reporting by default; define retention, access and deletion before any pilot.

## Governance and guardrails

- **Rights and publisher control:** verify the right to distribute each model and any weights, derivatives and trademarks, including commercial and geographic restrictions. Agree versioning, attribution, removal, complaint handling and the division of hosting and support duties. Honor takedowns promptly under agreed terms; preserve users' lawful access and explain changes.
- **Discovery integrity:** distinguish paid promotion from organic results, apply consistent eligibility standards, and do not require payment for neutral discovery. Review conflicts of interest and publisher complaints.
- **Privacy and security:** remote inference, if later built, needs explicit informed selection of destination and data use. Plan tenant isolation, least-privilege access, encryption, retention/deletion, audit logs without sensitive content, incident response and abuse controls. Validate with a security review before exposing a pilot; do not claim certifications or data residency without evidence and agreement.
- **Commercial and billing:** keep free/local and bring-your-own-provider paths usable. Disclose charges, limits, taxes, overages and cancellation before purchase; prevent unbounded spend with agreed limits and alerts. Design metering, reconciliation, refunds, disputes and publisher payouts before charging. Respect the existing off-by-default Cloud billing switch and external source of actual prices; this roadmap changes neither.
- **Enterprise:** verify needs for seats, identity, access policies, audit, support coverage and contract terms independently. No seat management, support SLA, compliance certification or private hosting is promised by this roadmap.
- **Ownership and decisions:** the product owner owns scope and each go/no-go; engineering/security owns technical risk and incident readiness; commercial/legal reviewers approve rights and terms; an operations owner accepts cost and support capacity. Name individuals and alternates before a pilot. Record assumptions, evidence, dissent, approval date and a review date. Any material rights, security, privacy or financial issue stops progression until resolved.
- **Exit:** define how to pause new access, notify affected publishers and customers, stop future charges, handle refunds and outstanding payouts, export or remove data as agreed, and remove hosted artifacts safely. Keep the user's independent local models and other provider choices unaffected.

## Open decisions and acceptance criteria

Decide which publisher segment and user cohort to start with, whether distribution means links, files, private catalogs or separately hosted inference, who operates infrastructure, and which commercial arrangements are lawful and viable. Validate demand, costs, licensing and support before choosing a business model.

This planned spec is complete for discovery when it states the hypotheses, phased gates, pilot measures, publisher proposition and guardrails above. None of those items establishes that a product, pilot, payment flow or hosting service has been implemented or verified. Any implementation, integration with billing, or launch requires its own scoped work and authorization.
