import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { version } from "../package.json";
import { clock, describe, newOnly } from "./edit";
import { Icon } from "./Icons";
import type { Detected, Job, Match, Project, Rally } from "./types";

const DEFAULT = 1;

/** Searches a match for rallies, shows how reliable the result is, and lets the user take it. */
export function DetectDialog({ path, project, match, job, details, onMarkCourt, onStarted, onUse, onAdd, onGo, onClose }: {
  path: string;
  project: Project;
  match: Match;
  job: Job | undefined;
  /** Open with sensitivity, comparison and report showing. */
  details: boolean;
  onMarkCourt: () => void;
  onStarted: () => void;
  onUse: (r: Rally[]) => void;
  onAdd: (r: Rally[]) => void;
  onGo: (t: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [threshold, setThreshold] = useState(DEFAULT);
  const [result, setResult] = useState<Detected | null>(null);
  const [error, setError] = useState("");
  const [shared, setShared] = useState("");
  const busy = job?.status === "running" || job?.status === "queued";
  useEffect(() => {
    ref.current!.showModal();
  }, []);

  // Stored results are read again for every setting, which takes a moment, not another search.
  useEffect(() => {
    if (busy) return;
    let current = true;
    const id = setTimeout(() => {
      api.detected(path, project, match.id, threshold).then(
        (d) => current && (setResult(d), setError("")),
        (e) => current && (setResult(null), setError(/hasn't finished/.test(message(e)) ? "" : message(e))),
      );
    }, 150);
    return () => { current = false; clearTimeout(id); };
  }, [busy, threshold, path, project, match.id]);

  const start = async () => {
    try {
      await api.detect(path, project, match.id);
      setError("");
      onStarted();
    } catch (e) {
      setError(message(e));
    }
  };
  const copy = () => navigator.clipboard.writeText(describe(match, result!, threshold, version))
    .then(() => setShared("Results copied. Paste them in the chat."), () => setError("Couldn't copy the results."));
  const saveReport = async () => {
    const name = (match.name || "match").replace(/[<>:"/\\|?*]/g, "-");
    let out = await pick.reportFile(`${name} report.zip`);
    if (!out) return;
    if (!/\.zip$/i.test(out)) out += ".zip";
    try {
      await api.report(path, project, match.id, describe(match, result!, threshold, version), out);
      setShared(`Report saved: ${out}`);
    } catch (e) {
      setError(message(e));
    }
  };
  const go = (t: number) => (
    <button key={t} className="link" onClick={() => { onGo(t); onClose(); }}>{clock(t - match.start)}</button>
  );
  const s = result?.stats;
  const fresh = result && match.rallies.length ? newOnly(match, result.rallies).length : 0;
  const check = result?.rallies.filter((r) => r.flagged).length ?? 0;

  return (
    <dialog ref={ref} onClose={onClose}>
      <h2>Find rallies in {match.name}</h2>
      {busy ? (
        <>
          <p>Following the ball through the match. You can close this and keep working, or leave it overnight.</p>
          <div className="row"><progress value={job.progress} aria-label="Progress" /><span>{job.status === "queued" ? "Waiting for the previews" : `${Math.floor(job.progress * 100)}%`}</span></div>
        </>
      ) : result ? (
        <>
          <p><strong>{result.rallies.length} rallies found.</strong> {check ? `${check} ${check === 1 ? "is" : "are"} less certain and will be flagged for checking.` : "None look uncertain."}</p>
          {fresh > 0 && <p>{fresh} {fresh === 1 ? "is" : "are"} new. Adding {fresh === 1 ? "it" : "them"} leaves your {match.rallies.length} rallies as they are.</p>}
          <details open={details}>
          <summary>Details</summary>
          <label className="stack">
            <span>Sensitivity</span>
            <input type="range" min={0.3} max={1.6} step={0.05} value={1.9 - threshold} onChange={(e) => setThreshold(1.9 - +e.target.value)} />
            <small className="ends"><span>Fewer false rallies</span><span>Fewer missed rallies</span></small>
          </label>
          {s && (
            <table>
              <caption>Compared with the {s.compared} rallies already in this match</caption>
              <tbody>
                <tr><th>Found</th><td>{s.found} of {s.compared}</td></tr>
                <tr><th>Missed</th><td>{s.missed.length ? s.missed.slice(0, 60).map(go) : "None"}</td></tr>
                <tr><th>Not in your list</th><td>{s.extra.length ? s.extra.slice(0, 60).map(go) : "None"}</td></tr>
                <tr><th>Start off by</th><td>{s.startError.toFixed(2)} s typical, {s.worstStart.toFixed(1)} s at worst</td></tr>
                <tr><th>End off by</th><td>{s.endError.toFixed(2)} s typical, {s.worstEnd.toFixed(1)} s at worst</td></tr>
              </tbody>
            </table>
          )}
          <div className="row share">
            <button onClick={copy}>Copy results</button>
            <button onClick={saveReport}>Save report</button>
            <small role="status">{shared || "To share how well this worked. The report has times and ball positions, no video."}</small>
          </div>
          </details>
          {result.cameraMoved.length > 0 && (
            <p className="notice">The camera seems to have moved around {result.cameraMoved.map(go)}. Go there and adjust the court, or rallies after that may be wrong.</p>
          )}
        </>
      ) : (
        <p>RallyCut follows the ball on your computer and marks each rally from the serve to the dead ball. {match.courts.length ? "Check that the match starts and ends in the right place, without the warm-up." : "Mark the court first: the corners are needed to recognise a serve."}</p>
      )}
      {job?.status === "failed" && !busy && !result && <p className="notice" role="alert">{job.error}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end">
        <button onClick={onClose}>{result && match.rallies.length ? "Keep my rallies" : "Close"}</button>
        {!result && !busy && (match.courts.length
          ? <button className="with-icon primary" onClick={start}><Icon name="find" />Find rallies</button>
          : <button className="with-icon primary" onClick={onMarkCourt}><Icon name="court" />Mark court</button>)}
        {result && !busy && (
          <button className={fresh ? "" : "primary"} disabled={!result.rallies.length} onClick={() => { onUse(result.rallies); onClose(); }}>
            {match.rallies.length ? `Replace my ${match.rallies.length}` : "Use these rallies"}
          </button>
        )}
        {result && !busy && fresh > 0 && (
          <button className="primary" onClick={() => { onAdd(result.rallies); onClose(); }}>Add the {fresh} new</button>
        )}
      </div>
    </dialog>
  );
}
