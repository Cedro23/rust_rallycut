import { Fragment, memo, useEffect, useRef } from "react";
import { clock, longGaps, setOf } from "./edit";
import type { Match } from "./types";

export const RallyList = memo(function RallyList({ match, selected, onSelect, onGo, onRemoveSet }: {
  match: Match;
  selected: string | null;
  onSelect: (id: string) => void;
  onGo: (t: number) => void;
  onRemoveSet: (index: number) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const gaps = longGaps(match);
  const sets = Array.from({ length: match.setStarts.length + 1 }, (_, i) => match.rallies.filter((r) => setOf(match, r.serve) === i + 1));
  return (
    <div className="rallies">
      {sets.map((rallies, i) => (
        <section key={i}>
          <h3>
            Set {i + 1} <small>{rallies.length} {rallies.length === 1 ? "rally" : "rallies"}</small>
            {i > 0 && <button className="link" onClick={() => onRemoveSet(i - 1)}>Join to set {i}</button>}
          </h3>
          {rallies.map((r, n) => (
            <Fragment key={r.id}>
            {gaps.has(r.id) && (
              <button className="gap" onClick={() => onGo(r.serve - gaps.get(r.id)!)}>{Math.round(gaps.get(r.id)!)} s without a rally. Missed one?</button>
            )}
            <button ref={r.id === selected ? current : null} aria-pressed={r.id === selected} className="rally-row" onClick={() => onSelect(r.id)}>
              <span>{n + 1}</span>
              <span>{clock(r.serve - match.start)}</span>
              <span>{(r.dead - r.serve).toFixed(1)} s</span>
              <span>{r.serving === "near" ? "Near serve" : r.serving === "far" ? "Far serve" : ""}</span>
              <span className="flag">{r.flagged ? "Check" : r.noPoint ? "No point" : ""}</span>
            </button>
            </Fragment>
          ))}
        </section>
      ))}
    </div>
  );
});
