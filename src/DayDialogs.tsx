import { useEffect, useState, type ReactNode } from "react";
import { api, message } from "./api";
import { Dialog } from "./Dialog";
import { bytes } from "./files";
import { count } from "./MatchRow";
import { exportKey } from "./state";
import type { Match, Project, Space, TidyPlan, Versions } from "./types";

/** What would be lost with the footage: matches without a finished video as they are now. */
export function unfinished(p: Project, exported: string[]): { match: Match; why: string }[] {
  return p.matches.flatMap((match) => {
    const why = !match.exported ? "never exported" : !exported.includes(match.id) ? "its exported video is gone" : match.exported.key !== exportKey(match, p) ? "changed since its export" : "";
    return why ? [{ match, why }] : [];
  });
}

/** What a day takes up, and what can go. */
export function SpaceDialog({ path, project, others, onClose }: { path: string; project: Project; others: string[]; onClose: () => void }) {
  const [space, setSpace] = useState<Space | null>(null);
  const [asked, setAsked] = useState<"footage" | "previews" | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const load = () => api.space(path, others).then(setSpace, (e) => setError(message(e)));
  useEffect(() => { void load(); }, []);
  const ask = (what: "footage" | "previews") => { setAsked(what); setSure(false); setDone(""); setError(""); };
  const free = async () => {
    setBusy(true);
    setError("");
    try {
      const n = await api.free(path, others, asked!);
      setDone(n ? `${bytes(n)} moved to the Recycle Bin. Empty it to get the space back.` : "Nothing was deleted.");
      setAsked(null);
    } catch (e) {
      setError(message(e));
    }
    await load();
    setBusy(false);
  };
  const own = space?.footage.filter((f) => !f.usedBy) ?? [];
  const shared = space?.footage.filter((f) => f.usedBy) ?? [];
  const sum = (list: { bytes: number }[]) => list.reduce((n, f) => n + f.bytes, 0);
  const open = space ? unfinished(project, space.exported) : [];
  const cameras = [...new Set(own.map((f) => f.camera))];
  const row = (name: string, size: number, detail: ReactNode, button?: ReactNode) => (
    <tr><th>{name}<small>{detail}</small></th><td>{size ? bytes(size) : "–"}</td><td>{button}</td></tr>
  );
  // Without a finished video or another copy, deleting can't be made up for.
  const risky = asked === "footage" ? open.length > 0 || !project.matches.length : (space?.lost ?? 0) > 0;
  return (
    <Dialog title={`Space used by ${project.name}`} className="files" onClose={onClose}>
      {!space && !error && <p className="hint">Adding it up…</p>}
      {space && (
        <table className="space"><tbody>
          {row("Footage", sum(space.footage), space.footage.length ? cameras.length > 1 ? cameras.map((c) => `${c}: ${bytes(sum(own.filter((f) => f.camera === c)))}`).join(", ") : "Needed to export" : space.lost ? "Already deleted or moved" : "No videos yet",
            own.length > 0 && <button disabled={busy} onClick={() => ask("footage")}>Delete…</button>)}
          {row("Previews", space.previews, "For watching and searching here", space.previews > 0 && <button disabled={busy} onClick={() => ask("previews")}>Delete…</button>)}
          {row("Search results", space.search, "Small, so they stay")}
          {space.exports > 0 && row("Exports", space.exports, "Your finished videos")}
        </tbody></table>
      )}
      {asked === "footage" && space && (
        <div className="notice ask" role="alert">
          <strong>Delete {count(own.length, "original video")}, {bytes(sum(own))}?</strong>
          {open.length > 0
            ? <><p>You couldn't export {open.length === 1 ? "this match" : "these matches"} any more:</p><ul>{open.map(({ match, why }) => <li key={match.id}>{match.name || "Unnamed match"}, {why}</li>)}</ul></>
            : project.matches.length ? <p>Every match has a finished video. You can't export them again or change those videos afterwards.</p>
            : <p>No match is marked in this project yet, so nothing of this day was exported.</p>}
          <p>{space.previews ? "You can still watch the previews, and your corrections stay." : "There are no previews either, so only your corrections would be left of this day."}</p>
          {shared.length > 0 && <p>{count(shared.length, "video")} stay{shared.length === 1 ? "s" : ""}, because {shared[0].usedBy} uses {shared.length === 1 ? "it" : "them"} too.</p>}
          <details><summary>Which files?</summary><ul>{own.map((f) => <li key={f.path}>{f.path}</li>)}</ul></details>
        </div>
      )}
      {asked === "previews" && space && (
        <div className="notice ask" role="alert">
          <strong>Delete the previews, {bytes(space.previews)}?</strong>
          <p>{space.lost ? `The original footage of ${count(space.lost, "video")} isn't there, so the preview is the only copy left.` : "RallyCut can make them again from the footage, which takes as long as the first time. Your corrections and the search results stay."}</p>
        </div>
      )}
      {asked && (
        <>
          {risky && <label className="check"><span className="row"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />I don't need {asked === "footage" ? "to export from this footage again" : "to watch this footage again"}</span></label>}
          <p className="hint">They go to the Recycle Bin. Windows asks you first if something is too large for it, because that is deleted for good.</p>
          <div className="row"><button disabled={busy} onClick={() => setAsked(null)}>Keep them</button><button disabled={busy || (risky && !sure)} onClick={free}>{busy ? "Deleting…" : "Move to the Recycle Bin"}</button></div>
        </>
      )}
      {done && <p role="status">{done}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
    </Dialog>
  );
}

const when = (at: number) => new Date(at * 1000).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Earlier versions of the corrections. */
export function VersionsDialog({ name, versions, action, onUse, onClose }: { name: string; versions: Versions | null; action: string; onUse: (file: string) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const use = async (file: string) => {
    setBusy(true);
    setError("");
    try { await onUse(file); } catch (e) { setError(message(e)); }
    setBusy(false);
  };
  return (
    <Dialog title={`Versions of ${name}`} className="files" onClose={onClose}>
      <p className="hint">{versions ? "RallyCut keeps your corrections outside the folder of the day, so they survive if it is deleted. The videos aren't included." : "There are no earlier versions yet. RallyCut keeps some while you work."}</p>
      {versions && (
        <table className="versions"><tbody>
          {versions.list.map((v, i) => (
            <tr key={v.file}><th>{when(v.at)}{i === 0 && <small>Last saved</small>}</th><td>{count(v.matches, "match", "matches")}, {count(v.rallies, "rally", "rallies")}</td><td><button disabled={busy} onClick={() => use(v.file)}>{action}</button></td></tr>
          ))}
        </tbody></table>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
    </Dialog>
  );
}

/** Moves an older project into the folders that new ones have. */
export function TidyDialog({ path, project, others, onDone, onClose }: { path: string; project: Project; others: string[]; onDone: (path: string) => void; onClose: () => void }) {
  const [plan, setPlan] = useState<TidyPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { api.tidyPlan(path, others).then(setPlan, (e) => setError(message(e))); }, []);
  const tidy = async () => {
    setBusy(true);
    setError("");
    try { onDone(await api.tidy(path, others)); } catch (e) { setError(message(e)); setBusy(false); }
  };
  const into = (folder: string) => plan!.moves.filter((m) => m.into.startsWith(folder)).length;
  const cache = plan?.moves.some((m) => m.name === "Cache" && !m.into);
  return (
    <Dialog title={`Tidy up ${project.name}`} className="files" onClose={onClose}
      actions={<button className="primary" disabled={!plan || busy} onClick={tidy}>{busy ? "Moving…" : "Tidy up"}</button>}>
      {!plan && !error && <p className="hint">Looking at its files…</p>}
      {plan && (
        <>
          <p>{plan.new ? "RallyCut makes a folder for this day and moves its files into it:" : "RallyCut sorts the files of this day into folders, in the folder where they are:"}</p>
          <div className="tree">
            <strong>{plan.folder}</strong>
            <span>Footage<small>{into("Footage") ? count(into("Footage"), "video") : "No videos to move"}</small></span>
            <span>Exports<small>{into("Exports") ? count(into("Exports"), "file") : "Empty for now"}</small></span>
            <span>Reports<small>Empty for now</small></span>
            <span>Cache<small>{cache ? "Previews and search results" : "Empty for now"}</small></span>
          </div>
          {plan.stay.length > 0 && <div className="notice"><p>{count(plan.stay.length, "video")} stay{plan.stay.length === 1 ? "s" : ""} in place:</p><ul>{plan.stay.map(([p, why]) => <li key={p}>{p}, {why}</li>)}</ul></div>}
          <p className="hint">Other programs that use these videos, like Premiere Pro, will ask where they went. If something can't be moved, everything goes back to its place.</p>
        </>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
    </Dialog>
  );
}
