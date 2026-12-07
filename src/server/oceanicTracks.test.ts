import type { APIContext } from "astro";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { handleOceanicTracks } from "./oceanicTracks";
import { toMember } from "./session";

const ORIGIN = "https://radar.ceruleanavi.net";
const DB = "https://db.test";

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; init: RequestInit }> = [];

function stub(respond: () => Response | Promise<Response>): void {
  calls = [];
  globalThis.fetch = (async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({ url: String(input), init });
    return respond();
  }) as typeof fetch;
}

function context(
  opts: { cookie?: string; search?: string; ip?: string } = {},
): APIContext {
  const url = new URL(`${ORIGIN}/api/v1/oceanic-tracks${opts.search ?? ""}`);
  return {
    request: new Request(url, {
      headers: { cookie: "can_session=x; other=secret" },
    }),
    url,
    params: {},
    cookies: {
      get: (name: string) =>
        name === "can_session" && opts.cookie
          ? { value: opts.cookie }
          : undefined,
    },
    clientAddress: opts.ip ?? "203.0.113.9",
  } as unknown as APIContext;
}

beforeEach(() => {
  process.env.CAN_DB_ORIGIN = DB;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.CAN_DB_ORIGIN;
});

describe("oceanic-tracks proxy", () => {
  test("no can_session: 401, upstream untouched", async () => {
    stub(() => new Response("{}"));
    const res = await handleOceanicTracks(context());
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("forwards only can_session and ?system, private no-store", async () => {
    stub(() => Response.json({ data: { type: "FeatureCollection" } }));
    const res = await handleOceanicTracks(
      context({ cookie: "tok.sig", search: "?system=NAT&x=1" }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${DB}/api/v1/aip/oceanic-tracks?system=NAT`);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Cookie).toBe("can_session=tok.sig");
  });

  test("403 passes through", async () => {
    stub(() => Response.json({ error: "no" }, { status: 403 }));
    const res = await handleOceanicTracks(context({ cookie: "t" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  test("429 keeps Retry-After", async () => {
    stub(
      () =>
        new Response("{}", { status: 429, headers: { "Retry-After": "30" } }),
    );
    const res = await handleOceanicTracks(context({ cookie: "t" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
  });

  test("unreachable upstream: 502", async () => {
    stub(() => Promise.reject(new Error("down")));
    const res = await handleOceanicTracks(context({ cookie: "t" }));
    expect(res.status).toBe(502);
  });
});

describe("toMember aipAccess", () => {
  test("keeps aipAccess, defaults to 0", () => {
    expect(
      toMember({ user: { username: "1", rating: 2, aipAccess: 1 } })?.aipAccess,
    ).toBe(1);
    expect(toMember({ user: { username: "1" } })?.aipAccess).toBe(0);
  });
});
