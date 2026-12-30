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
  /** The rally before which the teams changed ends, in a deciding set. */
  changed: string | null;
  /** Read as a tie-break to 15. */
  tieBreak: boolean;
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

/** Points at which the teams change ends in a deciding set. */
const CHANGE = 8;
/** More rallies than this is no set to 15, even with some that the search made up. */
const LONG = 40;

interface Reading {
  winners: (Side | null)[];
  target: number;
  /** First rally after the teams changed ends. */
  changed: Rally | null;
}

/** Ways to read a deciding set: the teams change ends when one of them reaches 8, but from
    the serves alone it isn't always clear when that was. The longest break comes first. */
function changes(rallies: Rally[], scored: Rally[], winners: (Side | null)[], start: Points): Reading[] {
  const out: (Reading & { pause: number })[] = [];
  const top = (list: (Side | null)[]) => Math.max(...list.reduce<Points>((p, w) => (w ? add(p, w) : p), start));
  winners.forEach((w, i) => {
    const next = rallies[rallies.indexOf(scored[i]) + 1];
    // Whoever serves next won this point, and serves from the other end now.
    if (!w || !next || winners.slice(0, i).includes(null) || top(winners.slice(0, i)) !== CHANGE - 1) return;
    const flipped = winners.map((x, k) => (x && k >= i ? other(x) : x));
    if (top(flipped.slice(0, i + 1)) === CHANGE) out.push({ winners: flipped, target: 15, changed: next, pause: next.serve - scored[i].dead });
  });
  return out.sort((x, y) => y.pause - x.pause);
}

/** With a rally or a serving side missing or wrong, counting to 8 finds the wrong place. The
    change still comes after 8 to 15 points, most likely at the longest break. */
function longestBreak(rallies: Rally[], scored: Rally[], winners: (Side | null)[], start: Points): Reading | null {
  if (Math.max(...start) >= CHANGE) return null;
  const played = start[0] + start[1];
  const breaks = scored.slice(0, -1).map((r, i) => ({ i, next: rallies[rallies.indexOf(r) + 1] })).map((b) => ({ ...b, pause: b.next.serve - scored[b.i].dead }))
    .filter(({ i }) => i + 1 + played >= CHANGE - 1 && i + 1 + played <= 2 * CHANGE);
  if (scored.length + played < 12 || !breaks.length) return null;
  const { i, next } = breaks.reduce((a, b) => (b.pause > a.pause ? b : a));
  return { winners: winners.map((x, k) => (x && k >= i ? other(x) : x)), target: 15, changed: next };
}

/** `deciding`: this set is a tie-break to 15. Null if that isn't known. `changeAt`: when the
    teams changed ends, set by hand. 0 if they didn't. */
function scoreSet(rallies: Rally[], index: number, start: Points, deciding: boolean | null, changeAt: number | null, inSet: boolean): SetScore {
  const scored = rallies.filter((r) => !r.noPoint);
  const winners = scored.map((r) => rallies[rallies.indexOf(r) + 1]?.serving ?? null);
  const normal: Reading = { winners, target: 25, changed: null };
  const unchanged: Reading = { winners, target: 15, changed: null };
  let readings = [normal];
  let likely: Reading | null = null;
  const byHand = changeAt ? rallies.slice(1).reduce<Rally | undefined>((a, r) => (a && Math.abs(a.serve - changeAt) <= Math.abs(r.serve - changeAt) ? a : r), undefined) : undefined;
  if (byHand && inSet) {
    const from = rallies.indexOf(byHand);
    readings = [{ winners: winners.map((w, i) => (w && rallies.indexOf(scored[i]) + 1 >= from ? other(w) : w)), target: 15, changed: byHand }];
  } else if (deciding !== false) {
    let found = changeAt === 0 ? [] : changes(rallies, scored, winners, start);
    // Too short to be finished, and nobody has to have reached 8 yet.
    const early = scored.length < 12 && Math.max(...winners.reduce<Points>((p, w) => (w ? add(p, w) : p), start)) < CHANGE;
    if (deciding && !early && changeAt !== 0) likely = longestBreak(rallies, scored, winners, start);
    // Walking to the other end takes time. A normal break isn't it when there's a clearly longer one.
    const breaks = scored.slice(0, -1).map((r, i) => scored[i + 1].serve - r.dead).sort((a, b) => a - b);
    const usual = breaks[breaks.length >> 1] ?? 0;
    const pause = (r: Reading) => { const k = rallies.indexOf(r.changed!); return rallies[k].serve - rallies[k - 1].dead; };
    const clear = !!likely && pause(likely) > usual + 10;
    if (clear) found = found.filter((r) => pause(r) > usual + 5);
    if (likely && !found.length) found = [likely];
    readings = deciding ? (early ? [unchanged] : clear ? found : [...found, unchanged]) : [normal, ...found, unchanged];
  }
  let found: ReturnType<typeof complete> = null;
  let used = likely ?? readings[0];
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
  const changed = used.changed?.id ?? null;
  const tieBreak = used.target === 15;
  const ended = "(near–far" + (changed ? " as the set began)" : ")");
  if (found) return { points: found.points, final: true, after, problem: null, changed, tieBreak };

  let known = start;
  for (const w of used.winners) if (w) known = add(known, w);
  const missing = scored.find((_, i) => !used.winners[i] && i < scored.length - 1);
  const unknown = used.winners.filter((w) => !w).length;
  const short = used.target - Math.max(...known) - unknown;
  let problem: SetScore["problem"];
  const sure = index < 2 || used.target === 15;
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
  } else if (sure && short > 0) {
    problem = { text: `Stops at ${show(known)} ${ended} before the last rally, so ${short === 1 ? "a point is" : `at least ${short} points are`} missing.${rallies[0].scoreBefore ? "" : " If the start of the set wasn't filmed, set the score on its first rally."}` };
  } else {
    problem = { text: `${show(known)} ${ended} before the last rally can't end a set. A rally is missing or extra, or a serving side is wrong.` };
  }
  return { points: known, final: false, after, problem, changed, tieBreak };
}

/** One entry per set; null for a set without rallies. */
export function scores(m: Match): (SetScore | null)[] {
  const sets = Array.from({ length: m.setStarts.length + 1 }, (_, i) => m.rallies.filter((r) => setOf(m, r.serve) === i + 1));
  const list: (SetScore | null)[] = [];
  // Sets won, for the team that was near and the one that was far in set 1.
  const won: Points = [0, 0];
  let known = true;
  sets.forEach((rallies, i) => {
    // Set by hand, or else set 5, or a short set 3 unless one team is known to have won both before.
    const byHand = m.tieBreakAt == null ? null : m.tieBreakAt > 0 && setOf(m, m.tieBreakAt) === i + 1;
    const third = i === 2 && i === sets.length - 1;
    const auto = i === 4 || (third && rallies.length <= LONG && !(known && won[0] !== won[1])) || (i < 2 || i === 3 ? false : null);
    const deciding = byHand ?? auto;
    const s = rallies.length ? scoreSet(rallies, i, rallies[0].scoreBefore ?? [0, 0], deciding, m.endsChangeAt ?? null, !!m.endsChangeAt && setOf(m, m.endsChangeAt) === i + 1) : null;
    list.push(s);
    if (!s?.final) known = false;
    else won[(Number(s.points[1] > s.points[0]) + i + Number(!!m.swappedSets?.includes(1)) + Number(!!m.swappedSets?.includes(i + 1))) % 2]++;
  });
  // The team that received first in set 1 serves first in set 2, and the teams have changed sides.
  const [a, b] = [sets[0]?.[0]?.serving, sets[1]?.[0]?.serving];
  if (a && b && a !== b && !sets[0][0].scoreBefore && !sets[1][0].scoreBefore && list[1] && !list[1].tieBreak && !list[1].problem) {
    list[1].problem = { text: `Sets 1 and 2 should start with a serve from the same side. The first rally of one of them may be missing.` };
  }
  return list;
}
