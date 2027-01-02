import { expect, it } from "vitest";
import { exportKey, nextMatch, results, state as stateOf } from "./state";
import type { Match, Project, Side } from "./types";

const project = (...matches: Match[]): Project => ({ version: 1, name: "", sources: [], matches, margins: { before: 1.5, after: 0.5 } });
const state = (m: Match) => stateOf(m, project(m));

function match(text: string): Match {
  const m: Match = { id: "m", name: "", teamA: "MIS", teamB: "SVI", start: 0, end: 9999, setStarts: [], courts: [], rallies: [] };
  [...text].forEach((c, i) => m.rallies.push({ id: `${i}`, serve: i * 20, dead: i * 20 + 5, serving: ({ N: "near", F: "far" } as Record<string, Side>)[c] ?? null, origin: "auto", confidence: 1, flagged: false }));
  return m;
}
it("tells what a match still needs, one step at a time", () => {
  const empty = match("");
  expect(state(empty)).toEqual({ step: "court", text: "Mark the court" });
  expect(state({ ...empty, courts: [{ from: 0, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] }] })).toEqual({ step: "rallies", text: "Find its rallies" });
  const short = match("NNFF");
  expect(state(short).text).toBe("Check the score of set 1");
  expect(results(short)).toEqual([null]);
  short.rallies[1].flagged = true;
  expect(state(short).text).toBe("Check 1 rally");
  short.maybe = [{ ...short.rallies[1], id: "q", serve: 27, dead: 29 }];
  expect(state(short)).toEqual({ step: "check", text: "Check 2 rallies", select: "1" });
  expect(results(empty)).toEqual([]);
});
it("is ready when every set has a possible final score", () => {
  // 25 points for the near side, 15 for the far side, which serves next after each one.
  const sides = "N".repeat(10) + "F".repeat(15) + "N".repeat(15);
  const m = match(sides);
  expect(state(m)).toEqual({ step: "export", text: "Ready to export" });
  expect(results(m)).toEqual([[25, 15]]);
  expect(results(match(sides.replace(/[NF]/g, (c) => (c === "N" ? "F" : "N"))))).toEqual([[25, 15]]);
});
it("remembers an export until something in the video changes", () => {
  const m = match("N".repeat(10) + "F".repeat(15) + "N".repeat(15));
  const p = project(m);
  const done: Match = { ...m, exported: { path: "a.mp4", at: "", key: exportKey(m, p) } };
  expect(state(done).step).toBe("done");
  // Renaming the match, or the last digit of a time after saving, isn't a change.
  expect(state({ ...done, name: "Final", rallies: done.rallies.map((r) => ({ ...r, dead: r.dead + 1e-9 })) }).step).toBe("done");
  expect(state({ ...done, teamA: "XYZ" })).toEqual({ step: "export", text: "Changed since the export" });
  expect(stateOf(done, { ...p, margins: { before: 2, after: 0.5 } }).step).toBe("export");
  expect(nextMatch(project(done))).toBeUndefined();
  expect(nextMatch(project(done, m))).toBe(m);
  const open = match("");
  expect(nextMatch(project(done, m, open))).toBe(open);
});
