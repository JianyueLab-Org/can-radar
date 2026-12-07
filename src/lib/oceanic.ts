import type { Member } from "./member";

/**
 * 大洋航迹（NAT / PACOTS）图层的数据形状和两条纯规则。
 *
 * 数据来自 can-db 的 `/api/v1/aip/oceanic-tracks`（本站经 `/api/v1/oceanic-tracks`
 * 转发）。谁能看由 can-db 判；这里的 `canSeeOceanic` 只决定设置里显不显示那个
 * 开关，规则必须和 can-db 一致：aipAccess ≥ 1，或等级 ≥ 8（教员）。
 */

export type OceanicSystem = "NAT" | "PACOTS";

export type OceanicGeometry =
  | { type: "LineString"; coordinates: number[][] }
  | { type: "MultiLineString"; coordinates: number[][][] };

export interface OceanicFeature {
  id: string;
  geometry: OceanicGeometry;
  properties: {
    system: OceanicSystem;
    trackId: string;
    direction: string | null;
    flightLevels: number[];
    validFrom: string;
    validTo: string;
    tmi: string | null;
    route: string[];
    unresolved: string[];
  };
}

export interface OceanicCollection {
  type: "FeatureCollection";
  generatedAt: string;
  features: OceanicFeature[];
}

/** 两套系统各一种颜色，和 can-efb 保持一致。 */
export const OCEANIC_COLORS: Record<OceanicSystem, string> = {
  NAT: "#0b8ea0",
  PACOTS: "#e8590c",
};

/** 开着时每 15 分钟重取一次。 */
export const OCEANIC_REFRESH_MS = 15 * 60 * 1000;

export function canSeeOceanic(member: Member | null): boolean {
  if (!member) return false;
  return member.aipAccess >= 1 || member.rating >= 8;
}

/**
 * 几何转成 Leaflet 的 `[lat, lon]` 线段。MultiLineString 一段一条，**不补缺口**：
 * 跨 ±180 或绕开未解析点时 can-db 故意断开。
 */
export function lineSegments(geometry: OceanicGeometry): [number, number][][] {
  const lines =
    geometry.type === "LineString"
      ? [geometry.coordinates]
      : geometry.coordinates;
  return lines
    .map((line) => line.map(([lon, lat]) => [lat, lon] as [number, number]))
    .filter((line) => line.length >= 2);
}

/**
 * 航路标签位置：按地理距离取最长的一段，再取其累计长度一半处的插值点。
 * 输入与输出都是 Leaflet 的 [lat, lon]（即 lineSegments 的输出）。
 * 距离用等距柱状投影近似（经度差乘以 cos 平均纬度），对标签定位足够。
 */
export function labelPoint(
  segments: [number, number][][],
): [number, number] | null {
  const dist = (a: [number, number], b: [number, number]) => {
    const k = Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180);
    return Math.hypot(b[0] - a[0], (b[1] - a[1]) * k);
  };
  let best: [number, number][] | null = null;
  let bestLen = -1;
  for (const segment of segments) {
    let len = 0;
    for (let i = 1; i < segment.length; i++)
      len += dist(segment[i - 1], segment[i]);
    if (segment.length > 0 && len > bestLen) {
      best = segment;
      bestLen = len;
    }
  }
  if (!best) return null;
  let remaining = bestLen / 2;
  for (let i = 1; i < best.length; i++) {
    const a = best[i - 1];
    const b = best[i];
    const d = dist(a, b);
    if (d > 0 && remaining <= d) {
      const t = remaining / d;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= d;
  }
  return best[0];
}

/** `2026-12-07T11:30:00Z` → `07 1130Z`。 */
export function formatUtc(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getUTCDate())} ${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}Z`;
}

export type OceanicResult =
  | { ok: true; data: OceanicCollection }
  | { ok: false; status: number };

export async function fetchOceanic(): Promise<OceanicResult> {
  let response: Response;
  try {
    response = await fetch("/api/v1/oceanic-tracks", {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, status: 0 };
  }
  if (!response.ok) return { ok: false, status: response.status };
  try {
    const body = (await response.json()) as { data?: OceanicCollection };
    if (!body.data || !Array.isArray(body.data.features)) {
      return { ok: false, status: 502 };
    }
    return { ok: true, data: body.data };
  } catch {
    return { ok: false, status: 502 };
  }
}
