/**
 * The offer code a discount link left for this app (#3935): `nekko-agent://offer?code=card`
 * from nekkoagent.com/go/<code>, or one typed in the Upgrade row. It is kept in
 * this app's local storage for 30 days and sent only with the checkout request,
 * where the Cloud API decides whether it is worth anything. The same shape the
 * website keeps (apps/website/offers.js).
 */
const KEY = 'nekko-offer-v1';
const DAYS = 30;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** A code as linked or typed: trimmed, lowercase, or null when malformed. */
export function normalizeOfferCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,39}$/.test(code) ? code : null;
}

/** The code in a `nekko-agent://offer?code=` link, or null for any other link. */
export function offerLinkCode(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'nekko-agent:' || u.host !== 'offer') return null;
    return normalizeOfferCode(u.searchParams.get('code'));
  } catch {
    return null;
  }
}

/** A friend's invite code (`r-` plus letters), as opposed to a marketing code. Matches the plan catalog's referral prefix. */
export const isReferralOffer = (code: string | null): code is string => !!code && /^r-[a-z0-9]{4,}$/.test(code);

/**
 * Attribution at sign-up (#3935): once signed in, tell the service which friend's link
 * this account came from. Best effort: the service answers 404 while billing is off,
 * and checkout attributes the code again.
 */
export async function attributeSavedReferral(attribute: (code: string) => Promise<unknown>, store: Store | null = defaultStore()): Promise<void> {
  const code = readOffer(store);
  if (!isReferralOffer(code)) return;
  try { await attribute(code); } catch { /* not eligible yet: checkout tries again */ }
}

const defaultStore = (): Store | null => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

export function saveOffer(raw: string, store: Store | null = defaultStore(), now = Date.now()): string | null {
  const code = normalizeOfferCode(raw);
  if (!code || !store) return null;
  try {
    store.setItem(KEY, JSON.stringify({ code, expires: now + DAYS * 86_400_000 }));
    return code;
  } catch {
    return null;
  }
}

/** The remembered code, or null when there is none or it has run out (and then it is forgotten). */
export function readOffer(store: Store | null = defaultStore(), now = Date.now()): string | null {
  if (!store) return null;
  try {
    const v = JSON.parse(store.getItem(KEY) ?? 'null') as { code?: unknown; expires?: unknown } | null;
    const code = normalizeOfferCode(v?.code);
    if (code && typeof v?.expires === 'number' && now < v.expires) return code;
    if (v) store.removeItem(KEY);
  } catch { /* storage blocked or corrupt */ }
  return null;
}

export function clearOffer(store: Store | null = defaultStore()): void {
  try { store?.removeItem(KEY); } catch { /* nothing to forget */ }
}
