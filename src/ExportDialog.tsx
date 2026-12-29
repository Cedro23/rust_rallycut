import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { clock } from "./edit";
import type { Margins, Match, Project } from "./types";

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

export function ExportDialog({ project, match, onMargins, onClose }: {
  project: Project;
  match: Match;
  onMargins: (m: Margins) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [keepRate, setKeepRate] = useState(false);
  const [info, setInfo] = useState<{ text: string; warning: string | null; duration: number } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const flagged = match.rallies.filter((r) => r.flagged).length;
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
      await api.export(project, match.id, out, keepRate);
      onClose();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <dialog ref={ref} onClose={onClose}>
      <h2>Export {match.name}</h2>
      <MarginFields margins={project.margins} onChange={onMargins} />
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
          <p>{match.rallies.length - without} rallies, {clock(info.duration)} of video.{without > 0 && ` ${without} "no point" ${without === 1 ? "rally is" : "rallies are"} left out.`}</p>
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
