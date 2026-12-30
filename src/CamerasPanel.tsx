import { Icon, IconButton } from "./Icons";
import { films, viewCourtAt, type Held } from "./views";
import type { Job, Match, Project, View } from "./types";

const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** The cameras of the day: the main one, and extra ones that help to find the rallies. */
export function CamerasPanel({ project, match, time, previews, jobs, held, onAdd, onRename, onRemove, onMatchSound, onByHand, onNudge, onHold, onCourt, onClose }: {
  project: Project;
  match: Match | null;
  time: number;
  previews: Record<string, string>;
  jobs: Job[];
  held: Held | null;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  onMatchSound: (id: string) => void;
  onByHand: (id: string) => void;
  onNudge: (id: string, by: number) => void;
  onHold: (v: View) => void;
  onCourt: (id: string) => void;
  onClose: () => void;
}) {
  const one = (v: View) => {
    const job = jobs.findLast((j) => j.kind === "sync" && j.target === v.id);
    const matching = job?.status === "running" || job?.status === "queued";
    const waiting = [...project.sources, ...v.sources].filter((s) => !previews[s.id]).length;
    const matched = v.sources.filter((s) => v.links.some((l) => l.extra === s.id)).length;
    const here = match && films(project, v, match);
    const court = match && viewCourtAt(match, v.id, time);
    return (
      <section key={v.id} className="camera">
        <div className="row between">
          <input aria-label="Name of the camera" value={v.name} onChange={(e) => onRename(v.id, e.target.value)} />
          <IconButton icon="trash" name="Remove this camera" onClick={() => onRemove(v.id)} />
        </div>
        <p className="hint" role="status">
          {files(v.sources.length)}. {matching ? (waiting ? "Its sound is matched once the previews are ready." : `Matching its sound: ${Math.floor(job!.progress * 100)}%`)
            : v.manual ? "Lined up by hand."
            : !v.links.length ? "Not matched with the main camera yet."
            : matched < v.sources.length ? `Sound matched for ${matched} of them. The others share no sound with the main camera.` : "Matched with the main camera by its sound."}
        </p>
        {!matching && !v.links.length && (
          <>
            {job?.status === "done" && <p className="notice">Its sound couldn't be matched with the main camera. Line it up by hand instead.</p>}
            <div className="row">
              <button className={job?.status === "done" ? "" : "primary"} onClick={() => onMatchSound(v.id)}>{job?.status === "done" ? "Try again" : "Match by sound"}</button>
              <button className={job?.status === "done" ? "primary" : ""} onClick={() => onByHand(v.id)}>By hand</button>
            </div>
          </>
        )}
        {!matching && v.links.length > 0 && (
          <>
            {match && !here && <p className="hint">It didn't film this match.</p>}
            {match && here && (
              <button className={`with-icon${court ? "" : " primary"}`} onClick={() => onCourt(v.id)}><Icon name="court" />{court ? "Adjust its court" : "Mark its court for this match"}</button>
            )}
            <details open={v.manual}>
              <summary>Not in time with the main camera?</summary>
              <p className="hint">Go to a serve in this camera's picture and hold it. Then find the same moment in the main camera.</p>
              <button className={held?.view === v.id ? "primary" : ""} onClick={() => onHold(v)}>{held?.view === v.id ? "Same moment now" : "Hold its picture"}</button>
              <div className="row nudge"><span>Its picture</span>
                {[-1, -0.1, 0.1, 1].map((by) => <button key={by} onClick={() => onNudge(v.id, by)} aria-label={`${Math.abs(by)} seconds ${by < 0 ? "earlier" : "later"}`}>{by < 0 ? "−" : "+"}{Math.abs(by)} s</button>)}
              </div>
              <button onClick={() => onMatchSound(v.id)}>Match by sound again</button>
            </details>
          </>
        )}
      </section>
    );
  };
  return (
    <div className="settings">
      <div className="row between"><h2>Cameras</h2><IconButton icon="close" name="Close" onClick={onClose} /></div>
      <section className="camera">
        <h3>Main camera</h3>
        <p className="hint">{files(project.sources.length)}. It gives the time, the sound and the exported video.</p>
      </section>
      {project.views?.map(one)}
      <button className="with-icon" disabled={!project.sources.length} onClick={onAdd}><Icon name="plus" />Add a camera</button>
      <p className="hint">Choose all files that camera made that day. It has to stand behind one of the end lines, in the middle or in a corner, and see the whole court.</p>
      {!match && !!project.views?.length && <p className="hint">Open a match to mark its court for each camera.</p>}
    </div>
  );
}
