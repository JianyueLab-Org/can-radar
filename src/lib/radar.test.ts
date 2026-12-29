import { describe, expect, test } from "bun:test";
import { AREA_COLORS, ROUTE_COLORS, arc, isOnPosition } from "@/lib/radar";

describe("arc across the antimeridian", () => {
  test("unwraps a short leg", () => {
    const path = arc([50, 179.5], [50, -179.5]);
    expect(path).toHaveLength(2);
    expect(path[0]).toEqual([50, 179.5]);
    expect(path[1][0]).toBe(50);
    expect(path[1][1]).toBeCloseTo(180.5);
  });

  test("unwraps a short leg the other way", () => {
    const path = arc([50, -179.5], [50, 179.5]);
    expect(path[1][1]).toBeCloseTo(-180.5);
  });

  test("leaves an ordinary short leg alone", () => {
    expect(arc([39, 116], [39.2, 116.3])).toEqual([
      [39, 116],
      [39.2, 116.3],
    ]);
  });

  test("keeps a chained run continuous", () => {
    const waypoints: [number, number][] = [
      [50, 179],
      [50, 179.8],
      [50, -179.6],
      [50, -179],
    ];
    let from = waypoints[0];
    const run = [from];
    for (const to of waypoints.slice(1)) {
      const leg = arc(from, to);
      run.push(...leg.slice(1));
      from = leg[leg.length - 1];
    }
    for (let i = 1; i < run.length; i++) {
      expect(Math.abs(run[i][1] - run[i - 1][1])).toBeLessThan(180);
    }
  });
});

describe("地图向量色跟着 can-ui 的记号", () => {
  test("空闲管制区是边框色", () => {
    expect(AREA_COLORS.idle).toEqual({ dark: "#2c3a48", light: "#b8c2cc" });
  });
  test("航路线是次要文字色", () => {
    expect(ROUTE_COLORS).toEqual({ dark: "#8a97a4", light: "#4f5b67" });
  });
});

describe("isOnPosition", () => {
  test("keeps a controller on a working frequency", () => {
    expect(isOnPosition({ facility: 4, frequency: "118.100" })).toBe(true);
  });

  test("drops a controller with no primary frequency", () => {
    expect(isOnPosition({ facility: 4, frequency: "199.998" })).toBe(false);
    expect(isOnPosition({ facility: 4, frequency: "199.9980" })).toBe(false);
  });

  test("drops an observer on any frequency", () => {
    expect(isOnPosition({ facility: 0, frequency: "118.100" })).toBe(false);
  });
});
