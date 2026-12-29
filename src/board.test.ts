import { expect, it } from "vitest";
import { board, cardAt, nearTeams } from "./board";
import { swapEnds } from "./edit";
import type { Match, Side } from "./types";

const margins = { before: 2, after: 1.5 };
function match(text: string): Match {
  const m: Match = { id: "m", name: "", teamA: "MIS", teamB: "", start: 0, end: 99999, setStarts: [], rallies: [], courts: [] };
  for (const c of text) {
    const t = 10 + m.rallies.length * 20;
    if (c === "|") m.setStarts.push(t);
    else if (c === "x") m.rallies.at(-1)!.noPoint = true;
    else m.rallies.push({ id: `${m.rallies.length}`, serve: t, dead: t + 5, serving: ({ N: "near", F: "far" } as Record<string, Side>)[c] ?? null, origin: "auto", confidence: 1, flagged: false });
  }
  return m;
}
const SET1 = "NFFFFNFNFNFNFFNNNFFFFFFFNFFFFNNFFNFNFN"; // near 13, far 25
const SET2 = "NNNFNFFNFFNFNNNFNFNNNNNNFNFNFFNNNFNNNFFFN"; // near 25, far 16

it("follows the teams when they change sides", () => {
  const b = board(match(`${SET1}|${SET2}`), margins);
  expect(b.unknown).toEqual([]);
  // MIS served first from the near side: it loses set 1 there, and set 2 from the far side.
  expect(b.results).toEqual([[13, 25], [16, 25]]);
  expect(cardAt(b, 8.5)).toMatchObject({ points: [0, 0], sets: [0, 0], serving: 0, note: "" });
  expect(cardAt(b, 15.5)).toMatchObject({ points: [0, 1], scored: 1, note: "Point B" });
  expect(cardAt(b, 29)).toMatchObject({ points: [0, 1], serving: 1, note: "" });
  // The far server of set 1's end is the same team that serves near in set 2.
  const second = 10 + 38 * 20;
  expect(cardAt(b, second - 1)).toMatchObject({ points: [0, 0], sets: [0, 1], serving: 1 });
  expect(cardAt(b, second - 20 + 5.5)!.note).toBe("Set 1: B 25–13");
  expect(b.cards.at(-1)!.note).toBe("Set 2: B 25–16");
});
it("explains a rally without a point and keeps the score", () => {
  const b = board(match(SET2.replace("NNNFN", "NNNFxFN")), margins);
  const t = 10 + 3 * 20;
  expect(cardAt(b, t + 5.5)).toMatchObject({ note: "No point", scored: null, points: cardAt(b, t)!.points });
});
it("hides a score it can't work out", () => {
  const b = board(match(SET2.slice(0, 20)), margins);
  expect(b.unknown).toEqual([1]);
  const gap = board(match(`${SET2.slice(0, 5)}?${SET2.slice(6, 20)}`), margins);
  expect(cardAt(gap, 10 + 15 * 20)!.points).toBeNull();
});
it("never shows two boards at once", () => {
  const m = match(SET2);
  m.rallies.forEach((r) => (r.dead = r.serve + 19));
  const { cards } = board(m, margins);
  for (let i = 1; i < cards.length; i++) expect(cards[i].from).toBeGreaterThanOrEqual(cards[i - 1].to);
});

it("keeps the teams in the same order, and can swap the ends of one set", () => {
  const m = match(`${SET1}|${SET2}`);
  expect(nearTeams(m)).toEqual([0, 1]);
  const swapped = swapEnds(m, 2);
  expect(nearTeams(swapped)).toEqual([0, 0]);
  expect(board(swapped, margins).results).toEqual([[13, 25], [25, 16]]);
  expect(swapEnds(swapped, 2).swappedSets).toEqual([]);
  // The first rally decides who team A is, whichever end it's served from.
  expect(nearTeams(match("FN"))).toEqual([1]);
});
