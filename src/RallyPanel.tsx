import { Fragment, memo, useEffect, useRef } from "react";
import { byTeam, names, nearTeams } from "./board";
import { clock, longGaps, openMoments, setOf } from "./edit";
import { Icon, IconButton, type IconName } from "./Icons";
import { scores, show } from "./score";
import type { Match, Rally, Side } from "./types";

/** What can be done with the selected rally. */
export function RallyTools({ match, rally, run, onSide, onScore }: {
  match: Match;
  rally: Rally;
  run: (key: string) => () => void;
  onSide: (s: Side) => void;
  /** Score before this rally, near side first. */
  onScore: (s: [number, number]) => void;
}) {
  const set = setOf(match, rally.serve);
  const number = match.rallies.filter((r) => setOf(match, r.serve) === set && r.serve <= rally.serve).length;
  const tool = (icon: IconName, name: string, key: string, className = "") => (
    <IconButton icon={icon} name={name} tip="above" shortcut={key.toUpperCase()} className={className} onClick={run(key)} />
  );
  return (
    <section className="tools" aria-label="Selected rally">
      <div className="row between">
        <h2>Rally {number} <small>Set {set}</small></h2>
        <IconButton icon="trash" name="Delete" shortcut="Del" className="danger" onClick={run("delete")} />
      </div>
      <div className="row toolbar">
        {tool("serveHere", "Serve here", "i")}
        {tool("endHere", "End here", "o")}
        {tool("split", "Split", "x")}
        {tool("merge", "Merge with next", "m")}
        {tool("flag", rally.flagged ? "Mark as checked" : "Flag for checking", "f", rally.flagged ? "flagged" : "")}
      </div>
      <div className="row between">
        <div className="row" role="group" aria-label="Serving side">
          <span className="hint">Serve</span>
          <span className="segmented">
            {(["near", "far"] as const).map((s) => (
              <button key={s} className={s} aria-pressed={rally.serving === s} onClick={() => onSide(s)}>{s === "near" ? "Near" : "Far"}</button>
            ))}
          </span>
        </div>
        <label className="check" title="Doesn't count for the score. It's only in the video when there's a scoreboard to explain it (R)"><input type="checkbox" checked={!!rally.noPoint} onChange={(e) => { run("r")(); e.target.blur(); }} /> No point</label>
      </div>
      {number === 1 && (
        <div className="row before" role="group" aria-label="Score before this rally">
          <span className="hint" title="Only needed if the start of the set wasn't filmed.">Score before</span>
          {(["Near", "Far"] as const).map((side, i) => (
            <label key={side}>{side}<input type="number" min={0} max={40} value={rally.scoreBefore?.[i] ?? 0} onChange={(e) => {
              const v: [number, number] = [...(rally.scoreBefore ?? [0, 0])];
              v[i] = Math.min(40, Math.max(0, Math.floor(+e.target.value) || 0));
              onScore(v);
            }} /></label>
          ))}
        </div>
      )}
    </section>
  );
}

export const RallyList = memo(function RallyList({ match, selected, onlyFlagged, onOnlyFlagged, onSelect, onGo, onRemoveSet, onStartSet, onSwapEnds, waiting }: {
  match: Match;
  selected: string | null;
  onlyFlagged: boolean;
  onOnlyFlagged: (v: boolean) => void;
  onSelect: (id: string) => void;
  onGo: (t: number) => void;
  onRemoveSet: (index: number) => void;
  onStartSet: (t: number) => void;
  /** Puts the teams on the other ends in this set. */
  onSwapEnds: (set: number) => void;
  /** Moments the teams were ready to play but no rally was found. */
  waiting: number[];
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const gaps = longGaps(match);
  const moments = openMoments(match, waiting);
  const hints = (before: string) => !onlyFlagged && moments.get(before)?.map((t) => (
    <button key={t} className="gap" onClick={() => onGo(t - 2)}>
      <Icon name="eye" size={16} />{clock(t - match.start)} Teams were ready. Missed a rally?
    </button>
  ));
  const score = scores(match);
  const near = nearTeams(match);
  const teams = names(match);
  const flagged = match.rallies.filter((r) => r.flagged).length;
  const sets = Array.from({ length: match.setStarts.length + 1 }, (_, i) => match.rallies.filter((r) => setOf(match, r.serve) === i + 1));
  return (
    <>
      <div className="row filter" role="group" aria-label="Show">
        <button aria-pressed={!onlyFlagged} onClick={() => onOnlyFlagged(false)}>All {match.rallies.length}</button>
        <button aria-pressed={onlyFlagged} onClick={() => onOnlyFlagged(true)}>To check {flagged}</button>
      </div>
      <div className="rallies">
        {onlyFlagged && !flagged && <p className="hint">Nothing left to check.</p>}
        {sets.map((rallies, i) => (onlyFlagged && !rallies.some((r) => r.flagged) ? null : (
          <section key={i}>
            <h3>
              Set {i + 1} <small>{rallies.length} {rallies.length === 1 ? "rally" : "rallies"}</small>
              {score[i]?.final && <span className="score" title={`${teams[0]}–${teams[1]}, worked out from who serves next. Compare it with the real score: a missing point of the losing team can't be noticed.`}>{show(byTeam(score[i]!.points, near[i]))}</span>}
              {i > 0 && <button className="link" onClick={() => onRemoveSet(i - 1)}>Join to set {i}</button>}
            </h3>
            {!onlyFlagged && near[i] !== null && (
              <p className="ends-line">
                <span className="side near">Near: {teams[near[i]!]}</span><span className="side far">Far: {teams[1 - near[i]!]}</span>
                <button className="link" title="If the teams were on the other ends in this set" onClick={() => onSwapEnds(i + 1)}>Swap</button>
                <span className="order">{teams[0]}–{teams[1]}</span>
              </p>
            )}
            {!onlyFlagged && score[i]?.problem && (
              <p className="odd">
                {score[i]!.problem!.text}{" "}
                {score[i]!.problem!.select && <button className="link" onClick={() => onSelect(score[i]!.problem!.select!)}>Show it</button>}
                {score[i]!.problem!.newSetAt && <button className="link" onClick={() => onStartSet(score[i]!.problem!.newSetAt!)}>Start set {i + 2} there</button>}
              </p>
            )}
            {rallies.map((r, n) => (
              <Fragment key={r.id}>
                {hints(r.id)}
                {!onlyFlagged && gaps.has(r.id) && !moments.has(r.id) && (
                  <button className="gap" onClick={() => onGo(r.serve - gaps.get(r.id)!)}>
                    <Icon name="clock" size={16} />{Math.round(gaps.get(r.id)!)} s without a rally. Missed one?
                  </button>
                )}
                {(!onlyFlagged || r.flagged) && (
                  <button ref={r.id === selected ? current : null} aria-pressed={r.id === selected} className="rally-row" onClick={() => onSelect(r.id)}>
                    <span>{n + 1}</span>
                    <span>{clock(r.serve - match.start)}</span>
                    <span>{(r.dead - r.serve).toFixed(1)} s</span>
                    <span className={r.noPoint ? "" : `side ${r.serving ?? ""}`}>{r.noPoint ? "No point" : r.serving === "near" ? "Near" : r.serving === "far" ? "Far" : ""}</span>
                    <span>{score[i]?.after.has(r.id) ? show(byTeam(score[i]!.after.get(r.id)!, near[i])) : ""}</span>
                    <span className="flag">{r.flagged && <><Icon name="flag" size={16} /><span className="sr">To check</span></>}</span>
                  </button>
                )}
              </Fragment>
            ))}
          </section>
        )))}
        {hints("")}
      </div>
    </>
  );
});
