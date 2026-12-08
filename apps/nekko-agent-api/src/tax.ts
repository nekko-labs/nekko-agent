/**
 * Tax computation for simulated billing. Country rates are in a lookup table
 * driven by a "collecting in" setting on the server. The live Stripe path
 * uses Stripe Tax instead.
 *
 * Supported:
 *   EU27 standard VAT rates, GB VAT, NO VAT, CH VAT, JP Consumption Tax,
 *   AU GST, NZ GST, SG GST, KR VAT, IN GST, CA GST.
 *
 * Not supported (US): state sales tax is handled by Stripe Tax in production.
 */

/** ISO 3166-1 alpha-2 country code. */
export type CountryCode = string;

/**
 * Complete ISO 3166-1 alpha-2 country code set (maintained entries only).
 * Used to validate buyer-supplied country codes so that an arbitrary two-letter string
 * (e.g. "GE" from trimming "Germany", or "ZZ") is rejected with a 400 error.
 * Reserved ranges (AA, QM-QZ, XA-XZ, ZZ) and user-assigned codes are excluded.
 */
export const VALID_COUNTRY_CODES = new Set<string>([
  "AD","AE","AF","AG","AI","AL","AM","AO","AQ","AR","AS","AT","AU","AW","AX","AZ",
  "BA","BB","BD","BE","BF","BG","BH","BI","BJ","BL","BM","BN","BO","BQ","BR","BS","BT","BV","BW","BY","BZ",
  "CA","CC","CD","CF","CG","CH","CI","CK","CL","CM","CN","CO","CR","CU","CV","CW","CX","CY","CZ",
  "DE","DJ","DK","DM","DO","DZ",
  "EC","EE","EG","EH","ER","ES","ET",
  "FI","FJ","FK","FM","FO","FR",
  "GA","GB","GD","GE","GF","GG","GH","GI","GL","GM","GN","GP","GQ","GR","GS","GT","GU","GW","GY",
  "HK","HM","HN","HR","HT","HU",
  "ID","IE","IL","IM","IN","IO","IQ","IR","IS","IT",
  "JE","JM","JO","JP",
  "KE","KG","KH","KI","KM","KN","KP","KR","KW","KY","KZ",
  "LA","LB","LC","LI","LK","LR","LS","LT","LU","LV","LY",
  "MA","MC","MD","ME","MF","MG","MH","MK","ML","MM","MN","MO","MP","MQ","MR","MS","MT","MU","MV","MW","MX","MY","MZ",
  "NA","NC","NE","NF","NG","NI","NL","NO","NP","NR","NU","NZ",
  "OM",
  "PA","PE","PF","PG","PH","PK","PL","PM","PN","PR","PS","PT","PW","PY",
  "QA",
  "RE","RO","RS","RU","RW",
  "SA","SB","SC","SD","SE","SG","SH","SI","SJ","SK","SL","SM","SN","SO","SR","SS","ST","SV","SX","SY","SZ",
  "TC","TD","TF","TG","TH","TJ","TK","TL","TM","TN","TO","TR","TT","TV","TW","TZ",
  "UA","UG","UM","US","UY","UZ",
  "VA","VC","VE","VG","VI","VN","VU",
  "WF","WS",
  "YE","YT",
  "ZA","ZM","ZW",
]);

/** EU member states (alpha-2). Used to determine EU VAT applicability. */
export const EU_COUNTRIES = new Set<CountryCode>([
  "AT","BE","BG","CY","CZ","DE","DK","EE","ES","FI","FR","GR","HR",
  "HU","IE","IT","LT","LU","LV","MT","NL","PL","PT","RO","SE","SI","SK",
]);

/**
 * Countries where the EU/EEA/UK consumer rules apply (the statutory withdrawal waiver is asked):
 * the 27 EU member states, Iceland, Liechtenstein, Norway and the United Kingdom.
 * Every client keeps its own copy of this list; a test in each fails if a copy drifts.
 */
export const EEA_AND_UK: ReadonlySet<CountryCode> = new Set<CountryCode>([...EU_COUNTRIES, "IS", "LI", "NO", "GB"]);

/**
 * Standard VAT/GST/consumption tax rate per country, as a fraction (0.20 = 20%).
 * These are correct as of 2026-12-07; they must be updated when rates change.
 */
const STANDARD_RATES: Record<CountryCode, number> = {
  // EU27
  AT: 0.20, BE: 0.21, BG: 0.20, CY: 0.19, CZ: 0.21, DE: 0.19,
  DK: 0.25, EE: 0.22, ES: 0.21, FI: 0.255, FR: 0.20, GR: 0.24,
  HR: 0.25, HU: 0.27, IE: 0.23, IT: 0.22, LT: 0.21, LU: 0.17,
  LV: 0.21, MT: 0.18, NL: 0.21, PL: 0.23, PT: 0.23, RO: 0.19,
  SE: 0.25, SI: 0.22, SK: 0.20,
  // Non-EU
  GB: 0.20,
  NO: 0.25,
  CH: 0.081,
  JP: 0.10,
  AU: 0.10,
  NZ: 0.15,
  SG: 0.09,
  KR: 0.10,
  IN: 0.18,
  CA: 0.05, // Federal GST only; provincial taxes not implemented
};

/** Human-readable tax name per jurisdiction, for invoice display. */
const TAX_NAME: Record<CountryCode, string> = {
  GB: "UK VAT", NO: "Norwegian VAT", CH: "Swiss VAT", JP: "JCT",
  AU: "Australian GST", NZ: "New Zealand GST", SG: "Singapore GST",
  KR: "Korean VAT", IN: "Indian GST", CA: "Canadian GST",
};
const taxName = (country: CountryCode): string =>
  TAX_NAME[country] ?? (EU_COUNTRIES.has(country) ? "EU VAT" : "VAT");

/** Validates tax ID formats. Returns true when the format is plausible (never verified with VIES). */
export function validateTaxIdFormat(type: string, value: string): boolean {
  const v = value.trim().toUpperCase().replace(/[\s.-]/g, "");
  switch (type) {
    case "eu_vat":    return /^[A-Z]{2}\w{2,13}$/.test(v);
    case "gb_vat":    return /^GB\d{9}(\d{3})?$/.test(v) || /^GBGD\d{3}$/.test(v) || /^GBHA\d{3}$/.test(v);
    case "au_abn":    return /^\d{11}$/.test(v);
    case "jp_trn":    return /^T\d{13}$/.test(v);
    case "ca_bn":     return /^\d{9}(RT\d{4})?$/.test(v);
    case "in_gst":    return /^\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}Z[A-Z\d]{1}$/.test(v);
    case "ch_vat":    return /^(CHE-)?\d{3}\.\d{3}\.\d{3}(MWST|TVA|IVA)?$/.test(v);
    case "no_vat":    return /^NO\d{9}MVA$/.test(v);
    default:          return value.trim().length > 0;
  }
}

/**
 * Computes the display price for a consumer in a given country.
 * Returns the amount the consumer sees, whether tax is included, and a human-readable label.
 * This is what should be shown on pricing pages and in the account UI (EU Price Indication Directive).
 */
export interface DisplayPriceResult {
  /** The total amount the consumer pays, including any applicable tax (minor units). */
  amountMinor: number;
  /** Whether the original catalog price already included tax. */
  taxIncluded: boolean;
  /**
   * Human-readable tax-inclusive label, e.g. "incl. VAT" or "incl. 20% VAT".
   * Empty string when no tax applies.
   */
  taxLabel: string;
}

export function displayPrice(
  catalogPriceMinor: number,
  buyerCountry: CountryCode | null | undefined,
  collectingIn: (CountryCode | "EU")[],
  consumerPricesIncludeTaxIn: (CountryCode | "EU")[],
  sellerCountry?: CountryCode,
): DisplayPriceResult {
  if (!buyerCountry) return { amountMinor: catalogPriceMinor, taxIncluded: false, taxLabel: "" };

  const country = buyerCountry.toUpperCase() as CountryCode;
  if (!collectingInCountry(country, collectingIn)) {
    return { amountMinor: catalogPriceMinor, taxIncluded: false, taxLabel: "" };
  }

  const rate = STANDARD_RATES[country];
  if (!rate) return { amountMinor: catalogPriceMinor, taxIncluded: false, taxLabel: "" };

  const jName = taxName(country);
  // Format the rate as a locale-neutral percentage with up to one decimal place,
  // dropping the trailing ".0" for integer rates (e.g. 20%, not 20.0%; 25.5% for FI).
  const ratePct = Math.round(rate * 1000) / 10;
  const rateStr = ratePct % 1 === 0 ? `${ratePct | 0}` : ratePct.toFixed(1);
  const label = `incl. ${rateStr}% ${jName}`;

  if (inclusiveInCountry(country, consumerPricesIncludeTaxIn)) {
    // Catalog price already includes tax.
    return { amountMinor: catalogPriceMinor, taxIncluded: true, taxLabel: label };
  }

  // Add tax on top of the catalog price to give the consumer the inclusive total.
  const taxMinor = Math.round(catalogPriceMinor * rate);
  return { amountMinor: catalogPriceMinor + taxMinor, taxIncluded: false, taxLabel: label };
}

/** Extracts the country code from an EU VAT number (first two characters). */
function euVatCountry(taxIdValue: string): CountryCode | null {
  const v = taxIdValue.trim().toUpperCase().replace(/[\s.-]/g, "");
  if (v.length < 2) return null;
  const cc = v.slice(0, 2);
  return EU_COUNTRIES.has(cc) ? cc : null;
}

export interface TaxInput {
  /** Country of the buyer. */
  buyerCountry: CountryCode | null | undefined;
  /** Whether the buyer provided a VAT / GST registration number. */
  taxIdType?: string | null;
  taxIdValue?: string | null;
  /**
   * VIES verification result for EU VAT numbers.
   * true  = VIES confirmed valid → reverse charge applies when eligible.
   * false = VIES confirmed invalid → standard VAT applies.
   * null  = not checked (pending or non-EU type) → standard VAT applies conservatively.
   * When omitted, treated as null (format-only validation, no live check).
   */
  taxIdVerified?: boolean | null;
  /** Countries/regions the seller is collecting tax in. 'EU' expands to all EU27. */
  collectingIn: (CountryCode | "EU")[];
  /** Countries where displayed consumer prices already include tax. */
  consumerPricesIncludeTaxIn: (CountryCode | "EU")[];
  /** The seller's country (for reverse-charge determination). */
  sellerCountry?: CountryCode;
  /** The price the customer sees (minor units). */
  displayedPriceMinor: number;
}

export interface TaxResult {
  /** Tax amount in minor units. */
  taxMinor: number;
  /** Net (pre-tax) amount in minor units. */
  subtotalMinor: number;
  /** Total (post-tax) amount in minor units. */
  totalMinor: number;
  /** Tax rate applied (0 when none collected). */
  rate: number;
  /** Short jurisdiction name, e.g. "EU VAT", "UK VAT". Empty when none collected. */
  jurisdictionName: string;
  /** Wording for invoice: null unless reverse charge applies. */
  reverseChargeWording: string | null;
  /** True when the displayed price already included the tax. */
  priceWasInclusive: boolean;
}

function collectingInCountry(country: CountryCode, collectingIn: (CountryCode | "EU")[]): boolean {
  for (const c of collectingIn) {
    if (c === "EU" && EU_COUNTRIES.has(country)) return true;
    if (c === country) return true;
  }
  return false;
}

function inclusiveInCountry(country: CountryCode, list: (CountryCode | "EU")[]): boolean {
  for (const c of list) {
    if (c === "EU" && EU_COUNTRIES.has(country)) return true;
    if (c === country) return true;
  }
  return false;
}

/**
 * Computes tax on a price. The displayed price may be tax-inclusive or tax-exclusive
 * depending on `consumerPricesIncludeTaxIn`. When no tax is collected, tax is 0 and
 * the price is left as-is.
 */
export function computeTax(input: TaxInput): TaxResult {
  const country = input.buyerCountry?.toUpperCase() as CountryCode | undefined;
  const noTax: TaxResult = {
    taxMinor: 0, subtotalMinor: input.displayedPriceMinor,
    totalMinor: input.displayedPriceMinor, rate: 0,
    jurisdictionName: "", reverseChargeWording: null, priceWasInclusive: false,
  };

  if (!country || !collectingInCountry(country, input.collectingIn)) return noTax;

  const rate = STANDARD_RATES[country];
  if (!rate) return noTax;

  // EU B2B reverse charge: buyer has a VIES-verified VAT number outside the seller's country.
  // Requires taxIdVerified === true (explicit VIES confirmation); pending/null/false → standard VAT.
  const isEuBuyer = EU_COUNTRIES.has(country);
  const sellerCountry = input.sellerCountry ?? "NL";
  if (isEuBuyer && input.taxIdType === "eu_vat" && input.taxIdValue && input.taxIdVerified === true) {
    const buyerVatCountry = euVatCountry(input.taxIdValue);
    if (buyerVatCountry && buyerVatCountry !== sellerCountry) {
      return {
        taxMinor: 0, subtotalMinor: input.displayedPriceMinor,
        totalMinor: input.displayedPriceMinor, rate: 0,
        jurisdictionName: taxName(country),
        reverseChargeWording: "Reverse charge: VAT to be accounted for by the recipient",
        priceWasInclusive: false,
      };
    }
  }

  const jName = taxName(country);
  const inclusive = inclusiveInCountry(country, input.consumerPricesIncludeTaxIn);
  if (inclusive) {
    // Extract tax from the inclusive price: tax = price - price / (1 + rate)
    const subtotalMinor = Math.round(input.displayedPriceMinor / (1 + rate));
    const taxMinor = input.displayedPriceMinor - subtotalMinor;
    return {
      taxMinor, subtotalMinor, totalMinor: input.displayedPriceMinor,
      rate, jurisdictionName: jName, reverseChargeWording: null, priceWasInclusive: true,
    };
  } else {
    // Add tax on top.
    const taxMinor = Math.round(input.displayedPriceMinor * rate);
    return {
      taxMinor, subtotalMinor: input.displayedPriceMinor,
      totalMinor: input.displayedPriceMinor + taxMinor,
      rate, jurisdictionName: jName, reverseChargeWording: null, priceWasInclusive: false,
    };
  }
}
