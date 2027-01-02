// Every change to a match, as plain functions. They throw a message that is
// shown to the user when a change makes no sense.
import { scores, show } from "./score";
import type { Court, Compared, Detected, Margins, Match, Project, Rally, Side } from "./types";

export const MIN_RALLY = 0.2;
export const newId = () => crypto.randomUUID().slice(0, 8);
export const dayLength = (p: Project) => p.sources.reduce((n, s) => n + s.duration, 0);

const byServe = (a: Rally, b: Rally) => a.serve - b.serve;
const patch = (m: Match, id: string, change: Partial<Rally>): Match => ({
  ...m,
  rallies: m.rallies.map((r) => (r.id === id ? { ...r, ...change } : r)),
});
const get = (m: Match, id: string) => {
  const i = m.rallies.findIndex((r) => r.id === id);
  if (i < 0) throw new Error("Select a rally first.");
  return { r: m.rallies[i], prev: m.rallies[i - 1], next: m.rallies[i + 1] };
};

export const rallyAt = (m: Match, t: number) => m.rallies.find((r) => t >= r.serve && t < r.dead);
/** The rally being played, or about to be: its lead-in counts, unless the one before is still going. */
export const currentRally = (m: Match, t: number, before: number) =>
  rallyAt(m, t) ?? m.rallies.find((r) => t >= r.serve - before && t < r.serve);
export const setOf = (m: Match, t: number) => 1 + m.setStarts.filter((s) => s <= t + 1e-6).length;

export function addRally(m: Match, serve: number, dead: number): { match: Match; id: string } {
  if (dead - serve < MIN_RALLY) throw new Error("The ball must be dead after the serve.");
  if (serve < m.start || dead > m.end) throw new Error("That's outside this match.");
  if (m.rallies.some((r) => serve < r.dead && dead > r.serve)) throw new Error("There's already a rally there.");
  const id = newId();
  const rally: Rally = { id, serve, dead, serving: null, origin: "manual", confidence: null, flagged: false };
  return { match: { ...m, rallies: [...m.rallies, rally].sort(byServe) }, id };
}

/** Moves one edge, stopping at the neighbouring rallies and the match limits. */
export function moveEdge(m: Match, id: string, edge: "serve" | "dead", t: number): Match {
  const { r, prev, next } = get(m, id);
  const [lo, hi] =
    edge === "serve" ? [prev?.dead ?? m.start, r.dead - MIN_RALLY] : [r.serve + MIN_RALLY, next?.serve ?? m.end];
  return patch(m, id, { [edge]: Math.min(hi, Math.max(lo, t)) });
}

export const removeRally = (m: Match, id: string): Match => ({ ...m, rallies: m.rallies.filter((r) => r.id !== id) });

export function split(m: Match, t: number): { match: Match; id: string } {
  const r = rallyAt(m, t);
  if (!r || t - r.serve < MIN_RALLY || r.dead - t < MIN_RALLY) throw new Error("Put the playhead inside a rally to split it.");
  const second: Rally = { ...r, id: newId(), serve: t, serving: null, scoreBefore: null, how: null };
  const first = patch(m, r.id, { dead: t });
  return { match: { ...first, rallies: [...first.rallies, second].sort(byServe) }, id: second.id };
}

export function mergeNext(m: Match, id: string): Match {
  const { r, next } = get(m, id);
  if (!next) throw new Error("There's no rally after this one.");
  if (setOf(m, r.serve) !== setOf(m, next.serve)) throw new Error("The next rally is in another set.");
  return patch(removeRally(m, next.id), id, { dead: next.dead, flagged: r.flagged || next.flagged });
}

export const toggleFlag = (m: Match, id: string) => patch(m, id, { flagged: !get(m, id).r.flagged });
export function cycleServing(m: Match, id: string): Match {
  const order: (Side | null)[] = [null, "near", "far"];
  return patch(m, id, { serving: order[(order.indexOf(get(m, id).r.serving) + 1) % 3] });
}

export const setScoreBefore = (m: Match, id: string, score: [number, number]) => patch(m, id, { scoreBefore: score[0] || score[1] ? score : null });
/** Puts the teams on the other ends in one set. */
export const swapEnds = (m: Match, set: number): Match => {
  const now = m.swappedSets ?? [];
  return { ...m, swappedSets: now.includes(set) ? now.filter((n) => n !== set) : [...now, set] };
};
/** When the teams changed ends in the deciding set: a time, 0 for not at all, or null to work it out. */
/** Marks the set of a rally as the tie-break: a time in it, 0 for no tie-break, or null to work it out. */
export const setTieBreak = (m: Match, at: number | null): Match => ({ ...m, tieBreakAt: at, endsChangeAt: null });
export const setEndsChange = (m: Match, at: number | null): Match => ({ ...m, endsChangeAt: at });
export const toggleNoPoint = (m: Match, id: string) => patch(m, id, { noPoint: !get(m, id).r.noPoint });

const meets = (a: Rally, b: Rally) => a.serve < b.dead && a.dead > b.serve;
/** What may be a rally and still needs an answer. */
export const doubts = (m: Match): Rally[] => (m.maybe ?? []).filter((d) => d.serve >= m.start && d.dead <= m.end && !m.rallies.some((r) => meets(r, d)));
const fresh = (rallies: Rally[]) => rallies.map((r) => ({ ...r, id: newId() }));
/** It was a rally after all. */
export function acceptDoubt(m: Match, id: string): Match {
  const d = doubts(m).find((x) => x.id === id);
  if (!d) throw new Error("There's already a rally there.");
  return { ...dropDoubt(m, id), rallies: [...m.rallies, { ...d, flagged: false }].sort(byServe) };
}
export const dropDoubt = (m: Match, id: string): Match => ({ ...m, maybe: (m.maybe ?? []).filter((d) => d.id !== id) });
/** The doubtful ones by the rally they come before ("" at the end). */
export function doubtsBefore(m: Match): Map<string, Rally[]> {
  const out = new Map<string, Rally[]>();
  for (const d of doubts(m)) {
    const next = m.rallies.find((r) => r.serve > d.serve)?.id ?? "";
    out.set(next, [...(out.get(next) ?? []), d]);
  }
  return out;
}

/** Swaps in detected rallies. Set starts follow the nearest new serve, so sets stay where they were. */
export function useDetected(m: Match, rallies: Rally[], maybe: Rally[] = []): Match {
  // What was entered by hand stays with its rally.
  const list = rallies.map((r) => ({ ...r, id: newId(), scoreBefore: m.rallies.find((x) => x.scoreBefore && r.serve < x.dead && r.dead > x.serve)?.scoreBefore ?? null , how: m.rallies.find((x) => x.how && r.serve < x.dead && r.dead > x.serve)?.how ?? null })).sort(byServe);
  const snap = (t: number) => {
    const near = [...list].sort((a, b) => Math.abs(a.serve - t) - Math.abs(b.serve - t))[0];
    return near && Math.abs(near.serve - t) < 5 ? near.serve : t;
  };
  return { ...m, rallies: list, maybe: fresh(maybe), ...(m.tieBreakAt && { tieBreakAt: snap(m.tieBreakAt) }), ...(m.endsChangeAt && { endsChangeAt: snap(m.endsChangeAt) }), setStarts: [...new Set(m.setStarts.map(snap))].sort((a, b) => a - b) };
}

/** Detected rallies in places where the match has none yet. */
export const newOnly = (m: Match, rallies: Rally[]) => rallies.filter((r) => !m.rallies.some((x) => meets(r, x)));

/** Adds those without touching what is already there. */
export const addDetected = (m: Match, rallies: Rally[], maybe: Rally[] = []): Match => ({
  ...m,
  rallies: [...m.rallies, ...fresh(newOnly(m, rallies))].sort(byServe),
  maybe: fresh(newOnly(m, maybe)),
});

/** Starts a new set at a time, or removes that set start if it is already there. */
export function toggleSetStart(m: Match, t: number): Match {
  const at = rallyAt(m, t)?.serve ?? t;
  const same = m.setStarts.find((s) => Math.abs(s - at) < 0.01);
  if (same !== undefined) return { ...m, setStarts: m.setStarts.filter((s) => s !== same) };
  if (!m.rallies.some((r) => r.serve < at)) throw new Error("Set 1 starts with the match. Mark its rallies first.");
  const starts = [...m.setStarts, at].sort((a, b) => a - b);
  return { ...m, setStarts: starts };
}

export function setCourt(m: Match, from: number, corners: Court["corners"]): Match {
  const at = m.courts.length === 0 ? m.start : from;
  const active = courtAt(m, from);
  // Adjusting right where a setup begins replaces it instead of adding another.
  const keep = m.courts.filter((c) => !(active && c === active && Math.abs(c.from - at) < 1));
  return { ...m, courts: [...keep, { from: at, corners }].sort((a, b) => a.from - b.from) };
}
/** The first one also counts before it: a video can stop on a picture just before the start. */
export const courtAt = (m: Match, t: number): Court | undefined => m.courts.findLast((c) => c.from <= t + 1e-6) ?? m.courts[0];

/** New match from `t` to the next one, shortening the match it was in. */
export function addMatch(p: Project, t: number): { project: Project; id: string } {
  const around = p.matches.find((m) => t >= m.start && t < m.end);
  if (around && t - around.start < 1) throw new Error("A match already starts here.");
  if (around?.rallies.some((r) => r.dead > t)) throw new Error("There are rallies of the current match after this point.");
  const next = p.matches.filter((m) => m.start > t).sort((a, b) => a.start - b.start)[0];
  const id = newId();
  const match: Match = {
    id, name: `Match ${p.matches.length + 1}`, teamA: "", teamB: "",
    start: t, end: next?.start ?? dayLength(p), setStarts: [], rallies: [], courts: [],
  };
  const others = p.matches.map((m) =>
    m === around ? { ...m, end: t, setStarts: m.setStarts.filter((s) => s < t), courts: m.courts.filter((c) => c.from < t) } : m,
  );
  return { project: { ...p, matches: [...others, match].sort((a, b) => a.start - b.start) }, id };
}

export function moveMatchEdge(p: Project, id: string, edge: "start" | "end", t: number): Project {
  const m = p.matches.find((x) => x.id === id)!;
  const n = { ...m, [edge]: t };
  if (n.end - n.start < 1) throw new Error("A match must end after it starts.");
  if (m.rallies.some((r) => r.serve < n.start || r.dead > n.end)) throw new Error("That would leave some rallies outside the match.");
  if (p.matches.some((x) => x.id !== id && x.start < n.end && x.end > n.start)) throw new Error("That would overlap another match.");
  // Whatever described the removed part goes, but the court in use at the new start stays.
  const court = courtAt(m, n.start);
  n.setStarts = m.setStarts.filter((s) => s > n.start && s < n.end);
  n.courts = m.courts
    .filter((c) => c === court || (c.from > n.start && c.from < n.end))
    .map((c, i) => (i === 0 ? { ...c, from: n.start } : c));
  return { ...p, matches: p.matches.map((x) => (x.id === id ? n : x)) };
}

/** Unusually long pauses inside a set, where a rally may have been missed: the next rally's id -> seconds. */
export function longGaps(m: Match): Map<string, number> {
  const gaps = m.rallies.slice(1).map((r, i) => ({ id: r.id, gap: r.serve - m.rallies[i].dead, same: setOf(m, r.serve) === setOf(m, m.rallies[i].serve) }))
    .filter((g) => g.same);
  if (gaps.length < 5) return new Map();
  const typical = gaps.map((g) => g.gap).sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  return new Map(gaps.filter((g) => g.gap > Math.max(22, 1.4 * typical)).map((g) => [g.id, g.gap]));
}

/** Moments the teams were ready and nothing has been marked, by the rally they come before ("" at the end). */
export function openMoments(m: Match, waiting: number[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const t of waiting) {
    if (t < m.start || t > m.end || [...m.rallies, ...doubts(m)].some((r) => r.serve - 4 < t && t < r.dead + 2)) continue;
    const next = m.rallies.find((r) => r.serve > t)?.id ?? "";
    out.set(next, [...(out.get(next) ?? []), t]);
  }
  return out;
}

/** The detection result in words, to paste or save. Times count from the start of the match. */
export function describe(m: Match, d: Detected, threshold: number, version: string, joined?: Detected | null, models: Compared[] = []): string {
  const at = (t: number) => clock(t - m.start, true);
  const list = (v: number[]) => (v.length ? v.map(at).join(", ") : "none");
  const s = d.stats;
  const lines = [
    `RallyCut ${version}, ${m.name} (${clock(m.end - m.start)} long)`,
    `Rallies found: ${d.rallies.length}, of which ${d.rallies.filter((r) => r.flagged).length} flagged for checking`,
    `Too doubtful, left as a question: ${list(d.maybe.map((r) => r.serve))}`,
    `Threshold: ${threshold.toFixed(2)}`,
  ];
  if (s) {
    lines.push(
      `Compared with ${s.compared} rallies in the match: found ${s.found}`,
      `Missed: ${list(s.missed)}`,
      `Not in the list: ${list(s.extra)}`,
      `Start off by: ${s.startError.toFixed(2)} s typical, ${s.worstStart.toFixed(1)} s at worst`,
      `End off by: ${s.endError.toFixed(2)} s typical, ${s.worstEnd.toFixed(1)} s at worst`,
    );
  }
  lines.push(`Score from the serves: ${scores(m).map((x) => (x ? `${show(x.points)}${x.final ? "" : " (not a final score)"}` : "no rallies")).join(", ")}`);
  lines.push(d.cues ? `Players and whistles: used. Teams ready without a rally: ${list(d.waiting)}` : "Players and whistles: not searched");
  lines.push(`Sets start at: ${list([m.start, ...m.setStarts])}`, `Camera moved around: ${list(d.cameraMoved)}`);
  for (const c of [...(joined?.compared ?? []), ...models]) {
    lines.push(`${c.name}: ${c.rallies} rallies${c.stats ? `, found ${c.stats.found} of ${c.stats.compared}, ${c.stats.extra.length} not in the list, start off by ${c.stats.startError.toFixed(2)} s, end by ${c.stats.endError.toFixed(2)} s` : ""}`);
  }
  for (const [name, why] of joined?.missing ?? []) lines.push(`${name}: ${why}`);
  return lines.join("\n");
}

/** What the exported video keeps. Same rule as Match::clips in project.rs. */
export function clips(m: Match, g: Margins, noPoint = false): { start: number; end: number; set: number }[] {
  const out: { start: number; end: number; set: number }[] = [];
  for (const r of m.rallies.filter((r) => noPoint || !r.noPoint)) {
    let start = Math.max(r.serve - g.before, m.start);
    const end = Math.min(r.dead + g.after, m.end);
    const set = setOf(m, r.serve);
    const prev = out.at(-1);
    if (prev && start <= prev.end) {
      if (prev.set === set) {
        prev.end = Math.max(prev.end, end);
        continue;
      }
      start = prev.end;
    }
    if (end > start) out.push({ start, end, set });
  }
  return out;
}

/** Day time -> file and time inside it. */
export function locate(p: Project, t: number): { index: number; local: number; offset: number } {
  let offset = 0;
  for (let i = 0; i < p.sources.length; i++) {
    const d = p.sources[i].duration;
    if (t < offset + d || i === p.sources.length - 1) return { index: i, local: Math.min(Math.max(t - offset, 0), d), offset };
    offset += d;
  }
  return { index: -1, local: 0, offset: 0 };
}

export function clock(t: number, tenths = false): string {
  const v = Math.floor(Math.max(0, t) * 10 + 1e-6);
  const s = Math.floor(v / 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ""}${h ? pad(Math.floor(s / 60) % 60) : Math.floor(s / 60)}:${pad(s % 60)}${tenths ? `.${v % 10}` : ""}`;
}
