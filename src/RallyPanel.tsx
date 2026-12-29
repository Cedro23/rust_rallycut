import { Fragment, memo, useEffect, useRef, useState } from "react";
import { byTeam, names, nearTeams } from "./board";
import { clock, longGaps, openMoments, setOf } from "./edit";
import { Icon, IconButton, type IconName } from "./Icons";
import { scores } from "./score";
import type { Match, Rally, Side } from "./types";

const ARROW = { near: "▼", far: "▲" };

/** The team on each end in the set of a rally, or just the ends while the teams have no names. */
function endNames(match: Match, set: number) {
  const near = nearTeams(match)[set - 1];
  const teams = names(match);
  return near === null || (!match.teamA && !match.teamB) ? { near: "Near", far: "Far" } : { near: teams[near], far: teams[1 - near] };
}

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
  const ends = endNames(match, set);
  const tool = (icon: IconName, name: string, key: string, className = "") => (
    <IconButton icon={icon} name={name} tip="below" shortcut={key.toUpperCase()} className={className} onClick={run(key)} />
  );
  return (
    <section className="tools" aria-label="Selected rally">
      <div className="row between">
        <h2>Rally {number} <small>Set {set}, {(rally.dead - rally.serve).toFixed(1)} s</small></h2>
        <span className="row">
          {tool("flag", rally.flagged ? "Mark as checked" : "Flag for checking", "f", rally.flagged ? "flagged" : "")}
          <IconButton icon="trash" name="Delete" shortcut="Del" className="danger" onClick={run("delete")} />
        </span>
      </div>
      <div className="who" role="group" aria-label="Who serves">
        <span className="hint">Serves</span>
        {(["near", "far"] as const).map((s) => (
          <button key={s} className={s} aria-pressed={rally.serving === s} title={s === "near" ? "The end closest to the camera" : "The far end"} onClick={() => onSide(s)}>{ARROW[s]} {ends[s]}</button>
        ))}
      </div>
      <div className="row toolbar">
        <button className="with-icon" title="Move the serve to the playhead (I)" onClick={run("i")}><Icon name="serveHere" size={18} />Serve</button>
        <button className="with-icon" title="Move the end to the playhead (O)" onClick={run("o")}><Icon name="endHere" size={18} />End</button>
        {tool("split", "Split", "x")}
        {tool("merge", "Merge with next", "m")}
        <span className="grow" />
        <button className="toggle" aria-pressed={!!rally.noPoint} title="Doesn't count for the score. It's only in the video when there's a scoreboard to explain it (R)" onClick={run("r")}>No point</button>
      </div>
      {number === 1 && (
        <div className="row before" role="group" aria-label="Score before this rally">
          <span className="hint" title="Only needed if the start of the set wasn't filmed.">Score before</span>
          {(["near", "far"] as const).map((side, i) => (
            <label key={side}>{ends[side]}<input type="number" min={0} max={40} value={rally.scoreBefore?.[i] ?? 0} onChange={(e) => {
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
  const [menu, setMenu] = useState<number | null>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  useEffect(() => {
    if (menu === null) return;
    const close = (e: PointerEvent) => !(e.target as HTMLElement).closest(".set-menu, .set-more") && setMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);
  const gaps = longGaps(match);
  const moments = openMoments(match, waiting);
  const hints = (before: string) => !onlyFlagged && moments.get(before)?.map((t) => (
    <button key={t} className="gap" onClick={() => onGo(t - 2)}>
      <Icon name="eye" size={16} /><span>Teams were ready at {clock(t - match.start)}</span><span>Missed one?</span>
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
        {sets.map((rallies, i) => {
          if (onlyFlagged && !rallies.some((r) => r.flagged)) return null;
          const ends = endNames(match, i + 1);
          const result = score[i]?.final ? byTeam(score[i]!.points, near[i]) : null;
          let before = byTeam(rallies[0]?.scoreBefore ?? [0, 0], near[i]);
          return (
            <section key={i}>
              <header className="set-head">
                <h3>Set {i + 1}</h3>
                {result
                  ? <span className="result" title="Worked out from who serves next. Compare it with the real score: a missing point of the losing team can't be noticed.">
                      <span className={result[0] > result[1] ? "won" : ""}>{teams[0]} <b>{result[0]}</b></span>–<span className={result[1] > result[0] ? "won" : ""}><b>{result[1]}</b> {teams[1]}</span>
                    </span>
                  : <small>{rallies.length} {rallies.length === 1 ? "rally" : "rallies"}</small>}
                <button className="icon-button set-more" aria-label={`More for set ${i + 1}`} aria-expanded={menu === i} onClick={() => setMenu(menu === i ? null : i)}><Icon name="more" size={18} /></button>
                {menu === i && (
                  <div className="set-menu">
                    <p>{rallies.length} rallies. {ends.near} is near, {ends.far} is far.</p>
                    <button disabled={near[i] === null} onClick={() => { setMenu(null); onSwapEnds(i + 1); }}>Swap the ends of the teams</button>
                    {i > 0 && <button onClick={() => { setMenu(null); onRemoveSet(i - 1); }}>Join to set {i}</button>}
                  </div>
                )}
              </header>
              {!onlyFlagged && score[i]?.problem && (
                <p className="odd">
                  {score[i]!.problem!.text}{" "}
                  {score[i]!.problem!.select && <button className="link" onClick={() => onSelect(score[i]!.problem!.select!)}>Show it</button>}
                  {score[i]!.problem!.newSetAt && <button className="link" onClick={() => onStartSet(score[i]!.problem!.newSetAt!)}>Start set {i + 2} there</button>}
                </p>
              )}
              {rallies.map((r, n) => {
                const points = score[i]?.after.get(r.id);
                const after = points ? byTeam(points, near[i]) : null;
                const scored = after ? (after[0] > before[0] ? 0 : after[1] > before[1] ? 1 : null) : null;
                if (after) before = after;
                return (
                  <Fragment key={r.id}>
                    {hints(r.id)}
                    {!onlyFlagged && gaps.has(r.id) && !moments.has(r.id) && (
                      <button className="gap" onClick={() => onGo(r.serve - gaps.get(r.id)!)}>
                        <Icon name="clock" size={16} /><span>{Math.round(gaps.get(r.id)!)} s without a rally</span><span>Missed one?</span>
                      </button>
                    )}
                    {(!onlyFlagged || r.flagged) && (
                      <button ref={r.id === selected ? current : null} aria-pressed={r.id === selected} className={`rally-row${r.flagged ? " flagged" : ""}`} onClick={() => onSelect(r.id)}>
                        <span className="number">{n + 1}</span>
                        <span>{clock(r.serve - match.start)}</span>
                        <span className={`side ${r.serving ?? ""}`}>{r.serving ? <><i>{ARROW[r.serving]}</i> {ends[r.serving]}</> : "Who serves?"}</span>
                        {r.noPoint ? <span className="points none">no point</span> : (
                          <span className="points">{after && <><b className={scored === 0 ? "scored" : ""}>{after[0]}</b>–<b className={scored === 1 ? "scored" : ""}>{after[1]}</b></>}</span>
                        )}
                        <span className="flag">{r.flagged && <><Icon name="flag" size={16} /><span className="sr">To check</span></>}</span>
                      </button>
                    )}
                  </Fragment>
                );
              })}
            </section>
          );
        })}
        {hints("")}
      </div>
    </>
  );
});
