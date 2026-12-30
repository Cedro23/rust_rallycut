import { expect, it } from "vitest";
import { results, state } from "./state";
import type { Match, Side } from "./types";

function match(text: string): Match {
  const m: Match = { id: "m", name: "", teamA: "MIS", teamB: "SVI", start: 0, end: 9999, setStarts: [], courts: [], rallies: [] };
  [...text].forEach((c, i) => m.rallies.push({ id: `${i}`, serve: i * 20, dead: i * 20 + 5, serving: ({ N: "near", F: "far" } as Record<string, Side>)[c] ?? null, origin: "auto", confidence: 1, flagged: false }));
  return m;
}
it("tells what a match still needs, one step at a time", () => {
  const empty = match("");
  expect(state(empty)).toEqual({ ready: false, text: "Mark the court" });
  expect(state({ ...empty, courts: [{ from: 0, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] }] })).toEqual({ ready: false, text: "Find its rallies" });
  const short = match("NNFF");
  expect(state(short).text).toBe("Check the score of set 1");
  expect(results(short)).toEqual([null]);
  short.rallies[1].flagged = true;
  expect(state(short).text).toBe("1 rally to check");
  expect(results(empty)).toEqual([]);
});
it("is ready when every set has a possible final score", () => {
  // 25 points for the near side, 15 for the far side, which serves next after each one.
  const sides = "N".repeat(10) + "F".repeat(15) + "N".repeat(15);
  const m = match(sides);
  expect(state(m)).toEqual({ ready: true, text: "Ready to export" });
  expect(results(m)).toEqual([[25, 15]]);
  expect(results(match(sides.replace(/[NF]/g, (c) => (c === "N" ? "F" : "N"))))).toEqual([[25, 15]]);
});
