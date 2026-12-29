import { HalfCourt } from "./Court";
import { names, nearTeams } from "./board";
import { courtAt, setOf } from "./edit";
import type { Match, Rally, Side } from "./types";

/** Shows on the video who serves this rally, at that team's end. Click to correct it. */
export function ServeCue({ match, rally, time, onSide }: { match: Match; rally: Rally; time: number; onSide: (s: Side) => void }) {
  const court = courtAt(match, time);
  const side = rally.serving;
  const near = nearTeams(match)[setOf(match, rally.serve) - 1];
  const named = match.teamA || match.teamB;
  // The team by name, once there are names.
  const who = (s: "near" | "far") => (named && near !== null ? names(match)[s === "near" ? near : 1 - near] : s === "near" ? "Near" : "Far");
  if (!side) {
    return (
      <div className="serve-cue unknown" role="group" aria-label="Who serves?">
        Who serves?
        <button className="near" onClick={() => onSide("near")}>▼ {who("near")}</button>
        <button className="far" onClick={() => onSide("far")}>▲ {who("far")}</button>
      </div>
    );
  }
  return (
    <>
      {/* The colour on the floor goes away once the ball is in play. */}
      {court && <svg className={`court cue-floor${time < rally.serve + 1 ? "" : " gone"}`} viewBox="0 0 1 1" preserveAspectRatio="none"><HalfCourt corners={court.corners} side={side} /></svg>}
      <button className={`serve-cue ${side}`} title="Click if it's the other side (T)" onClick={(e) => { onSide(side === "near" ? "far" : "near"); e.currentTarget.blur(); }}>
        {side === "near" ? "▼" : "▲"} {who(side)} serves
      </button>
    </>
  );
}
