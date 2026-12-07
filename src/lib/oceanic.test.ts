import { describe, expect, test } from "bun:test";

import { canSeeOceanic, lineSegments } from "./oceanic";

describe("canSeeOceanic", () => {
  test("aipAccess>=1 or rating>=8", () => {
    expect(canSeeOceanic(null)).toBe(false);
    const m = { username: "1", name: "", rating: 2, aipAccess: 0 };
    expect(canSeeOceanic(m)).toBe(false);
    expect(canSeeOceanic({ ...m, aipAccess: 1 })).toBe(true);
    expect(canSeeOceanic({ ...m, rating: 8 })).toBe(true);
  });
});

describe("lineSegments", () => {
  test("LineString and MultiLineString to [lat,lon] segments", () => {
    expect(
      lineSegments({
        type: "LineString",
        coordinates: [
          [-50, 45],
          [-40, 46],
        ],
      }),
    ).toEqual([
      [
        [45, -50],
        [46, -40],
      ],
    ]);
    expect(
      lineSegments({
        type: "MultiLineString",
        coordinates: [
          [
            [170, 30],
            [180, 31],
          ],
          [
            [-180, 31],
            [-170, 32],
          ],
        ],
      }),
    ).toHaveLength(2);
  });
});
