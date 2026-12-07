import type { APIContext } from "astro";

import { SESSION_COOKIE, dbOrigin } from "./config";
import { LIMITS, clientIp, enforce } from "./rateLimit";

/**
 * 大洋航迹（NAT / PACOTS）的转发：can-db 的 `/api/v1/aip/oceanic-tracks`。
 *
 * - **没有 `can_session` 就不问上游**，答 401。
 * - 上游只拿到那一枚 cookie 和 `?system`，别的什么都不带。
 * - 谁能看由 can-db 判（aipAccess ≥ 1 或教员）；401/403/400/429 原样回。
 * - 答复因人而异：`private, no-store`。
 */

const TIMEOUT_MS = 8000;
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function handleOceanicTracks(
  context: APIContext,
): Promise<Response> {
  const limited = enforce([
    [`oceanic:ip:${clientIp(context)}`, LIMITS.oceanicTracks],
  ]);
  if (limited) return limited;

  const token = context.cookies.get(SESSION_COOKIE)?.value;
  if (!token) {
    return Response.json(
      { status: 401, error: "登录后可见。" },
      { status: 401, headers: NO_STORE },
    );
  }

  const system = context.url.searchParams.get("system");
  const query = system === null ? "" : `?${new URLSearchParams({ system })}`;

  let response: Response;
  try {
    response = await fetch(`${dbOrigin()}/api/v1/aip/oceanic-tracks${query}`, {
      headers: {
        Accept: "application/json",
        // 原样转发：那枚 cookie 的值是签名的一部分。
        Cookie: `${SESSION_COOKIE}=${token}`,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return Response.json(
      { status: 502, error: "上游没有响应。" },
      { status: 502, headers: NO_STORE },
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": response.headers.get("content-type") ?? "application/json",
    ...NO_STORE,
  };
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) headers["Retry-After"] = retryAfter;

  let text: string;
  try {
    text = await response.text();
  } catch {
    return Response.json(
      { status: 502, error: "上游没有响应。" },
      { status: 502, headers: NO_STORE },
    );
  }
  return new Response(text, { status: response.status, headers });
}
