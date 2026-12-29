// How a rally was won: what you confirmed, and what the app suggests.
import { setOf } from "./edit";
import { scores } from "./score";
import type { How, Match, Rally, Side } from "./types";

export const HOW: Record<How, { name: string; hint: string }> = {
  ace: { name: "Ace", hint: "The serve wasn't returned" },
  serveError: { name: "Serving error", hint: "The serve went out or into the net" },
  attack: { name: "Attack", hint: "Won by an attack or a tip" },
  block: { name: "Block", hint: "Won by a block" },
  error: { name: "Error", hint: "The other team hit it out or into the net, or made a fault" },
};
/** What can have happened, depending on who won the point. */
export const choices = (won: "server" | "receiver"): How[] => [won === "server" ? "ace" : "serveError", "attack", "block", "error"];

/** Lost by the serving team within this many seconds: the serve didn't make it. In the first four
    matches almost nothing was between 3.5 and 4 seconds, so this is a clear border. */
const SERVE_ERROR = 3.75;
/** Won by the serving team this fast: most likely an ace. This border isn't as clear. */
const ACE = 3.5;

export interface Ending {
  won: "server" | "receiver";
  /** Confirmed, and possible for this winner. */
  how: How | null;
  /** Only while nothing is confirmed. */
  suggested: How | null;
}

/** How every rally with a known winner ended. */
export function endings(m: Match): Map<string, Ending> {
  const out = new Map<string, Ending>();
  scores(m).forEach((s, i) => {
    const rallies = m.rallies.filter((r) => setOf(m, r.serve) === i + 1);
    let before = rallies[0]?.scoreBefore ?? [0, 0];
    rallies.forEach((r: Rally, k) => {
      if (r.noPoint) return;
      const after = s?.after.get(r.id);
      // Without a certain score, whoever serves next won the point.
      const first = rallies[0].serving;
      const winner: Side | null = rallies[k + 1]?.serving ?? (after && first ? (after[0] > before[0] ? "near" : "far") : null);
      if (after) before = after;
      if (!winner || !r.serving) return;
      const won = winner === r.serving ? "server" : "receiver";
      const how = r.how && choices(won).includes(r.how) ? r.how : null;
      const length = r.dead - r.serve;
      const suggested = how ? null : won === "receiver" && length < SERVE_ERROR ? "serveError" : won === "server" && length < ACE ? "ace" : null;
      out.set(r.id, { won, how, suggested });
    });
  });
  return out;
}

/** Confirms suggestions, of one rally or of all. */
export function confirm(m: Match, id?: string): Match {
  const all = endings(m);
  return { ...m, rallies: m.rallies.map((r) => ((!id || r.id === id) && all.get(r.id)?.suggested ? { ...r, how: all.get(r.id)!.suggested } : r)) };
}
export const setHow = (m: Match, id: string, how: How | null): Match => ({ ...m, rallies: m.rallies.map((r) => (r.id === id ? { ...r, how } : r)) });
