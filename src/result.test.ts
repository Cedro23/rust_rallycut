import { expect, it } from "vitest";
import { coverTime, result } from "./result";
import type { Match } from "./types";

/** Whoever serves next won, so the near side wins with 25 or 26 points and the far side with 15. */
function match(sides: string): Match {
  return {
    id: "m", name: "Final", teamA: "MIS", teamB: "SES", start: 0, end: 9999, setStarts: [], courts: [],
    rallies: [...sides].map((c, i) => ({ id: `${i}`, serve: i * 20, dead: i * 20 + (i === 7 ? 12 : 5), serving: c === "N" ? "near" : "far", origin: "auto", confidence: 1, flagged: false })),
  };
}
const SET = "N".repeat(10) + "F".repeat(15) + "N".repeat(15);

it("has the sets won and their points", () => {
  expect(result(match(SET), "2026-12-13T09:00:00Z")).toMatchObject({ title: "Final", names: ["MIS", "SES"], sets: [[25, 15]], won: [1, 0], date: "13 December 2026" });
  expect(result(match(SET), null)!.date).toBe("");
});
it("shows nothing while the score isn't certain", () => {
  expect(result(match("NNFF"), null)).toBeNull();
  expect(result(match(""), null)).toBeNull();
});
it("takes the middle of the longest rally, or the chosen moment", () => {
  const m = match(SET);
  expect(coverTime(m)).toBe(7 * 20 + 6);
  expect(coverTime({ ...m, cover: 33 })).toBe(33);
  // Outside the match, after its limits were moved.
  expect(coverTime({ ...m, start: 40, cover: 33 })).toBe(146);
});
