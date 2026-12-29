import { expect, it } from "vitest";
import { isFinal, scores } from "./score";
import type { Match, Side } from "./types";

/** One letter per serve: N, F, ? unknown; x after it: no point. "|" starts a set. */
function match(text: string, before: Record<number, [number, number]> = {}): Match {
  const m: Match = { id: "m", name: "", teamA: "", teamB: "", start: 0, end: 9999, setStarts: [], rallies: [], courts: [] };
  for (const c of text) {
    const t = 10 + m.rallies.length * 20;
    if (c === "|") m.setStarts.push(t);
    else if (c === "x") m.rallies.at(-1)!.noPoint = true;
    else m.rallies.push({ id: `${m.rallies.length}`, serve: t, dead: t + 5, serving: ({ N: "near", F: "far" } as Record<string, Side>)[c] ?? null, origin: "auto", confidence: 1, flagged: false });
  }
  for (const [i, s] of Object.entries(before)) m.rallies[+i].scoreBefore = s;
  return m;
}
// Ced's real match.
const SET1 = "NFFFFN?NFNFNFFNNNFFFFFFFNFFFFNNFFN?NFN";
const SET2 = "NNNFNFFNFFNFNNNFNFNNNNNNFNFNFFNNNFNNNFFFN";

it("knows which scores end a set", () => {
  expect([[25, 23], [25, 0], [26, 24], [31, 29]].every((p) => isFinal(p as [number, number], 25))).toBe(true);
  expect([[25, 24], [26, 23], [24, 20], [27, 24]].some((p) => isFinal(p as [number, number], 25))).toBe(false);
});
it("works out both sets of a real match, even with two unknown sides", () => {
  const s = scores(match(`${SET1}|${SET2}`));
  expect(s.map((x) => [x!.points, x!.final, x!.problem])).toEqual([[[13, 25], true, null], [[25, 16], true, null]]);
  expect(s[0]!.after.size).toBe(38);
});
it("notices a missing point of the set's winner; one of the loser lowers their score", () => {
  let noticed = 0;
  for (let i = 0; i < SET2.length; i++) {
    const s = scores(match(SET2.slice(0, i) + SET2.slice(i + 1)))[0]!;
    if (s.final) expect(s.points).toEqual([25, 15]);
    else noticed++;
  }
  expect(noticed).toBeGreaterThanOrEqual(24);
});
it("ignores replays", () => {
  expect(scores(match(SET2.replace("NNNFN", "NNNFxFN")))[0]).toMatchObject({ points: [25, 16], final: true });
});
it("accepts a score from before filming started", () => {
  expect(scores(match(SET2.slice(1)))[0]!.problem!.text).toMatch(/a point is missing/);
  expect(scores(match(SET2.slice(1), { 0: [1, 0] }))[0]).toMatchObject({ points: [25, 16], final: true });
});
it("accepts it for a later set too", () => {
  // The first four rallies went near, near, far, near.
  const cut = SET2.slice(4);
  expect(scores(match(`${SET1}|${cut}`))[1]!.final).toBe(false);
  expect(scores(match(`${SET1}|${cut}`, { 38: [3, 1] }))[1]).toMatchObject({ points: [25, 16], final: true, problem: null });
});
it("finds a forgotten set start by the break between the sets", () => {
  const m = match(SET1.replaceAll("?", "F") + SET2);
  for (const r of m.rallies.slice(38)) { r.serve += 120; r.dead += 120; }
  const p = scores(m)[0]!.problem!;
  expect(p.newSetAt).toBe(m.rallies[38].serve);
  expect(p.text).toMatch(/13–25 \(near–far\), after rally 38/);
});
it("handles a deciding set with a change of sides at 8", () => {
  // Near wins 15-0: it serves from the near side until 8-0, then from the far side.
  expect(scores(match(`${SET2}|${SET2}|NNNNNNNNFFFFFFF`))[2]).toMatchObject({ points: [15, 0], final: true });
});
it("expects sets 1 and 2 to start from the same side", () => {
  expect(scores(match(`${SET1}|F${SET2.slice(1)}`))[1]!.problem!.text).toMatch(/same side/);
});
