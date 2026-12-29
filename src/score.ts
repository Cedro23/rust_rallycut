// Works out the score from who serves: whoever serves next won the point.
// It is a check on the list of rallies. A set that ends on an impossible score
// has a rally missing, one too many, or a wrong serving side.
import { setOf } from "./edit";
import type { Match, Rally, Side } from "./types";

export type Points = [near: number, far: number];
export interface SetScore {
  /** Points for the side that was near and far when the set began. */
  points: Points;
  /** The points make a possible final score. */
  final: boolean;
  /** Score after each rally, as far as it is certain. */
  after: Map<string, Points>;
  problem: null | { text: string; select?: string; newSetAt?: number };
}

const other = (s: Side): Side => (s === "near" ? "far" : "near");
const add = ([n, f]: Points, w: Side): Points => (w === "near" ? [n + 1, f] : [n, f + 1]);
export const show = ([n, f]: Points) => `${n}–${f}`;

export function isFinal([n, f]: Points, target: number) {
  const [high, low] = [Math.max(n, f), Math.min(n, f)];
  return (high === target && high - low >= 2) || (high > target && high - low === 2);
}

/** The one way to fill in the unknown points that gives a possible final score, if there is just one. */
function complete(winners: (Side | null)[], start: Points, target: number): { points: Points; fill: Side | null } | null {
  let known = start;
  for (const w of winners) if (w) known = add(known, w);
  const unknown = winners.filter((w) => !w).length;
  const last = winners[winners.length - 1];
  const options: { points: Points; fill: Side | null }[] = [];
  for (let k = 0; k <= unknown; k++) {
    const points: Points = [known[0] + k, known[1] + unknown - k];
    const winner: Side = points[0] > points[1] ? "near" : "far";
    // The team that wins the set also wins its last point.
    const could = last ? last === winner : winner === "near" ? k > 0 : k < unknown;
    if (could && isFinal(points, target)) options.push({ points, fill: k === unknown ? "near" : k === 0 ? "far" : null });
  }
  return options.length === 1 ? options[0] : null;
}

function scoreSet(rallies: Rally[], index: number, start: Points): SetScore {
  const scored = rallies.filter((r) => !r.noPoint);
  const winners = scored.map((r) => rallies[rallies.indexOf(r) + 1]?.serving ?? null);
  const readings: { winners: (Side | null)[]; target: number }[] = [{ winners, target: index === 4 ? 15 : 25 }];
  if (index >= 2) {
    // A deciding set goes to 15, and the teams change sides when one reaches 8.
    if (index !== 4) readings.push({ winners, target: 15 });
    winners.forEach((_, i) => {
      const flipped = winners.map((w, k) => (w && k >= i ? other(w) : w));
      if (flipped.slice(0, i + 1).includes(null)) return;
      const at = (n: number) => Math.max(...flipped.slice(0, n).reduce((p, w) => add(p, w!), start));
      if (at(i) === 7 && at(i + 1) === 8) readings.push({ winners: flipped, target: 15 });
    });
  }
  let found: ReturnType<typeof complete> = null;
  let used = readings[0];
  for (const r of readings) {
    found = complete(r.winners, start, r.target);
    if (found) { used = r; break; }
  }

  const after = new Map<string, Points>();
  let points = start;
  let wonAt = -1;
  let certain = true;
  used.winners.forEach((w, i) => {
    const winner = w ?? found?.fill ?? null;
    if (!winner) certain = false;
    if (!certain) return;
    points = add(points, winner!);
    after.set(scored[i].id, points);
    if (wonAt < 0 && i < scored.length - 1 && isFinal(points, used.target)) wonAt = i;
  });
  if (found) return { points: found.points, final: true, after, problem: null };

  let known = start;
  for (const w of used.winners) if (w) known = add(known, w);
  const missing = scored.find((_, i) => !used.winners[i] && i < scored.length - 1);
  const unknown = used.winners.filter((w) => !w).length;
  const short = used.target - Math.max(...known) - unknown;
  let problem: SetScore["problem"];
  if (wonAt >= 0 && index < 2) {
    // The first serve of a new set doesn't tell who won the last point, so the
    // set may have ended earlier: take the longest break after a possible end.
    let best = { i: wonAt, points: after.get(scored[wonAt].id)!, pause: 0 };
    for (let i = 0; i < scored.length - 1; i++) {
      const end = complete([...used.winners.slice(0, i), null], start, used.target);
      const pause = scored[i + 1].serve - scored[i].dead;
      if (end && pause > best.pause) best = { i, points: end.points, pause };
    }
    const next = rallies[rallies.indexOf(scored[best.i]) + 1];
    problem = { text: `This looks like more than one set. It could end at ${show(best.points)} (near–far), after rally ${rallies.indexOf(next)}.`, newSetAt: next.serve };
  } else if (missing) {
    const next = rallies[rallies.indexOf(missing) + 1];
    problem = { text: "Some serving sides are missing, so the score can't be worked out.", select: next.id };
  } else if (index < 2 && short > 0) {
    problem = { text: `Stops at ${show(known)} (near–far) before the last rally, so ${short === 1 ? "a point is" : `at least ${short} points are`} missing.${rallies[0].scoreBefore ? "" : " If the start of the set wasn't filmed, set the score on its first rally."}` };
  } else {
    problem = { text: `${show(known)} (near–far) before the last rally can't end a set. A rally is missing or extra, or a serving side is wrong.` };
  }
  return { points: known, final: false, after, problem };
}

/** One entry per set; null for a set without rallies. */
export function scores(m: Match): (SetScore | null)[] {
  const sets = Array.from({ length: m.setStarts.length + 1 }, (_, i) => m.rallies.filter((r) => setOf(m, r.serve) === i + 1));
  const list = sets.map((rallies, i) => (rallies.length ? scoreSet(rallies, i, rallies[0].scoreBefore ?? [0, 0]) : null));
  // The team that received first in set 1 serves first in set 2, and the teams have changed sides.
  const [a, b] = [sets[0]?.[0]?.serving, sets[1]?.[0]?.serving];
  if (a && b && a !== b && !sets[0][0].scoreBefore && !sets[1][0].scoreBefore && list[1] && !list[1].problem) {
    list[1].problem = { text: `Sets 1 and 2 should start with a serve from the same side. The first rally of one of them may be missing.` };
  }
  return list;
}
