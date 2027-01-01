import { createContext, useContext } from 'react';
import { cloudApi } from '../../cloudApiHelper.js';
import type { BillingNotice } from '../../billingNotices.js';

// The Cloud API's billing answers (mirror apps/nekko-agent-api/src/billing-provider.ts, kept local).

export interface PaymentMethodSummary { brand: string; last4: string; expMonth: number; expYear: number; wallet?: 'apple_pay' | 'google_pay' | null }
export interface BillingDetails {
  invoiceName?: string | null; invoiceEmail?: string | null; isCompany?: boolean;
  companyName?: string | null; taxIdType?: string | null; taxIdValue?: string | null;
  addressLine1?: string | null; addressLine2?: string | null; addressCity?: string | null;
  addressRegion?: string | null; addressPostal?: string | null; addressCountry?: string | null;
}
export interface UpcomingInvoicePreview { subtotalMinor: number; taxMinor: number; totalMinor: number; currency: string; date: string }
export interface DisplayPrice { amountMinor: number; currency: string; taxIncluded: boolean; taxLabel: string }
export type Interval = 'month' | 'year';
export interface BillingAccount {
  mode: 'simulated' | 'stripe';
  plan: string; status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled';
  interval: Interval | null;
  trialEndsAt: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean;
  paymentMethod: PaymentMethodSummary | null; billingDetails: BillingDetails | null;
  upcomingInvoice: UpcomingInvoicePreview | null;
  earlyCardBonusAvailable: boolean; earlyCardBonusDays: number;
  /** False once the account has had its trial. Null until the email is verified; older services don't say. */
  trialAvailable?: boolean | null;
  trialDays?: number; trialDaysWithMethod?: number; wallets?: string[];
  prices: { monthly: number; yearly: number; currency: string };
  display: { monthly: DisplayPrice; yearly: DisplayPrice } | null;
  requiresWithdrawalWaiver: boolean;
  withdrawal: { eligible: boolean; until: string | null } | null;
  /** What the account should be told right now, in the API's words. */
  notices?: BillingNotice[];
}
export interface ChangePreview {
  fromPlan: string; toPlan: string; fromInterval: string; toInterval: Interval;
  proratedCreditMinor: number; immediateChargeMinor: number; /** The tax within it. Older services don't say. */ taxMinor?: number;
  effectiveAt: string | null; currency: string; note: string;
}
export interface InvoiceSummary {
  id: string; number: string | null; status: string;
  totalMinor: number; currency: string; paidAt: string | null; createdAt: string;
}

/** What the Account page says about billing without opening it. */
export type BillingGlance = Pick<BillingAccount, 'status' | 'trialEndsAt' | 'currentPeriodEnd' | 'cancelAtPeriodEnd'>;

export type BillingRequest = typeof cloudApi;
/**
 * Who answers the billing pages: Nekko Cloud, or the pretend account of
 * Settings > Developer > Open a state (fakeBilling.ts). Only these pages ask
 * here, so a pretend account can't reach notices, notifications or other calls.
 */
export const BillingApi = createContext<{ request: BillingRequest; pretend: boolean }>({ request: (...args) => cloudApi(...args) as never, pretend: false });
export const useBillingApi = () => useContext(BillingApi);
