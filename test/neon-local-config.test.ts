import { afterEach, describe, expect, it } from "vitest";
import { neonConfig } from "@neondatabase/serverless";
import { configureLocalNeonFetch } from "./helpers/neon-local";

const originalFetchEndpoint = neonConfig.fetchEndpoint;

describe("configureLocalNeonFetch", () => {
  afterEach(() => {
    neonConfig.fetchEndpoint = originalFetchEndpoint;
  });

  it("leaves neonConfig.fetchEndpoint untouched when unset or blank", () => {
    expect(configureLocalNeonFetch({})).toBe(false);
    expect(configureLocalNeonFetch({ NEON_LOCAL_FETCH_ENDPOINT: "   " })).toBe(false);
    expect(neonConfig.fetchEndpoint).toBe(originalFetchEndpoint);
  });

  it("sets neonConfig.fetchEndpoint for a loopback HTTP proxy endpoint", () => {
    expect(
      configureLocalNeonFetch({
        NEON_LOCAL_FETCH_ENDPOINT: "http://127.0.0.1:4444/sql",
      }),
    ).toBe(true);
    expect(neonConfig.fetchEndpoint).toBe("http://127.0.0.1:4444/sql");
  });

  it("rejects non-loopback and public-DNS endpoints so test DB credentials are never sent remotely", () => {
    for (const bad of [
      "https://evil.example.com/sql",
      "http://db.localtest.me:4444/sql",
    ]) {
      expect(() =>
        configureLocalNeonFetch({ NEON_LOCAL_FETCH_ENDPOINT: bad }),
      ).toThrow(/loopback/i);
    }
    expect(neonConfig.fetchEndpoint).toBe(originalFetchEndpoint);
  });
});
