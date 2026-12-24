import type { APIContext } from "astro";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GET as reservations } from "../pages/api/v1/atc/reservations";
import { POST as signout } from "../pages/api/v1/auth/signout";
import { GET as track } from "../pages/api/v1/track";

/**
 * 登出、预约板、航迹三条转发各自挡什么、放什么。
 * 测试不放在 `src/pages/` 下：那里每个 `.ts` 都是路由。
 */

const ORIGIN = "https://radar.ceruleanavi.net";

const realFetch = globalThis.fetch;
const realOrigin = process.env.PUBLIC_ORIGIN;
let calls: Array<{ url: URL; init: RequestInit }> = [];

function stub(respond: () => Response): void {
  globalThis.fetch = (async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({ url: new URL(String(input)), init });
    return respond();
  }) as typeof fetch;
}

function context(
  method: string,
  path: string,
  opts: { origin?: string; cookie?: string } = {},
): APIContext {
  // 反代后面的请求地址是 http://，不是对外的 https://。
  const url = new URL(`http://radar.ceruleanavi.net/api/v1/${path}`);
  const headers = new Headers();
  if (opts.origin !== undefined) headers.set("origin", opts.origin);
  if (opts.cookie)
    headers.set("cookie", `can_session=${opts.cookie}; other=secret`);
  return {
    request: new Request(url, { method, headers }),
    url,
    params: {},
    cookies: {
      get: (name: string) =>
        name === "can_session" && opts.cookie
          ? { value: opts.cookie }
          : undefined,
    },
    clientAddress: "203.0.113.44",
  } as unknown as APIContext;
}

beforeEach(() => {
  calls = [];
  process.env.PUBLIC_ORIGIN = ORIGIN;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
  else process.env.PUBLIC_ORIGIN = realOrigin;
});

describe("signout proxy", () => {
  test.each([
    undefined,
    "null",
    "https://evil.example",
    "https://evil.ceruleanavi.net",
    "http://radar.ceruleanavi.net",
  ])("refuses Origin %s before forwarding", async (origin) => {
    stub(() => Response.json({ ok: true }));
    const response = await signout(
      context("POST", "auth/signout", { origin, cookie: "tok.sig" }),
    );
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("own Origin: forwards only can_session and returns every Set-Cookie", async () => {
    const cleared = [
      "can_session=; Domain=.ceruleanavi.net; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "second=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ];
    stub(() => {
      const headers = new Headers();
      for (const cookie of cleared) headers.append("Set-Cookie", cookie);
      return Response.json({ ok: true }, { headers });
    });
    const response = await signout(
      context("POST", "auth/signout", { origin: ORIGIN, cookie: "tok.sig" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual(cleared);
    expect(response.headers.get("cache-control")).toBe("no-store, private");
    expect(calls).toHaveLength(1);
    expect(calls[0].url.pathname).toBe("/api/v1/auth/signout");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("cookie")).toBe(
      "can_session=tok.sig",
    );
  });
});

describe("reservations proxy", () => {
  test("no can_session: 401, upstream untouched", async () => {
    stub(() => Response.json([]));
    const response = await reservations(context("GET", "atc/reservations"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store, private");
    expect(calls).toEqual([]);
  });

  test("member answer is never cacheable, even if upstream says so", async () => {
    stub(() =>
      Response.json([{ mine: true }], {
        headers: { "Cache-Control": "public, max-age=60" },
      }),
    );
    const response = await reservations(
      context("GET", "atc/reservations", { cookie: "tok.sig" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store, private");
    expect(new Headers(calls[0].init.headers).get("cookie")).toBe(
      "can_session=tok.sig",
    );
  });
});

describe("track proxy", () => {
  test("drops unlisted query parameters and the session cookie", async () => {
    stub(() => Response.json([]));
    await track(
      context("GET", "track?cid=1001&callsign=CCA1&limit=5&since=0&admin=1", {
        cookie: "tok.sig",
      }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url.pathname).toBe("/api/v1/track");
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({
      cid: "1001",
      callsign: "CCA1",
      limit: "5",
    });
    expect(new Headers(calls[0].init.headers).has("cookie")).toBe(false);
  });
});
