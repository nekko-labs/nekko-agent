/**
 * Which OAuth sign-in providers the Supabase project has switched on, read
 * from its public auth settings (`GET <url>/auth/v1/settings`, answered to the
 * publishable / anon key). The apps show a button only for a provider listed
 * here, so a provider that is off in Supabase never shows a broken button.
 *
 * The answer is cached, and any failure (a timeout, a non-200, a body we do
 * not understand) falls back to no providers, which is the email-code form
 * alone. Both values it reads are public.
 */
export const OAUTH_PROVIDERS = ["github", "google", "apple"] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDERS)[number];

/** The providers a settings body says are on, in the order the apps show them. */
export function enabledProviders(settings: unknown): OAuthProviderId[] {
  const external = (settings as { external?: unknown } | null)?.external;
  if (!external || typeof external !== "object") return [];
  return OAUTH_PROVIDERS.filter((p) => (external as Record<string, unknown>)[p] === true);
}

export type ProviderLookup = () => Promise<OAuthProviderId[]>;

export interface ProviderLookupOptions {
  url: string;
  anonKey: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** How long a good answer is reused. */
  ttlMs?: number;
  /** How long a failure is reused, so a Supabase outage is not asked about on every sign-in screen. */
  failureTtlMs?: number;
}

export function supabaseProviderLookup(o: ProviderLookupOptions): ProviderLookup {
  const { fetchImpl = fetch, now = Date.now, ttlMs = 5 * 60_000, failureTtlMs = 30_000 } = o;
  const base = o.url.replace(/\/+$/, "");
  let cached: { at: number; ttl: number; value: OAuthProviderId[] } | null = null;
  let inflight: Promise<OAuthProviderId[]> | null = null;
  const load = async (): Promise<OAuthProviderId[]> => {
    let value: OAuthProviderId[] = [];
    let ttl = failureTtlMs;
    try {
      const res = await fetchImpl(`${base}/auth/v1/settings`, {
        headers: { apikey: o.anonKey, authorization: `Bearer ${o.anonKey}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        value = enabledProviders(await res.json());
        ttl = ttlMs;
      }
    } catch {
      // Email only.
    }
    cached = { at: now(), ttl, value };
    return value;
  };
  return async () => {
    if (cached && now() - cached.at < cached.ttl) return cached.value;
    inflight ??= load().finally(() => { inflight = null; });
    return inflight;
  };
}
