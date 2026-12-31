import { describe, expect, test } from "bun:test";
import { EMPTY_FILTER, matchesFilter } from "@/lib/radarFilter";
import type { Pilot } from "@/lib/radarTypes";

const search = (pilot: object, text: string) =>
  matchesFilter(pilot as Pilot, { ...EMPTY_FILTER, text });

describe("matchesFilter", () => {
  const pilot = {
    callsign: "CCA5852",
    cid: "1012",
    name: "Zhang San",
    flight_plan: { aircraft: "A320", departure: "ZPPP", arrival: "ZUUU" },
  };

  test("呼号、CAN ID、机型和机场都能搜到", () => {
    for (const text of ["cca58", "1012", "a320", "zppp", "ZUUU"])
      expect(search(pilot, text)).toBe(true);
  });

  test("姓名搜不到，即使数据源还带着它", () => {
    expect(search(pilot, "zhang")).toBe(false);
  });
});
