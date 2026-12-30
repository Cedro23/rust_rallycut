// What a match still needs before its video can be made.
import { byTeam, nearTeams } from "./board";
import { scores } from "./score";
import type { Match } from "./types";

export interface State {
  ready: boolean;
  /** The next step, in a few words. */
  text: string;
}
export function state(m: Match): State {
  if (!m.rallies.length) return { ready: false, text: m.courts.length ? "Find its rallies" : "Mark the court" };
  const flagged = m.rallies.filter((r) => r.flagged).length;
  if (flagged) return { ready: false, text: `${flagged} ${flagged === 1 ? "rally" : "rallies"} to check` };
  const odd = scores(m).findIndex((s) => !s?.final);
  if (odd >= 0) return { ready: false, text: `Check the score of set ${odd + 1}` };
  return { ready: true, text: "Ready to export" };
}

/** Points of each set, team A first. Null while they aren't certain. */
export function results(m: Match): ([number, number] | null)[] {
  if (!m.rallies.length) return [];
  const near = nearTeams(m);
  return scores(m).map((s, i) => (s?.final ? byTeam(s.points, near[i]) : null));
}
