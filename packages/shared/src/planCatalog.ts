// The import attribute lets Node load the built dist/ (the CLI, the Local Web UI server); bundlers accept it too.
import catalog from './plan-catalog.json' with { type: 'json' };

/**
 * What each Nekko Cloud plan includes (#3191): the walkthrough's plan step and
 * the website's pricing page both read plan-catalog.json. Prices are never
 * here; they come from Stripe through the Cloud API.
 *
 * Plan ids are the account's plan values: `team` is shown as Enterprise.
 */
export type CatalogPlanId = 'free' | 'pro' | 'team';
/** true: included; false: not included; a string: a short value such as "5 GB" or "Beta". */
export type CatalogValue = boolean | string;

export interface CatalogPlan {
  id: CatalogPlanId;
  name: string;
  /** free: $0; stripe: the price Stripe has for the plan; contact: "Talk to us". */
  price: 'free' | 'stripe' | 'contact';
  tagline: string;
  /** The three main points shown before the full list. */
  points: string[];
}

export interface CatalogRow extends Record<CatalogPlanId, CatalogValue> {
  feature: string;
  /** Not shipped yet. */
  soon?: boolean;
}

export interface CatalogGroup { name: string; rows: CatalogRow[] }

/**
 * A discount link's offer (#3935). percent: that much off for `months` months
 * (a Stripe coupon, created by scripts/stripe-setup.mjs); trial: `trialDays`
 * free days in place of the standard trial.
 */
export type CatalogOffer = {
  /** The path of nekkoagent.com/go/<code>: lowercase letters, digits and hyphens. */
  code: string;
  /** An inactive offer is listed but not honoured: links and checkout fall back to the standard price. */
  active: boolean;
  title: string;
  detail: string;
  /** Who it is for; for Philip's review, never shown to customers. */
  audience: string;
  /** ISO date after which the offer is no longer honoured, or null. */
  expires: string | null;
} & ({ kind: 'percent'; percentOff: number; months: number } | { kind: 'trial'; trialDays: number });

export interface CatalogBilling {
  /** The legal seller shown on invoices. */
  entity: string;
  currency: string;
  pro: { monthlyCents: number; yearlyCents: number; trialDays: number };
  linkBase: string;
  referral: { enabled: boolean; prefix: string; referredTrialDays: number; referrerCreditMonths: number; capPerYear: number };
  offers: CatalogOffer[];
}

export interface PlanCatalog { plans: CatalogPlan[]; groups: CatalogGroup[]; billing: CatalogBilling }

export const PLAN_CATALOG: PlanCatalog = {
  plans: catalog.plans as CatalogPlan[],
  groups: catalog.groups as CatalogGroup[],
  billing: catalog.billing as CatalogBilling,
};
