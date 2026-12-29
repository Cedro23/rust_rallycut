import { clock } from "./edit";
import { Icon, IconButton } from "./Icons";
import { MarginFields } from "./ExportDialog";
import type { Margins, Match } from "./types";

/** When the match starts and ends, each with a button that moves it to the playhead. */
export const MatchRange = ({ match, onStart, onEnd }: { match: Match; onStart: () => void; onEnd: () => void }) => (
  <>
    <div className="row between"><span>Starts at {clock(match.start)}</span><button className="with-icon" onClick={onStart}><Icon name="serveHere" />Start match here</button></div>
    <div className="row between"><span>Ends at {clock(match.end)}</span><button className="with-icon" onClick={onEnd}><Icon name="endHere" />End match here</button></div>
  </>
);

export function MatchSettings({ match, margins, onMargins, hasCourt, onChange, onStart, onEnd, onCourt, onDelete, onClose }: {
  match: Match;
  margins: Margins;
  onMargins: (m: Margins) => void;
  hasCourt: boolean;
  onChange: (m: Match) => void;
  onStart: () => void;
  onEnd: () => void;
  onCourt: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const team = (key: "teamA" | "teamB", label: string, hint: string) => (
    <label>{label}<input maxLength={3} placeholder={hint} value={match[key]} onChange={(e) => onChange({ ...match, [key]: e.target.value.toUpperCase() })} /></label>
  );
  return (
    <div className="settings">
      <div className="row between"><h2>Match settings</h2><IconButton icon="close" name="Close" onClick={onClose} /></div>
      <div className="fields">
        <label className="wide">Match name<input value={match.name} onChange={(e) => onChange({ ...match, name: e.target.value })} /></label>
        {team("teamA", "Team A", "AAA")}
        {team("teamB", "Team B", "BBB")}
      </div>
      <section>
        <h3>Where it is in the video</h3>
        <MatchRange match={match} onStart={onStart} onEnd={onEnd} />
        <p className="hint">To make the match longer, move the playhead in "Whole day".</p>
      </section>
      <section className="margins">
        <h3>Time around each rally</h3>
        <MarginFields margins={margins} onChange={onMargins} />
        <p className="hint">For every match in this project. You see it on the timeline and with "Only rallies".</p>
      </section>
      <section>
        <h3>Score when the video starts</h3>
        <p className="hint">Only if filming started late. "Near" is the side closest to the camera.</p>
        <div className="fields">
          {(["Near", "Far"] as const).map((side, i) => (
            <label key={side}>{side}<input type="number" min={0} max={40} value={match.startScore?.[i] ?? 0} onChange={(e) => {
              const v: [number, number] = [...(match.startScore ?? [0, 0])];
              v[i] = Math.min(40, Math.max(0, Math.floor(+e.target.value) || 0));
              onChange({ ...match, startScore: v[0] || v[1] ? v : null });
            }} /></label>
          ))}
        </div>
      </section>
      <section>
        <h3>Court</h3>
        <p className="hint">{hasCourt ? "Marked. Adjust it again if the camera moves during the match." : "Not marked yet. The corners are needed to find the rallies."}</p>
        <button className={`with-icon${hasCourt ? "" : " primary"}`} onClick={onCourt}><Icon name="court" />{hasCourt ? "Adjust court" : "Mark court"}</button>
      </section>
      <button className="with-icon danger" onClick={onDelete}><Icon name="trash" />Delete match</button>
    </div>
  );
}
