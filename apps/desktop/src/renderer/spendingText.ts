import { PROVIDER_DEFAULTS, type ProviderKind } from '@nekko-agent/shared';
import { tx } from './texts.js';

/** A provider kind as people know it ("OpenAI"), or the kind itself when Nekko has no name for it. */
export function providerDisplayName(kind: string): string {
  return PROVIDER_DEFAULTS[kind as ProviderKind]?.label ?? kind;
}

/** Money in the language in use, in dollars: "$42.00", "42,00 $", "$42.00". */
export function formatUsd(language: string, value: number): string {
  try {
    return new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value);
  } catch {
    return new Intl.NumberFormat('en', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value);
  }
}

/** A "2026-12" month in the language in use ("December 2026", "2026年12月"), in UTC like the totals. */
export function formatMonth(language: string, month: string): string {
  const [year, number] = month.split('-').map(Number);
  if (!year || !number) return month;
  try {
    return new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(year, number - 1, 1));
  } catch {
    return month;
  }
}

/** A whole number or a decimal in the language in use. */
export function formatNumber(language: string, value: number, digits = 0): string {
  try {
    return new Intl.NumberFormat(language, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value);
  } catch {
    return value.toFixed(digits);
  }
}

/** The line shown on the page when a limit has been reached. */
export const thresholdText = (percent: number) => tx('Monthly spending reached the {percent}% threshold.', { percent });

/** The toast for a limit reached: the whole month, or one provider's. */
export function thresholdToast(provider: string | null, percent: number): string {
  return provider === null
    ? tx('Reached {percent}% of the monthly spending limit.', { percent })
    : tx('{provider}: reached {percent}% of the monthly spending limit.', { provider: providerDisplayName(provider), percent });
}
