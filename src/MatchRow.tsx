import { names } from "./board";
import { clock } from "./edit";
import { Icon } from "./Icons";
import { results, state } from "./state";
import type { Match, Project } from "./types";

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The whole match at a glance: every rally where it was played, and where the sets begin. */
export function Pattern({ match }: { match: Pick<Match, "start" | "end" | "rallies" | "setStarts"> }) {
  const x = (t: number) => ((t - match.start) / (match.end - match.start)) * 1000;
  return (
    <svg className="pattern" viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">
      {match.rallies.map((r) => <rect key={r.id} className={r.flagged ? "flagged" : ""} x={x(r.serve)} width={Math.max(1.5, x(r.dead) - x(r.serve))} y={1} height={8} />)}
      {match.setStarts.map((t) => <rect key={t} className="set-start" x={x(t) - 1} width={2} y={0} height={10} />)}
    </svg>
  );
}

/** A match with its result, its rallies and what comes next. */
export function MatchRow({ project, match, onOpen }: { project: Project; match: Match; onOpen: () => void }) {
  const s = state(match, project);
  const sets = results(match);
  const teams = names(match);
  const won = [0, 1].map((t) => sets.filter((p) => p && p[t] > p[1 - t]).length);
  return (
    <button className="match-row" onClick={onOpen}>
      <span className="match-name"><strong>{match.name || "Unnamed match"}</strong><small>{match.rallies.length ? `${count(match.rallies.length, "rally", "rallies")} in ${clock(match.end - match.start)}` : clock(match.end - match.start)}</small></span>
      {sets.some(Boolean) ? (
        <span className="sets">
          {teams.map((name, t) => (
            <span key={t} className={won[t] > won[1 - t] ? "won" : ""}>
              <i>{name}</i>
              {sets.map((p, i) => <b key={i} className={p && p[t] > p[1 - t] ? "won" : ""}>{p ? p[t] : "?"}</b>)}
            </span>
          ))}
        </span>
      ) : <span className="no-sets" />}
      {match.rallies.length > 0 ? <Pattern match={match} /> : <span className="pattern none" />}
      <span className={`state${s.step === "done" ? " finished-video" : ""}`}><Icon name={s.step === "done" ? "check" : s.step === "export" ? "export" : "next"} size={18} />{s.text}</span>
    </button>
  );
}
