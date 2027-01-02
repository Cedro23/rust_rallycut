// How far a match is on its way to a finished video.
import { byTeam, nearTeams } from "./board";
import { doubts } from "./edit";
import { scores } from "./score";
import type { Match, Project, Rally } from "./types";

export type Step = "court" | "rallies" | "check" | "export" | "done";
export interface State {
  /** What comes next. */
  step: Step;
  /** The same in a few words. */
  text: string;
  /** Where to look, when something has to be checked. */
  select?: string;
}
/** Everything that changes the video. Rounded, because saving can change the last digit of a time. */
export function exportKey(m: Match, p: Project): string {
  const t = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100));
  const text = JSON.stringify([
    p.margins.before, p.margins.after, !!p.scoreboard?.off, p.scoreboard?.corner ?? "", !!p.result?.off, p.result?.seconds ?? 5, t(m.cover), m.teamA, m.teamB,
    m.setStarts.map(t), m.swappedSets ?? [], t(m.tieBreakAt), t(m.endsChangeAt),
    m.rallies.map((r) => [t(r.serve), t(r.dead), r.serving, !!r.noPoint, r.how ?? null, r.scoreBefore ?? null]),
  ]);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}-${h.toString(36)}`;
}

/** The rallies that need a look, with the ones that may not be rallies at all. */
export const toCheck = (m: Match): Rally[] => [...m.rallies.filter((r) => r.flagged), ...doubts(m)].sort((a, b) => a.serve - b.serve);

export function state(m: Match, p: Project): State {
  // Exported as it is, so whatever looks odd was fine.
  if (m.exported && m.exported.key === exportKey(m, p)) return { step: "done", text: "Exported" };
  if (!m.rallies.length) return m.courts.length ? { step: "rallies", text: "Find its rallies" } : { step: "court", text: "Mark the court" };
  const flagged = toCheck(m);
  if (flagged.length) return { step: "check", text: `Check ${flagged.length} ${flagged.length === 1 ? "rally" : "rallies"}`, select: flagged[0].id };
  const list = scores(m);
  const odd = list.findIndex((s) => !s?.final);
  if (odd >= 0) return { step: "check", text: `Check the score of set ${odd + 1}`, select: list[odd]?.problem?.select };
  return { step: "export", text: m.exported ? "Changed since the export" : "Ready to export" };
}
/** The match to go on with: first what needs work, then what can be exported. */
export const nextMatch = (p: Project): Match | undefined => {
  const steps = p.matches.map((m) => state(m, p).step);
  const work = steps.findIndex((s) => s !== "export" && s !== "done");
  return p.matches[work >= 0 ? work : steps.indexOf("export")];
};

/** Points of each set, team A first. Null while they aren't certain. */
export function results(m: Match): ([number, number] | null)[] {
  if (!m.rallies.length) return [];
  const near = nearTeams(m);
  return scores(m).map((s, i) => (s?.final ? byTeam(s.points, near[i]) : null));
}
