import { useEffect, useRef, useState } from "react";
import { api, message, pick, showInFolder } from "./api";
import { version } from "../package.json";
import { clock, describe, newOnly } from "./edit";
import { Icon, IconButton } from "./Icons";
import type { Compared, Detected, Job, Match, Project, Rally } from "./types";

const DEFAULT = 1;

function Comparison({ of, rows }: { of: string; rows: Compared[] }) {
  return (
    <table className="compare">
      <thead><tr><th>{of}</th><th>Found</th><th>Not in your list</th><th>Start off by</th><th>End off by</th></tr></thead>
      <tbody>
        {rows.map((c, i) => <tr key={i}><th>{c.name}</th><td>{c.stats!.found} of {c.stats!.compared}</td><td>{c.stats!.extra.length}</td><td>{c.stats!.startError.toFixed(2)} s</td><td>{c.stats!.endError.toFixed(2)} s</td></tr>)}
      </tbody>
    </table>
  );
}

/** Searches a match for rallies, shows how reliable the result is, and lets the user take it. */
export function DetectDialog({ path, project, match, job, details, onMarkCourt, onStarted, onUse, onAdd, onGo, onClose }: {
  path: string;
  project: Project;
  match: Match;
  job: Job | undefined;
  /** Open on the comparison and report. */
  details: boolean;
  onMarkCourt: () => void;
  onStarted: () => void;
  onUse: (r: Rally[], maybe: Rally[]) => void;
  onAdd: (r: Rally[], maybe: Rally[]) => void;
  onGo: (t: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [threshold, setThreshold] = useState(DEFAULT);
  const extra = project.views ?? [];
  const [together, setTogether] = useState(false);
  const [alone, setAlone] = useState<Detected | null>(null);
  const [joined, setJoined] = useState<Detected | null>(null);
  const [models, setModels] = useState<Compared[]>([]);
  const [error, setError] = useState("");
  const [shared, setShared] = useState("");
  const [savedTo, setSavedTo] = useState("");
  const busy = job?.status === "running" || job?.status === "queued";
  useEffect(() => {
    ref.current!.showModal();
  }, []);

  // Stored results are read again for every setting, which takes a moment, not another search.
  useEffect(() => {
    if (busy) return;
    let current = true;
    const id = setTimeout(() => {
      Promise.all([api.detected(path, project, match.id, threshold), extra.length ? api.detected(path, project, match.id, threshold, true) : null]).then(
        ([d, all]) => current && (setAlone(d), setJoined(all), setError("")),
        (e) => current && (setAlone(null), setJoined(null), setError(/hasn't finished/.test(message(e)) ? "" : message(e))),
      );
    }, 150);
    return () => { current = false; clearTimeout(id); };
  }, [busy, threshold, path, project, match.id]);

  useEffect(() => {
    if (busy) return;
    let current = true;
    api.ballModels(path, project, match.id, threshold).then((m) => current && setModels(m), () => current && setModels([]));
    return () => { current = false; };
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
  const copy = () => navigator.clipboard.writeText(describe(match, result!, threshold, version, joined, models))
    .then(() => { setSavedTo(""); setShared("Results copied."); }, () => setError("Couldn't copy the results."));
  const saveReport = async () => {
    const name = (match.name || "match").replace(/[<>:"/\\|?*]/g, "-");
    let out = await pick.reportFile(path, `${name} report.zip`);
    if (!out) return;
    if (!/\.zip$/i.test(out)) out += ".zip";
    try {
      await api.report(path, project, match.id, describe(match, result!, threshold, version, joined, models), out);
      setSavedTo(out);
    } catch (e) {
      setError(message(e));
    }
  };
  const go = (t: number) => (
    <button key={t} className="link" onClick={() => { onGo(t); onClose(); }}>{clock(t - match.start)}</button>
  );
  // The main camera decides, unless the user wants the others to help.
  const helped = !!joined?.compared.length;
  const result = together && helped ? joined : alone;
  const unsearched = joined?.missing.some(([, why]) => /hasn't finished/.test(why));
  const trouble = joined && joined.missing.length > 0 && (
    <p className="notice">{joined.missing.map(([name, why]) => <span key={name + why}>{name}: {/hasn't finished/.test(why) ? "not searched yet." : why} </span>)}
      {unsearched && <button className="link" onClick={start}>Search it now</button>}</p>
  );
  const older = result && !(result.cues && result.bothModels) && (
    <p className="notice">This match was searched by an older version. Searching again with {result.cues ? "a second ball model" : "the players, the whistles and a second ball model"} usually finds more. Your rallies don't change. <button className="link" onClick={start}>Search again</button></p>
  );
  const s = result?.stats;
  const fresh = result && match.rallies.length ? newOnly(match, result.rallies).length : 0;
  /** What may not be a rally at all, in places that are still free. */
  const unsure = result ? (match.rallies.length ? newOnly(match, result.maybe) : result.maybe).length : 0;
  const check = result?.rallies.filter((r) => r.flagged).length ?? 0;

  // Rough time left, from how fast it went since this window has been watching.
  const watch = useRef<{ at: number; progress: number } | null>(null);
  // Progress is 0 until the first tick, which can jump to where an earlier search stopped.
  if (job?.status !== "running" || !job.progress) watch.current = null;
  else watch.current ??= { at: Date.now(), progress: job.progress };
  const seen = watch.current && job ? job.progress - watch.current.progress : 0;
  const left = seen > 0.02 ? ((Date.now() - watch.current!.at) / seen) * (1 - job!.progress) / 60000 : null;

  const [tab, setTab] = useState<"rallies" | "accuracy">(details ? "accuracy" : "rallies");
  const [choice, setChoice] = useState<"add" | "replace" | null>(null);
  const mine = match.rallies.length;
  const how = !mine ? "replace" : choice === "add" && !fresh && !unsure ? "replace" : choice ?? (fresh ? "add" : null);
  const questions = (n: number) => `${n} ${n === 1 ? "question" : "questions"}`;
  const length = match.end - match.start;
  const at = (t: number) => `${((t - match.start) / length) * 100}%`;
  const plural = (n: number) => `${n} ${n === 1 ? "rally" : "rallies"}`;
  const apply = () => {
    if (how === "add") onAdd(result!.rallies, result!.maybe);
    else onUse(result!.rallies, result!.maybe);
    onClose();
  };

  return (
    <dialog ref={ref} className="find" onClose={onClose} aria-label={`Find rallies in ${match.name}`}>
      <header className="row between"><h2>Find rallies in {match.name || "this match"}</h2><IconButton icon="close" name="Close" onClick={() => ref.current!.close()} /></header>

      {busy ? (
        <>
          <div className="body">
            <p>{job.status === "queued" ? "Waiting for the previews to finish." : "Following the ball, the players and the whistle."}</p>
            <div className="stack">
              <progress value={job.progress} aria-label="Progress" />
              <small className="ends"><span>{Math.floor(job.progress * 100)}%</span><span>{left === null ? "" : left < 1 ? "Less than a minute left" : `About ${Math.round(left)} min left`}</span></small>
            </div>
            <p className="hint">You can close this window and keep working. If you stop or quit, at most the last minute or two of searching is repeated next time.</p>
          </div>
          <footer><button onClick={() => api.cancel(job.id)}>Stop</button><button className="primary" onClick={() => ref.current!.close()}>Keep working</button></footer>
        </>
      ) : !result ? (
        <>
          <div className="body">
            {match.courts.length ? (
              <>
                <p>RallyCut follows the ball and marks each rally, from the serve to the dead ball. Everything stays on this computer.</p>
                <p>It will search <strong>{clock(length)}</strong> of video, from {clock(match.start)} to {clock(match.end)}. {mine > 0 && `Your ${plural(mine)} stay as they are until you choose otherwise.`}</p>
                {extra.length > 0 && <p>It also searches {extra.map((v) => v.name).join(" and ")}, if the court is marked there, which takes longer. You can then compare the results.</p>}
                <p className="hint">It's quicker without the warm-up. You can trim the match in its settings.</p>
              </>
            ) : <p>First mark the four corners of the court. They tell RallyCut where the camera is, which it needs to recognise a serve.</p>}
            {job?.status === "failed" && <p className="notice" role="alert">{job.error}</p>}
            {error && match.courts.length > 0 && <p className="notice" role="alert">{error}</p>}
          </div>
          <footer>
            <button onClick={() => ref.current!.close()}>Cancel</button>
            {match.courts.length
              ? <button className="with-icon primary" onClick={start}><Icon name="find" />{job?.status === "cancelled" ? "Carry on" : "Find rallies"}</button>
              : <button className="with-icon primary" onClick={onMarkCourt}><Icon name="court" />Mark court</button>}
          </footer>
        </>
      ) : (
        <>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "rallies"} onClick={() => setTab("rallies")}>Result</button>
            <button role="tab" aria-selected={tab === "accuracy"} onClick={() => setTab("accuracy")}>Accuracy</button>
          </div>
          {tab === "rallies" ? (
            <>
              <div className="body">
                {helped && (
                  <div className="segmented" role="group" aria-label="Cameras used">
                    <button aria-pressed={!together} onClick={() => setTogether(false)}>Main camera</button>
                    <button aria-pressed={together} onClick={() => setTogether(true)}>All cameras</button>
                  </div>
                )}
                {trouble}
                <div className="count"><strong>{result.rallies.length}</strong><span>{result.rallies.length === 1 ? "rally" : "rallies"} found<br /><small>{check ? `${check} to check, because they are less certain` : "None look uncertain"}</small></span></div>
                <div className="strip" role="img" aria-label="Where the rallies are in the match">
                  {result.maybe.map((r) => <i key={r.id} className="doubt" style={{ left: at(r.serve), width: `${((r.dead - r.serve) / length) * 100}%` }} />)}
                  {result.rallies.map((r) => <i key={r.id} className={r.flagged ? "check" : ""} style={{ left: at(r.serve), width: `${((r.dead - r.serve) / length) * 100}%` }} />)}
                  {match.setStarts.map((t) => <i key={t} className="set-start" style={{ left: at(t) }} />)}
                </div>
                {result.maybe.length > 0 && <p className="hint">{result.maybe.length === 1 ? "1 more is probably not a rally. It comes as a question in your list, where you watch it and say" : `${result.maybe.length} more are probably not rallies. They come as questions in your list, where you watch them and say`} yes or no: {result.maybe.slice(0, 30).map((r) => go(r.serve))}</p>}
                <label className="stack">
                  <span>Sensitivity</span>
                  <input type="range" min={0.3} max={1.6} step={0.05} value={1.9 - threshold} onChange={(e) => setThreshold(1.9 - +e.target.value)} />
                  <small className="ends"><span>Fewer false rallies</span><span>Fewer missed rallies</span></small>
                </label>
                {older}
                {result.waiting.length > 0 && (
                  <p className="notice">The teams were ready but no rally was found here, so have a look: {result.waiting.slice(0, 30).map(go)}</p>
                )}
                {result.cameraMoved.length > 0 && (
                  <p className="notice">The camera seems to have moved around {result.cameraMoved.map(go)}. Go there and adjust the court, or rallies after that may be wrong.</p>
                )}
                {mine > 0 && (
                  <fieldset>
                    <legend>This match already has {plural(mine)}</legend>
                    {fresh + unsure > 0 && (
                      <label className="choice"><input type="radio" name="how" checked={how === "add"} onChange={() => setChoice("add")} />
                        <span>{fresh ? `Add the ${fresh} new ${fresh === 1 ? "one" : "ones"}${unsure ? ` and ${questions(unsure)}` : ""}` : `Only add the ${questions(unsure)}`}<small>Your {plural(mine)} stay exactly as they are</small></span></label>
                    )}
                    <label className="choice"><input type="radio" name="how" checked={how === "replace"} onChange={() => setChoice("replace")} />
                      <span>Replace all {mine} with the {result.rallies.length} found<small>Your corrections are lost, but Undo brings them back</small></span></label>
                    {!fresh && <p className="hint">No new rallies were found: every one is already in your list.</p>}
                  </fieldset>
                )}
              </div>
              <footer>
                <button onClick={() => ref.current!.close()}>{mine ? "Change nothing" : "Cancel"}</button>
                <button className="primary" disabled={!result.rallies.length || !how} onClick={apply}>{how === "add" ? `Add ${fresh ? plural(fresh) : questions(unsure)}` : mine ? "Replace rallies" : `Use ${result.rallies.length === 1 ? "this rally" : `these ${result.rallies.length} rallies`}`}</button>
              </footer>
            </>
          ) : (
            <>
              <div className="body">
                {trouble}
                {helped && joined!.compared[0].stats && <Comparison of="Camera" rows={joined!.compared} />}
                {s ? (
                  <>
                    <p>{helped && <strong>{together ? "All cameras. " : "Main camera. "}</strong>}How the search compares with the {plural(s.compared)} in your list. Correct your list first: any mistake in it counts against the search.</p>
                    <table>
                      <tbody>
                        <tr><th>Found</th><td>{s.found} of {s.compared}</td></tr>
                        <tr><th>Missed</th><td>{s.missed.length ? s.missed.slice(0, 60).map(go) : "None"}</td></tr>
                        <tr><th>Not in your list</th><td>{s.extra.length ? s.extra.slice(0, 60).map(go) : "None"}</td></tr>
                        <tr><th>Start off by</th><td>{s.startError.toFixed(2)} s typical, {s.worstStart.toFixed(1)} s at worst</td></tr>
                        <tr><th>End off by</th><td>{s.endError.toFixed(2)} s typical, {s.worstEnd.toFixed(1)} s at worst</td></tr>
                      </tbody>
                    </table>
                  </>
                ) : <p>Once this match has rallies that you've checked, this page shows how well the search did.</p>}
                {older}
                {s && models.length > 0 && (
                  <section className="trial">
                    <h3>Ball models</h3>
                    <p>RallyCut follows the ball with two models that make different mistakes, and puts their rallies together.</p>
                    <Comparison of="Main camera" rows={models} />
                  </section>
                )}
                <p className="hint" role="status">{savedTo ? <>Report saved: <button className="link path" title="Show it in the file explorer" onClick={() => showInFolder(savedTo).catch(() => setError("Couldn't open the folder. The report may have been moved."))}>{savedTo}</button></> : shared || "Share the report to help improve the search. It has times, names, and ball and player positions, but no video or sound."}</p>
                {error && <p className="notice" role="alert">{error}</p>}
              </div>
              <footer><button onClick={copy}>Copy results</button><button className="primary" onClick={saveReport}>Save report</button></footer>
            </>
          )}
        </>
      )}
    </dialog>
  );
}
