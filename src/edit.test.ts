import { describe, expect, it } from "vitest";
import * as e from "./edit";
import type { Match, Project } from "./types";

const base: Match = { id: "m", name: "", teamA: "", teamB: "", start: 0, end: 200, setStarts: [], rallies: [], courts: [] };
const withRallies = (...r: [number, number][]) => r.reduce((m, [a, b]) => e.addRally(m, a, b).match, base);
const src = (duration: number) => ({ id: "", path: "", duration, width: 0, height: 0, fpsNum: 100, fpsDen: 1, hasAudio: true, created: null });
const project = (...matches: Match[]): Project => ({ version: 1, name: "", sources: [src(60), src(40)], matches, margins: { before: 2, after: 1.5 } });

describe("rallies", () => {
  it("stay in order and never overlap", () => {
    const m = withRallies([20, 25], [5, 10]);
    expect(m.rallies.map((r) => r.serve)).toEqual([5, 20]);
    expect(() => e.addRally(m, 8, 12)).toThrow();
    expect(e.moveEdge(m, m.rallies[0].id, "dead", 50).rallies[0].dead).toBe(20);
    expect(e.moveEdge(m, m.rallies[1].id, "serve", 0).rallies[1].serve).toBe(10);
  });
  it("split then merge gives the original back", () => {
    const m = withRallies([5, 15]);
    const s = e.split(m, 9).match;
    expect(s.rallies.map((r) => [r.serve, r.dead])).toEqual([[5, 9], [9, 15]]);
    expect(e.mergeNext(s, s.rallies[0].id).rallies).toEqual(m.rallies);
  });
});

describe("sets", () => {
  it("start at the serve of the rally under the playhead and can be undone", () => {
    const m = withRallies([5, 10], [20, 25]);
    const s = e.toggleSetStart(m, 22);
    expect(s.setStarts).toEqual([20]);
    expect(e.setOf(s, 20)).toBe(2);
    expect(e.toggleSetStart(s, 22).setStarts).toEqual([]);
    expect(() => e.toggleSetStart(m, 6)).toThrow();
    expect(() => e.mergeNext(s, s.rallies[0].id)).toThrow();
  });
});

it("detected rallies replace the old ones without moving them to another set", () => {
  const m = e.toggleSetStart(withRallies([5, 10], [20, 25]), 22);
  const found = [{ ...m.rallies[0], serve: 5.1 }, { ...m.rallies[1], serve: 19.8 }];
  const r = e.useDetected(m, found);
  expect(r.rallies.map((x) => e.setOf(r, x.serve))).toEqual([1, 2]);
});

it("points out a pause long enough to hide a rally", () => {
  const m = { ...withRallies([0, 5], [20, 25], [40, 45], [60, 65], [80, 85], [100, 105], [140, 145]), };
  const wide = { ...m, end: 200 };
  expect([...e.longGaps(wide).values()]).toEqual([35]);
  // A break between sets is normal.
  expect(e.longGaps({ ...wide, setStarts: [140] }).size).toBe(0);
});

it("new detected rallies are added without touching the checked ones", () => {
  const m = withRallies([5, 10], [20, 25]);
  const found = [{ ...m.rallies[0], serve: 4.8, dead: 12 }, { ...m.rallies[1], serve: 40, dead: 45 }];
  const r = e.addDetected(m, found);
  expect(r.rallies.map((x) => [x.serve, x.dead])).toEqual([[5, 10], [20, 25], [40, 45]]);
});

it("knows which rally is on screen", () => {
  const m = withRallies([5, 10], [11, 15]);
  const at = (t: number) => e.currentRally(m, t, 2)?.serve;
  expect([2, 3.5, 7, 9.5, 10.5, 12, 16].map(at)).toEqual([undefined, 5, 5, 5, 11, 11, undefined]);
});

it("describes a result with times from the start of the match", () => {
  const m = { ...withRallies([75, 80]), name: "Match 1", start: 10 };
  const stats = { compared: 1, found: 0, missed: [75], extra: [], startError: 0, endError: 0, worstStart: 0, worstEnd: 0 };
  const text = e.describe(m, { rallies: [], maybe: [], stats, cameraMoved: [], cues: false, waiting: [], compared: [], missing: [], bothModels: true }, 1, "0");
  expect(text).toContain("Missed: 1:05.0\nNot in the list: none");
});

describe("matches", () => {
  it("cut the day without gaps", () => {
    const a = e.addMatch(project(), 0);
    const b = e.addMatch(a.project, 50).project;
    expect(b.matches.map((m) => [m.start, m.end])).toEqual([[0, 50], [50, 100]]);
  });
  it("never lose rallies", () => {
    const p = project(withRallies([40, 60]));
    expect(() => e.addMatch(p, 50)).toThrow();
    expect(() => e.moveMatchEdge(p, "m", "end", 55)).toThrow();
  });
  it("keep the court in use when the start moves", () => {
    const m = e.setCourt(base, 30, [[0, 0]]);
    expect(m.courts[0].from).toBe(0);
    expect(e.moveMatchEdge(project(m), "m", "start", 10).matches[0].courts).toEqual([{ from: 10, corners: [[0, 0]] }]);
  });
});

it("exported clips match the Rust rule", () => {
  const m = withRallies([10, 12], [14, 16]);
  expect(e.clips(m, { before: 2, after: 1.5 })).toEqual([{ start: 8, end: 17.5, set: 1 }]);
  expect(e.clips({ ...m, setStarts: [13] }, { before: 2, after: 1.5 })).toEqual([
    { start: 8, end: 13.5, set: 1 }, { start: 13.5, end: 17.5, set: 2 },
  ]);
});

it("finds the file for a time of day", () => {
  expect(e.locate(project(), 60)).toEqual({ index: 1, local: 0, offset: 60 });
  expect(e.locate(project(), 100)).toEqual({ index: 1, local: 40, offset: 60 });
  expect(e.clock(3725.55, true)).toBe("1:02:05.5");
});

it("keeps a score entered by hand when the rallies are replaced, and only on the first half of a split", () => {
  const m = withRallies([5, 15], [30, 40]);
  const s = e.setScoreBefore(m, m.rallies[0].id, [2, 1]);
  const found = [{ ...m.rallies[0], serve: 6 }, m.rallies[1]];
  expect(e.useDetected(s, found).rallies.map((r) => r.scoreBefore)).toEqual([[2, 1], null]);
  expect(e.split(s, 10).match.rallies.map((r) => r.scoreBefore ?? null)).toEqual([[2, 1], null, null]);
  expect(e.setScoreBefore(s, m.rallies[0].id, [0, 0]).rallies[0].scoreBefore).toBeNull();
});

it("points to moments when the teams were ready and nothing is marked", () => {
  const m = withRallies([10, 20], [60, 70]);
  const [a, b] = m.rallies.map((r) => r.id);
  expect(e.openMoments(m, [9, 15, 40, 58, 62, 90, 500])).toEqual(new Map([[b, [40]], ["", [90]]]));
  expect(e.openMoments(m, [2]).get(a)).toEqual([2]);
});

it("leaves rallies without a point out of the video", () => {
  const m = withRallies([10, 20], [40, 50], [70, 80]);
  const n = e.toggleNoPoint(m, m.rallies[1].id);
  expect(e.clips(n, { before: 2, after: 1 }).map((c) => c.start)).toEqual([8, 68]);
});

it("asks about doubtful rallies until there's an answer", () => {
  const found = (id: string, serve: number, dead: number) => ({ id, serve, dead, serving: "far" as const, origin: "auto" as const, confidence: 0.4, flagged: true });
  let m = e.useDetected(base, [found("a", 10, 15), found("b", 40, 45)], [found("c", 25, 27), found("d", 60, 62)]);
  expect(e.doubts(m).map((d) => d.serve)).toEqual([25, 60]);
  expect([...e.doubtsBefore(m)].map(([id, d]) => [m.rallies.find((r) => r.id === id)?.serve, d.map((x) => x.serve)])).toEqual([[40, [25]], [undefined, [60]]]);
  // Yes makes it a rally that is already checked, No makes it go away.
  const [c, d] = e.doubts(m).map((x) => x.id);
  m = e.acceptDoubt(m, c);
  expect(m.rallies.map((r) => [r.serve, r.flagged])).toEqual([[10, true], [25, false], [40, true]]);
  expect(e.doubts(e.dropDoubt(m, d))).toEqual([]);
  // A rally marked there by hand answers it too.
  expect(e.doubts(e.addRally(m, 59, 63).match)).toEqual([]);
  // Adding to a corrected list only asks about places that are still free.
  expect(e.doubts(e.addDetected({ ...m, maybe: [] }, [], [found("c", 25, 27), found("d", 60, 62)])).map((x) => x.serve)).toEqual([60]);
});

it("knows the court just before the start of the match", () => {
  const m = e.setCourt({ ...base, start: 10 }, 50, [[0, 1], [1, 1], [1, 0], [0, 0]]);
  expect(e.courtAt(m, 9.99)).toBe(m.courts[0]);
  expect(e.courtAt(base, 5)).toBeUndefined();
});
