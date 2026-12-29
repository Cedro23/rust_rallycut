import { expect, it } from "vitest";
import { board } from "./board";
import { confirm, endings, setHow } from "./events";
import { useDetected } from "./edit";
import type { Match, Side } from "./types";

/** Letters are who serves, numbers how long the rally lasts. */
function match(...list: [string, number][]): Match {
  const rallies = list.map(([c, length], i) => ({ id: `${i}`, serve: 10 + i * 30, dead: 10 + i * 30 + length, serving: (c === "N" ? "near" : "far") as Side, origin: "auto" as const, confidence: 1, flagged: false }));
  return { id: "m", name: "", teamA: "MIS", teamB: "SVI", start: 0, end: 9999, setStarts: [], rallies, courts: [] };
}
const m = match(["N", 1.5], ["F", 2], ["F", 8], ["N", 9], ["N", 2]);

it("suggests serving errors and aces from who won and how fast", () => {
  const e = endings(m);
  expect(e.get("0")).toEqual({ won: "receiver", how: null, suggested: "serveError" });
  expect(e.get("1")).toEqual({ won: "server", how: null, suggested: "ace" });
  expect(e.get("2")).toEqual({ won: "receiver", how: null, suggested: null });
  // Nobody serves after the last one and the set isn't finished, so its winner isn't known.
  expect(e.has("4")).toBe(false);
});
it("keeps what was confirmed, unless somebody else won the point after all", () => {
  const one = confirm(m, "0");
  expect(one.rallies.map((r) => r.how)).toEqual(["serveError", undefined, undefined, undefined, undefined]);
  expect([...endings(confirm(m)).values()].filter((x) => x.how).length).toBe(2);
  const other = { ...one, rallies: one.rallies.map((r) => (r.id === "1" ? { ...r, serving: "near" as const } : r)) };
  expect(endings(other).get("0")).toMatchObject({ won: "server", how: null, suggested: "ace" });
  expect(useDetected(one, m.rallies).rallies[0].how).toBe("serveError");
});
it("shows only what was confirmed on the scoreboard", () => {
  const notes = (x: Match) => board({ ...x, rallies: x.rallies.map((r, i) => (i ? r : { ...r, scoreBefore: [23, 20] })) }, { before: 1, after: 1 }).cards.map((c) => c.note).filter(Boolean);
  const set = match(["N", 5], ["N", 1.5], ["F", 2], ["N", 8]);
  // Near wins 25-21 with an attack at the end.
  expect(notes(set)[0]).toBe("Point MIS");
  expect(notes(setHow(set, "0", "attack"))[0]).toBe("Point MIS · Attack");
});
