import { expect, test } from "vitest";
import * as v from "./views";
import type { Match, Project, Source } from "./types";

const file = (id: string, duration: number): Source => ({ id, path: id, duration, width: 1920, height: 1080, fpsNum: 60, fpsDen: 1, hasAudio: true, created: null });
const match: Match = { id: "m", name: "", teamA: "", teamB: "", start: 90, end: 180, setStarts: [], rallies: [], courts: [] };
const base: Project = { version: 1, name: "", sources: [file("a", 100), file("b", 100)], matches: [match], margins: { before: 1, after: 1 } };
const { project, view } = v.addView(base, [file("x", 60), file("y", 60)]);

test("an extra camera is found across the main files", () => {
  const p = v.setLinks(project, view.id, [{ main: "a", extra: "x", at: 70, drift: 0 }, { main: "b", extra: "x", at: -30, drift: 0 }, { main: "b", extra: "y", at: 40, drift: 0.001 }]);
  const at = (t: number) => { const f = v.viewAt(p, p.views![0], t); return f && [f.source.id, +f.local.toFixed(3)]; };
  expect(at(50)).toBeNull();
  expect(at(80)).toEqual(["x", 10]);
  expect(at(110)).toEqual(["x", 40]);
  expect(at(135)).toBeNull();
  expect(at(150)).toEqual(["y", 9.99]);
  expect(v.films(p, p.views![0], match)).toBe(true);
});

test("lining up by hand", () => {
  let p = v.setLinks(project, view.id, v.guessLinks(project, view), true);
  expect(v.viewAt(p, p.views![0], 110)).toMatchObject({ source: { id: "y" }, local: 50 });
  // The serve is at 20 s in file x, and at 45 s of the day.
  p = v.pin(p, { view: view.id, source: "x", local: 20 }, 45);
  expect(v.viewAt(p, p.views![0], 45)!.local).toBeCloseTo(20);
  p = v.nudge(p, view.id, 0.5);
  expect(v.viewAt(p, p.views![0], 45)!.local).toBeCloseTo(20.5);
});

test("each camera has its own court, and takes it along when removed", () => {
  const corners: [number, number][] = [[0, 1], [1, 1], [0.6, 0.4], [0.4, 0.4]];
  const m = v.setViewCourt(match, view.id, 120, corners);
  expect(m.courts).toEqual([]);
  expect(v.viewCourtAt(m, view.id, 91)?.corners).toEqual(corners);
  expect(v.removeView({ ...project, matches: [m] }, view.id)).toMatchObject({ views: [], matches: [{ viewCourts: {} }] });
});
