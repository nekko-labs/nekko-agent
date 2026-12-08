/**
 * Events that billing and account management raise for lifecycle emails.
 * Shared contract for Floop #4583 (billing), #4584 (emails) and #4585 (account).
 * Money is in minor units with an ISO currency; dates are ISO 8601 strings.
 */
export type LifecycleEventKind =
  | "account_created"
  | "trial_started"
  | "trial_ending"
  | "trial_converted"
  | "trial_expired"
  | "payment_method_added"
  | "invoice_paid"
  | "payment_failed"
  | "plan_changed"
  | "subscription_canceled"
  | "subscription_resumed"
  | "renewal_reminder"
  | "subscription_ended"
  | "contract_withdrawn"
  | "account_closing"
  | "account_reopened"
  | "account_deleted";

export interface LifecycleEvent {
  kind: LifecycleEventKind;
  userId: string;
  /** The address to write to, read before any deletion. */
  email: string;
  /** One email per (kind, key): an invoice id, a trial end date, and so on. */
  key: string;
  data?: Record<string, string | number | boolean | null>;
}

export type LifecycleSink = (event: LifecycleEvent) => Promise<void>;

export const noLifecycleSink: LifecycleSink = async () => {};
