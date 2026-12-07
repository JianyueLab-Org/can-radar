import type { APIContext } from "astro";

import { handleOceanicTracks } from "@/server/oceanicTracks";

/**
 * 大洋航迹图层：转发 can-db 的 `/api/v1/aip/oceanic-tracks`。只读，只有 GET，
 * 所以不查 Origin。不带 `can_session` 答 401，不问上游。
 * 逻辑和测试在 `@/server/oceanicTracks`。
 */
export const GET = (context: APIContext) => handleOceanicTracks(context);
