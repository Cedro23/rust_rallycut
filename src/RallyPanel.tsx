import { Fragment, memo, useEffect, useRef, useState } from "react";
import { byTeam, names, nearTeamAt, nearTeams, type Team } from "./board";
import { clock, doubts, doubtsBefore, longGaps, openMoments, setOf } from "./edit";
import { choice, endings, HOW } from "./events";
import { Icon, IconButton, type IconName } from "./Icons";
import { scores } from "./score";
import type { How, Match, Rally, Side } from "./types";

const ARROW = { near: "▼", far: "▲" };

/** The team on each end, or just the ends while the teams have no names. */
function endNames(match: Match, near: Team | null) {
  const teams = names(match);
  return near === null || (!match.teamA && !match.teamB) ? { near: "Near", far: "Far" } : { near: teams[near], far: teams[1 - near] };
}

/** What can be done with the selected rally. */
export function RallyTools({ match, rally, run, onSide, onScore, onHow }: {
  match: Match;
  rally: Rally;
  run: (key: string) => () => void;
  onSide: (s: Side) => void;
  /** Score before this rally, near side first. */
  onScore: (s: [number, number]) => void;
  onHow: (h: How | "none" | null) => void;
}) {
  const set = setOf(match, rally.serve);
  const number = match.rallies.filter((r) => setOf(match, r.serve) === set && r.serve <= rally.serve).length;
  const ends = endNames(match, nearTeamAt(match, rally));
  const ending = endings(match).get(rally.id);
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
      {ending && (ending.suggested ? (
        <div className="how suggested">
          <span>{HOW[ending.suggested].name}?</span>
          <button title={`${HOW[ending.suggested].hint} (E)`} onClick={() => onHow(ending.suggested)}>Yes</button>
          <button title="It was something else" onClick={() => onHow("none")}>No</button>
        </div>
      ) : (
        <button className="how-toggle" aria-pressed={!!ending.how} title={HOW[choice(ending.won)].hint} onClick={() => onHow(ending.how ? "none" : choice(ending.won))}>{HOW[choice(ending.won)].name}</button>
      ))}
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

/** What can be said about something the search wasn't sure of. */
export function DoubtTools({ match, doubt, onAnswer }: { match: Match; doubt: Rally; onAnswer: (yes: boolean) => void }) {
  return (
    <section className="tools" aria-label="Selected question">
      <h2>Is this a rally? <small>{clock(doubt.serve - match.start)}, {(doubt.dead - doubt.serve).toFixed(1)} s</small></h2>
      <p className="hint">The search found a ball in play here, but it's probably something else. It's only in the video if you say yes.</p>
      <div className="how suggested">
        <span>Add it?</span>
        <button title="Put it in the list (E)" onClick={() => onAnswer(true)}>Yes</button>
        <button title="It isn't a rally (Del)" onClick={() => onAnswer(false)}>No</button>
      </div>
    </section>
  );
}

export type Show = "all" | "flagged" | "suggested";

export const RallyList = memo(function RallyList({ match, selected, showing, onShow, onConfirmAll, onSelect, onGo, onRemoveSet, onStartSet, onSwapEnds, onEndsChange, onTieBreak, waiting, onAnswer }: {
  match: Match;
  selected: string | null;
  showing: Show;
  onShow: (s: Show) => void;
  /** Takes over every suggestion for how a point was won. */
  onConfirmAll: () => void;
  onSelect: (id: string) => void;
  onGo: (t: number) => void;
  onRemoveSet: (index: number) => void;
  onStartSet: (t: number) => void;
  /** Puts the teams on the other ends in this set. */
  onSwapEnds: (set: number) => void;
  /** Marks a set as the tie-break: a time in it, 0 for none. */
  onTieBreak: (at: number) => void;
  /** When the teams changed ends in the deciding set: a time, 0 for never, null to work it out. */
  onEndsChange: (at: number | null) => void;
  /** Moments the teams were ready to play but no rally was found. */
  waiting: number[];
  /** Whether something the search wasn't sure of is a rally. */
  onAnswer: (id: string, yes: boolean) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  const questions = doubtsBefore(match);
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
  const all = showing === "all";
  const how = endings(match);
  const suggested = match.rallies.filter((r) => how.get(r.id)?.suggested).length;
  const shown = (r: Rally) => all || (showing === "flagged" ? r.flagged : !!how.get(r.id)?.suggested || r.id === selected);
  const gaps = longGaps(match);
  const moments = openMoments(match, waiting);
  const hints = (before: string) => all && moments.get(before)?.map((t) => (
    <button key={t} className="gap" onClick={() => onGo(t - 2)}>
      <Icon name="eye" size={16} /><span>Teams were ready at {clock(t - match.start)}</span><span>Missed one?</span>
    </button>
  ));
  const asked = (before: string) => showing !== "suggested" && questions.get(before)?.map((d) => (
    <div key={d.id} className={`doubt${d.id === selected ? " selected" : ""}`}>
      <button ref={d.id === selected ? current : null} aria-pressed={d.id === selected} title="Go there and watch it" onClick={() => onSelect(d.id)}><span>{clock(d.serve - match.start)}</span><span>Maybe a rally, {(d.dead - d.serve).toFixed(1)} s</span></button>
      <button title="Put it in the list (E)" onClick={() => onAnswer(d.id, true)}>Yes</button>
      <button title="It isn't a rally (Del)" onClick={() => onAnswer(d.id, false)}>No</button>
    </div>
  ));
  const score = scores(match);
  const near = nearTeams(match);
  const teams = names(match);
  const flagged = match.rallies.filter((r) => r.flagged).length + doubts(match).length;
  const sets = Array.from({ length: match.setStarts.length + 1 }, (_, i) => match.rallies.filter((r) => setOf(match, r.serve) === i + 1));
  return (
    <>
      <div className="row filter" role="group" aria-label="Show">
        <button aria-pressed={all} onClick={() => onShow("all")}>All {match.rallies.length}</button>
        <button aria-pressed={showing === "flagged"} onClick={() => onShow("flagged")}>To check {flagged}</button>
        <button aria-pressed={showing === "suggested"} title="Suggestions for how a point was won" onClick={() => onShow("suggested")}>Suggested {suggested}</button>
      </div>
      <div className="rallies">
        {showing === "flagged" && !flagged && <p className="hint">Nothing left to check.</p>}
        {showing === "suggested" && (suggested
          ? <p className="hint confirm">Watch a rally, then press <kbd>E</kbd> if the suggestion is right.<button className="link" onClick={onConfirmAll}>Confirm all</button></p>
          : <p className="hint">No suggestions left. The scoreboard shows what you confirmed.</p>)}
        {sets.map((rallies, i) => {
          if (!all && !rallies.some((r) => shown(r) || asked(r.id))) return null;
          const ends = endNames(match, near[i]);
          const result = score[i]?.final ? byTeam(score[i]!.points, near[i]) : null;
          const changed = rallies.findIndex((r) => r.id === score[i]?.changed);
          const other = endNames(match, near[i] === null ? null : ((1 - near[i]!) as Team));
          const tie = !!score[i]?.tieBreak;
          const chosen = rallies.findIndex((r) => r.id === selected);
          let before = byTeam(rallies[0]?.scoreBefore ?? [0, 0], near[i]);
          return (
            <section key={i}>
              <header className="set-head">
                <h3>Set {i + 1}{tie && <small className="tie" title="To 15 points, with a change of ends at 8. Use the menu of the set to change this.">Tie-break</small>}</h3>
                {result
                  ? <span className="result" title="Worked out from who serves next. Compare it with the real score: a missing point of the losing team can't be noticed.">
                      <span className={result[0] > result[1] ? "won" : ""}>{teams[0]} <b>{result[0]}</b></span>–<span className={result[1] > result[0] ? "won" : ""}><b>{result[1]}</b> {teams[1]}</span>
                    </span>
                  : <small>{rallies.length} {rallies.length === 1 ? "rally" : "rallies"}</small>}
                <button className="icon-button set-more" aria-label={`More for set ${i + 1}`} aria-expanded={menu === i} onClick={() => setMenu(menu === i ? null : i)}><Icon name="more" size={18} /></button>
                {menu === i && (
                  <div className="set-menu">
                    <p>{rallies.length} rallies. {ends.near} is near, {ends.far} is far{changed > 0 && ` until rally ${changed}, then they change`}.</p>
                    <button disabled={near[i] === null} onClick={() => { setMenu(null); onSwapEnds(i + 1); }}>Swap the ends of the teams</button>
                    {rallies.length > 0 && <button onClick={() => { setMenu(null); onTieBreak(tie ? 0 : rallies[0].serve); }}>{tie ? "This isn't a tie-break" : "This is a tie-break (to 15)"}</button>}
                    {tie && chosen > 0 && chosen !== changed && <button onClick={() => { setMenu(null); onEndsChange(rallies[chosen].serve); }}>Ends changed before rally {chosen + 1}</button>}
                    {tie && changed > 0 && <button onClick={() => { setMenu(null); onEndsChange(0); }}>They never changed ends</button>}
                    {tie && match.endsChangeAt != null && <button onClick={() => { setMenu(null); onEndsChange(null); }}>Work out the change again</button>}
                    {i > 0 && <button onClick={() => { setMenu(null); onRemoveSet(i - 1); }}>Join to set {i}</button>}
                  </div>
                )}
              </header>
              {all && score[i]?.problem && (
                <p className="odd">
                  {score[i]!.problem!.text}{" "}
                  {score[i]!.problem!.select && <button className="link" onClick={() => onSelect(score[i]!.problem!.select!)}>Show it</button>}
                  {score[i]!.problem!.newSetAt && <button className="link" onClick={() => onStartSet(score[i]!.problem!.newSetAt!)}>Start set {i + 2} there</button>}
                </p>
              )}
              {rallies.map((r, n) => {
                const ending = how.get(r.id);
                const at = changed > 0 && n >= changed ? other : ends;
                const points = score[i]?.after.get(r.id);
                const after = points ? byTeam(points, near[i]) : null;
                const scored = after ? (after[0] > before[0] ? 0 : after[1] > before[1] ? 1 : null) : null;
                if (after) before = after;
                return (
                  <Fragment key={r.id}>
                    {all && n === changed && n > 0 && <p className="ends-change" title="At 8 points in a deciding set. If it was another rally, select it and use the menu of the set."><span>Teams change ends</span></p>}
                    {asked(r.id)}
                    {hints(r.id)}
                    {all && gaps.has(r.id) && n !== changed && !moments.has(r.id) && !questions.has(r.id) && (
                      <button className="gap" onClick={() => onGo(r.serve - gaps.get(r.id)!)}>
                        <Icon name="clock" size={16} /><span>{Math.round(gaps.get(r.id)!)} s without a rally</span><span>Missed one?</span>
                      </button>
                    )}
                    {shown(r) && (
                      <button ref={r.id === selected ? current : null} aria-pressed={r.id === selected} className={`rally-row${r.flagged ? " flagged" : ""}`} onClick={() => onSelect(r.id)}>
                        <span className="number">{n + 1}</span>
                        <span>{clock(r.serve - match.start)}</span>
                        <span className={`side ${r.serving ?? ""}`}>{r.serving ? <><i>{ARROW[r.serving]}</i> {at[r.serving]}</> : "Who serves?"}{(ending?.how || ending?.suggested) && <em className={ending.how ? "" : "maybe"}>{HOW[(ending.how ?? ending.suggested)!].name}{!ending.how && "?"}</em>}</span>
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
        {asked("")}
        {hints("")}
      </div>
    </>
  );
});
