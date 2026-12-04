import { describe, expect, it, vi } from "vitest";
import { enabledProviders, supabaseProviderLookup } from "./auth-providers.js";

const settings = (external: Record<string, unknown>) => new Response(JSON.stringify({ external }), { status: 200 });

describe("enabledProviders", () => {
  it("lists only the providers that are on, in the order the apps show them", () => {
    expect(enabledProviders({ external: { email: true, google: true, github: false, apple: true, azure: true } })).toEqual(["google", "apple"]);
  });
  it("is empty for anything it does not understand", () => {
    for (const v of [null, undefined, "x", {}, { external: null }, { external: { google: "true" } }]) expect(enabledProviders(v)).toEqual([]);
  });
});

describe("supabaseProviderLookup", () => {
  const opts = { url: "https://proj.supabase.co/", anonKey: "anon-public" };

  it("asks the public settings endpoint with the anon key and caches the answer", async () => {
    let t = 0;
    const fetchImpl = vi.fn(async () => settings({ google: true, github: true }));
    const lookup = supabaseProviderLookup({ ...opts, fetchImpl: fetchImpl as unknown as typeof fetch, now: () => t });
    expect(await lookup()).toEqual(["github", "google"]);
    expect(await lookup()).toEqual(["github", "google"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://proj.supabase.co/auth/v1/settings");
    expect(init.headers).toMatchObject({ apikey: "anon-public", authorization: "Bearer anon-public" });
    t = 5 * 60_000 + 1;
    await lookup();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("falls back to email only on an error, and tries again soon", async () => {
    let t = 0;
    const answers = [() => { throw new Error("offline"); }, () => new Response("no", { status: 500 }), () => settings({ apple: true })];
    const fetchImpl = vi.fn(async () => answers.shift()!());
    const lookup = supabaseProviderLookup({ ...opts, fetchImpl: fetchImpl as unknown as typeof fetch, now: () => t });
    expect(await lookup()).toEqual([]);
    expect(await lookup()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t = 31_000;
    expect(await lookup()).toEqual([]);
    t = 62_000;
    expect(await lookup()).toEqual(["apple"]);
  });

  it("shares one request between simultaneous callers", async () => {
    const fetchImpl = vi.fn(async () => settings({ github: true }));
    const lookup = supabaseProviderLookup({ ...opts, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await Promise.all([lookup(), lookup()])).toEqual([["github"], ["github"]]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
