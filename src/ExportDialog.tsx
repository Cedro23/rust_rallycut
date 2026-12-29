import { useEffect, useMemo, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { board, corner, names, render } from "./board";
import { BoardCard } from "./BoardView";
import { clock } from "./edit";
import { show } from "./score";
import type { Margins, Match, Project, Scoreboard } from "./types";

/** How much of the video to keep around each rally. */
export const MarginFields = ({ margins, onChange }: { margins: Margins; onChange: (m: Margins) => void }) =>
  ([["before", "Keep before the serve"], ["after", "Keep after the ball is dead"]] as const).map(([key, label]) => (
    <label key={key} className="row between">
      {label}
      <span>
        <input type="number" min={0} max={20} step={0.5} value={margins[key]}
          onChange={(e) => onChange({ ...margins, [key]: Math.min(20, Math.max(0, +e.target.value || 0)) })} /> s
      </span>
    </label>
  ));

export function ExportDialog({ project, match, onMargins, onMatch, onScoreboard, onClose }: {
  project: Project;
  match: Match;
  onMargins: (m: Margins) => void;
  onMatch: (m: Match) => void;
  onScoreboard: (s: Scoreboard) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [keepRate, setKeepRate] = useState(false);
  const [info, setInfo] = useState<{ text: string; warning: string | null; duration: number } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const flagged = match.rallies.filter((r) => r.flagged).length;
  const on = !project.scoreboard?.off;
  const at = corner(project.scoreboard);
  const all = useMemo(() => board(match, project.margins), [match, project.margins]);
  // A finished set shows most: names, sets, points and a note.
  const sample = all.cards.findLast((c) => c.points && c.note) ?? all.cards.find((c) => c.points);
  const [a, b] = names(match);
  const sets = match.setStarts.length + 1;
  const without = match.rallies.filter((r) => r.noPoint).length;
  const source = project.sources[0];
  const fps = source.fpsNum / source.fpsDen;

  useEffect(() => {
    ref.current!.showModal();
  }, []);
  useEffect(() => {
    setCopied(false);
    api.chapters(project, match.id, keepRate).then((c) => { setInfo(c); setError(""); }, (e) => { setInfo(null); setError(message(e)); });
  }, [project, match.id, keepRate]);

  const start = async () => {
    const name = (match.name || "match").replace(/[<>:"/\\|?*]/g, "-");
    let out = await pick.exportFile(`${name}.mp4`);
    if (!out) return;
    if (!/\.mp4$/i.test(out)) out += ".mp4";
    try {
      // The same size as the video that comes out.
      const first = project.sources[0];
      const video = { width: Math.floor(first.width / 2) * 2, height: Math.floor(first.height / 2) * 2 };
      await api.export(project, match.id, out, keepRate, on ? render(match, project.margins, at, video) : undefined);
      onClose();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <dialog ref={ref} onClose={onClose}>
      <h2>Export {match.name}</h2>
      <MarginFields margins={project.margins} onChange={onMargins} />
      <label>
        Scoreboard
        <select value={on ? at : "off"} onChange={(e) => onScoreboard(e.target.value === "off" ? { off: true, corner: at } : { off: false, corner: e.target.value })}>
          <option value="tl">Top left</option>
          <option value="tr">Top right</option>
          <option value="bl">Bottom left</option>
          <option value="br">Bottom right</option>
          <option value="off">None</option>
        </select>
      </label>
      {on && (
        <div className="board-check">
          {sample && <BoardCard all={all} card={sample} at={at} height={1080 * 0.62} />}
          <div>
            <p>{all.results.length ? `${a}–${b}: ${all.results.map((r) => show(r)).join(", ")}` : `${a} against ${b}`}</p>
            <p className="hint">{a} serves the first rally.</p>
            <button className="link" onClick={() => onMatch({ ...match, teamA: match.teamB, teamB: match.teamA })}>Swap the names</button>
          </div>
          {(sets === 3 || sets === 5) && (
            <label className="check"><input type="checkbox" checked={!!match.deciderSwapped} onChange={(e) => onMatch({ ...match, deciderSwapped: e.target.checked })} /> The sides in set {sets} are the other way round</label>
          )}
        </div>
      )}
      {on && all.unknown.length > 0 && (
        <p className="notice">The score of set {all.unknown.join(" and ")} can't be worked out, so the scoreboard is hidden there{all.unknown[0] < sets ? " and in the sets after it" : ""}. The list shows what's wrong.</p>
      )}
      {fps > 60.5 && (
        <label>
          Frame rate
          <select value={String(keepRate)} onChange={(e) => setKeepRate(e.target.value === "true")}>
            <option value="false">YouTube (60 fps or less)</option>
            <option value="true">Same as the camera ({Math.round(fps)} fps)</option>
          </select>
        </label>
      )}
      {info && (
        <>
          <p>{match.rallies.length - (on ? 0 : without)} rallies, {clock(info.duration)} of video.{!on && without > 0 && ` ${without} "no point" ${without === 1 ? "rally is" : "rallies are"} left out.`}</p>
          <div className="chapters">
            <pre>{info.text}</pre>
            <button onClick={() => navigator.clipboard.writeText(info.text).then(() => setCopied(true), () => setError("Couldn't copy the chapters."))}>
              {copied ? "Copied" : "Copy chapters"}
            </button>
          </div>
          {info.warning && <p className="notice">{info.warning}</p>}
        </>
      )}
      {flagged > 0 && <p className="notice">{flagged} {flagged === 1 ? "rally is" : "rallies are"} still flagged for checking.</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!info} onClick={start}>Export video</button>
      </div>
    </dialog>
  );
}
