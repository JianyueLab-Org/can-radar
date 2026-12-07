import { describe, expect, test } from "bun:test";

import { canSeeOceanic, labelPoint, lineSegments } from "./oceanic";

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

describe("labelPoint", () => {
  const near = (p: [number, number] | null, lat: number, lon: number) => {
    expect(p).not.toBeNull();
    expect(p![0]).toBeCloseTo(lat, 6);
    expect(p![1]).toBeCloseTo(lon, 6);
  };

  test("two-point segment gives the true midpoint", () => {
    near(
      labelPoint([
        [
          [50, -40],
          [50, -30],
        ],
      ]),
      50,
      -35,
    );
  });

  test("uneven spacing lands at half the cumulative length", () => {
    // 长度 30° 与 10°（同纬线）；一半处 20° 落在第一段内。
    near(
      labelPoint([
        [
          [0, 0],
          [0, 30],
          [0, 40],
        ],
      ]),
      0,
      20,
    );
  });

  test("longest by distance beats most coordinates", () => {
    const many: [number, number][] = [
      [10, 0],
      [10, 1],
      [10, 2],
      [10, 3],
    ];
    near(
      labelPoint([
        many,
        [
          [20, 0],
          [20, 20],
        ],
      ]),
      20,
      10,
    );
  });

  test("no segments gives null", () => {
    expect(labelPoint([])).toBeNull();
  });
});
