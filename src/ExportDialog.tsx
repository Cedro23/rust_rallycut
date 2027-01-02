import { useEffect, useMemo, useRef, useState } from "react";
import { api, message, pick, showInFolder } from "./api";
import { board, corner, names, render } from "./board";
import { BoardOverlay } from "./BoardView";
import { clock, doubts, locate } from "./edit";
import { result as resultOf } from "./result";
import { fileSafe, ResultView, THUMBNAIL, useResult } from "./ResultView";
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

export function ExportDialog({ path, project, match, playhead, onMargins, onMatch, onScoreboard, onResult, onStarted, onClose }: {
  path: string;
  project: Project;
  match: Match;
  playhead: number;
  onMargins: (m: Margins) => void;
  onMatch: (m: Match) => void;
  onScoreboard: (s: Scoreboard) => void;
  onResult: (r: { off: boolean; seconds: number }) => void;
  /** The number of the export, to notice when it is done. */
  onStarted: (job: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [keepRate, setKeepRate] = useState(false);
  const [info, setInfo] = useState<{ text: string; warning: string | null; duration: number } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [still, setStill] = useState("");
  const [tab, setTab] = useState<"rallies" | "result">("rallies");
  const [busy, setBusy] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const flagged = match.rallies.filter((r) => r.flagged).length;
  const unsure = doubts(match).length;
  const on = !project.scoreboard?.off;
  const at = corner(project.scoreboard);
  const all = useMemo(() => board(match, project.margins), [match, project.margins]);
  // The end of a set shows most: names, sets, points and a note.
  const visible = all.cards.filter((c) => c.points && c.to - c.from > 0.2);
  const sample = visible.findLast((c) => c.note.startsWith("Set")) ?? visible.find((c) => c.note) ?? visible[0];
  const [a, b] = names(match);
  const sets = match.setStarts.length + 1;
  const without = match.rallies.filter((r) => r.noPoint).length;
  const source = project.sources[0];
  const final = useMemo(() => resultOf(match, source.created), [match, source]);
  const end = useResult(path, project, match, final);
  const seconds = final && !project.result?.off ? project.result?.seconds ?? 5 : 0;
  const fps = source.fpsNum / source.fpsDen;

  useEffect(() => {
    ref.current!.showModal();
    confirm.current!.focus();
  }, []);
  // A picture with the score in it: the end of a set if there is one, as the video will show it.
  const moment = sample ? sample.from + 0.1 : ((match.rallies[0].serve + match.rallies[0].dead) / 2);
  useEffect(() => {
    const at = locate(project, moment);
    let current = true;
    if (at.index >= 0) api.still(path, project.sources[at.index], at.local).then((u) => current && setStill(u), () => current && setStill(""));
    return () => { current = false; };
  }, [moment]);
  useEffect(() => {
    setCopied(false);
    api.chapters(project, match.id, keepRate).then((c) => { setInfo(c); setError(""); }, (e) => { setInfo(null); setError(message(e)); });
  }, [project, match.id, keepRate]);

  const start = async () => {
    let out = await pick.exportFile(path, `${fileSafe(match.name || "match")}.mp4`);
    if (!out) return;
    if (!/\.mp4$/i.test(out)) out += ".mp4";
    setBusy(true);
    try {
      // The same size as the video that comes out.
      const first = project.sources[0];
      const video = { width: Math.floor(first.width / 2) * 2, height: Math.floor(first.height / 2) * 2 };
      onStarted(await api.export(project, match.id, out, keepRate, on ? render(match, project.margins, at, video) : undefined,
        seconds ? { seconds, image: await end.render(video, 0.95), thumbnail: await end.render(THUMBNAIL, 0.9) } : undefined));
      onClose();
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  return (
    <dialog ref={ref} className="export" onClose={onClose}>
      <h2>Export {match.name}</h2>
      <div className="export-body">
      <div className="export-left">
        <div className="segmented" role="group" aria-label="Part of the video">
          <button aria-pressed={tab === "rallies"} onClick={() => setTab("rallies")}>During the rallies</button>
          <button aria-pressed={tab === "result"} disabled={!final} title={final ? undefined : "The score of a set isn't certain yet"} onClick={() => setTab("result")}>Final score and thumbnail</button>
        </div>
        {tab === "result" && final ? <ResultView path={path} project={project} match={match} result={final} view={end} playhead={playhead} onMatch={onMatch} onOptions={onResult} onError={setError} /> : <>
        <div className="export-picture" style={{ aspectRatio: `${source.width} / ${source.height}` }}>
          {!still && <p className="hint">There's no preview of this moment yet.</p>}
          {still && <img src={still} alt="A moment of the match, as it will look in the video" />}
          {on && sample && <BoardOverlay project={project} match={match} time={moment} />}
        </div>
        {on && (
          <div className="row between">
            <p className="hint">{a} serves the first rally.</p>
            <button className="link" onClick={() => onMatch({ ...match, teamA: match.teamB, teamB: match.teamA })}>Swap the names</button>
          </div>
        )}
        <p>{all.results.length ? `${a}–${b}: ${all.results.map((r) => show(r)).join(", ")}` : `${a} against ${b}`}</p>
        </>}
        {match.exported && <p className="hint">Exported before, on {new Date(match.exported.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}. <button className="link" title={match.exported.path} onClick={() => showInFolder(match.exported!.path).catch(() => setError("That video was moved or deleted."))}>Show that video</button></p>}
      </div>
      <div className="export-right">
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
          <p>{match.rallies.length - (on ? 0 : without)} rallies, {clock(info.duration + seconds)} of video.{!on && without > 0 && ` ${without} "no point" ${without === 1 ? "rally is" : "rallies are"} left out.`}</p>
          <div className="chapters">
            <pre>{info.text}</pre>
            <button onClick={() => navigator.clipboard.writeText(info.text).then(() => setCopied(true), () => setError("Couldn't copy the chapters."))}>
              {copied ? "Copied" : "Copy chapters"}
            </button>
          </div>
          {info.warning && <p className="notice">{info.warning}</p>}
        </>
      )}
      {!!seconds && <p className="hint">The final score is also saved as a picture next to the video, for its thumbnail.</p>}
      {flagged > 0 && <p className="notice">{flagged} {flagged === 1 ? "rally is" : "rallies are"} still flagged for checking.</p>}
      {unsure > 0 && <p className="notice">{unsure} {unsure === 1 ? "moment that may be a rally isn't" : "moments that may be rallies aren't"} in the video, because nobody said yes to {unsure === 1 ? "it" : "them"}.</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      </div>
      </div>
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button ref={confirm} className="primary" disabled={!info || busy} onClick={start}>Export video</button>
      </div>
    </dialog>
  );
}
