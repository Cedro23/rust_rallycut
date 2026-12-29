import { clock } from "./edit";
import { Icon, IconButton } from "./Icons";
import type { Match } from "./types";

export function MatchSettings({ match, hasCourt, onChange, onStart, onEnd, onCourt, onDelete, onClose }: {
  match: Match;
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
      <div className="row between"><h2>Match settings</h2><IconButton icon="close" name="Close" tip="left" onClick={onClose} /></div>
      <div className="fields">
        <label className="wide">Match name<input value={match.name} onChange={(e) => onChange({ ...match, name: e.target.value })} /></label>
        {team("teamA", "Team A", "AAA")}
        {team("teamB", "Team B", "BBB")}
      </div>
      <section>
        <h3>Where it is in the video</h3>
        <div className="row between"><span>Starts at {clock(match.start)}</span><button onClick={onStart}>Move to playhead</button></div>
        <div className="row between"><span>Ends at {clock(match.end)}</span><button onClick={onEnd}>Move to playhead</button></div>
        <p className="hint">To make the match longer, move the playhead in "Whole day".</p>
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
