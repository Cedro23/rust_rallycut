import { expect, it } from "vitest";
import { board, cardAt, nearTeamAt, nearTeams } from "./board";
import { setEndsChange, setTieBreak, swapEnds } from "./edit";
import { endings } from "./events";
import { scores } from "./score";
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

/** A deciding set as it's really played: teams change ends at 8, with a longer break. */
function decider(random: () => number) {
  const rallies: { side: Side; server: 0 | 1; points: [number, number] }[] = [];
  const points: [number, number] = [0, 0];
  let server: 0 | 1 = 0, change = -1;
  while (!(Math.max(...points) >= 15 && Math.abs(points[0] - points[1]) >= 2)) {
    // Team A is near in set 3 until the change.
    const near = change < 0 ? 0 : 1;
    const winner = (random() < 0.5 ? 0 : 1) as 0 | 1;
    points[winner]++;
    rallies.push({ side: server === near ? "near" : "far", server, points: [...points] });
    if (change < 0 && points[winner] === 8) change = rallies.length;
    server = winner;
  }
  return { rallies, change, points };
}
it("follows the teams through the change of ends at 8 in a deciding set", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 300; n++) {
    const d = decider(random);
    const m = match(`${SET2}|${SET2}|${d.rallies.map((r) => (r.side === "near" ? "N" : "F")).join("")}`);
    const set3 = m.rallies.slice(-d.rallies.length);
    set3.slice(d.change).forEach((r) => { r.serve += 25; r.dead += 25; });
    const b = board(m, margins);
    expect(b.unknown).toEqual([]);
    expect(b.results[2]).toEqual(d.points);
    expect(scores(m)[2]!.changed).toBe(set3[d.change].id);
    set3.forEach((r, i) => {
      const server = r.serving === "near" ? nearTeamAt(m, r) : 1 - nearTeamAt(m, r)!;
      expect(server).toBe(d.rallies[i].server);
      expect(cardAt(b, r.dead + 0.1)!.points).toEqual(d.rallies[i].points);
      expect(cardAt(b, r.serve)!.serving).toBe(server);
      // An ace or a serving error depends on who won, so on the teams and not on the ends.
      const won = d.rallies[i].points[server!] > (d.rallies[i - 1]?.points ?? [0, 0])[server!];
      expect(endings(m).get(r.id)!.won).toBe(won ? "server" : "receiver");
    });
  }
});
it("lets the change of ends be set by hand, or left out", () => {
  const m = match(`${SET2}|${SET2}|NNNNNNNNFFFFFFF`);
  const set3 = m.rallies.slice(-15);
  expect(scores(m)[2]).toMatchObject({ points: [15, 0], changed: set3[8].id });
  expect(scores(setEndsChange(m, 0))[2]).toMatchObject({ changed: null });
  expect(scores(setEndsChange(m, set3[7].serve))[2]!.changed).toBe(set3[7].id);
  expect(scores(setEndsChange(m, set3[7].serve))[1]!.changed).toBeNull();
  // Before 8 nothing has changed yet.
  expect(scores(match(`${SET2}|${SET2}|NNFFNF`))[2]!.changed).toBeNull();
});

it("recognises a tie-break after sets that don't add up, or when it's marked", () => {
  const T = "NNNNNNNNFFFFFFF";
  // A rally of set 1 is missing, so nobody knows it's 1-1.
  const m = match(`${SET2.slice(3)}|${SET2}|${T}`);
  expect(scores(m)[0]!.final).toBe(false);
  const first = m.rallies.length - T.length;
  expect(scores(m)[2]).toMatchObject({ tieBreak: true, points: [15, 0], changed: m.rallies[first + 8].id });
  const off = setTieBreak(m, 0);
  expect(scores(off)[2]).toMatchObject({ tieBreak: false, changed: null });
  // Only the tie-break was filmed after set 1, so it has to be marked.
  const two = match(`${SET2}|${T}`);
  expect(scores(two)[1]!.tieBreak).toBe(false);
  const marked = setTieBreak(two, two.rallies[two.rallies.length - 1].serve);
  expect(scores(marked)[1]).toMatchObject({ tieBreak: true, points: [15, 0] });
  expect(scores(marked)[0]).toEqual(scores(two)[0]);
  expect(nearTeamAt(marked, marked.rallies[marked.rallies.length - 1])).toBe(1 - nearTeams(marked)[1]!);
});
it("still changes ends in a tie-break with a missing serving side", () => {
  const m = match(`${SET2}|${SET2}|NNNNNNNNFFFFFFF`);
  const set3 = m.rallies.slice(-15);
  set3[3].serving = null;
  set3.slice(8).forEach((r) => { r.serve += 25; r.dead += 25; });
  expect(scores(m)[2]!.changed).toBe(set3[8].id);
});

it("finds the change of ends with a rally missing or too many before it", () => {
  for (const [set, at] of [["NNNNNNNFFFFFFF", 7], ["NNNNNFNNNNFFFFFFF", 10]] as const) {
    const m = match(`${SET2}|${SET2}|${set}`);
    const set3 = m.rallies.slice(-set.length);
    set3.slice(at).forEach((r) => { r.serve += 25; r.dead += 25; });
    expect(scores(m)[2]!.changed).toBe(set3[at].id);
  }
});
it("keeps a change of ends set by hand when the times of a rally move", () => {
  const m = match(`${SET2}|${SET2}|NNNNNNNNFFFFFFF`);
  const rally = m.rallies.at(-7)!;
  const set = setEndsChange(m, rally.serve);
  rally.serve -= 0.8;
  expect(scores(set)[2]!.changed).toBe(rally.id);
});
