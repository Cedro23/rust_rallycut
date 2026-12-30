import { useEffect, useState } from "react";
import { api, message, showInFolder } from "./api";
import { names } from "./board";
import { CourtLines } from "./Court";
import { clock, dayLength, locate } from "./edit";
import { Icon, IconButton } from "./Icons";
import { results, state } from "./state";
import type { Match, Project } from "./types";
import { version } from "../package.json";

export const fileName = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.rallycut$/i, "");
type Open = (path: string, match?: string) => void;

const filmed = (p: Project) => {
  const d = new Date(p.sources[0]?.created ?? "");
  return Number.isNaN(+d) ? null : d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The whole match at a glance: every rally where it was played, and where the sets begin. */
function Pattern({ match }: { match: Match }) {
  const x = (t: number) => ((t - match.start) / (match.end - match.start)) * 1000;
  return (
    <svg className="pattern" viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">
      {match.rallies.map((r) => <rect key={r.id} className={r.flagged ? "flagged" : ""} x={x(r.serve)} width={Math.max(1.5, x(r.dead) - x(r.serve))} y={1} height={8} />)}
      {match.setStarts.map((t) => <rect key={t} className="set-start" x={x(t) - 1} width={2} y={0} height={10} />)}
    </svg>
  );
}

function MatchRow({ match, onOpen }: { match: Match; onOpen: () => void }) {
  const s = state(match);
  const sets = results(match);
  const teams = names(match);
  const won = [0, 1].map((t) => sets.filter((p) => p && p[t] > p[1 - t]).length);
  return (
    <button className="match-row" onClick={onOpen}>
      <span className="match-name"><strong>{match.name || "Unnamed match"}</strong><small>{match.rallies.length ? `${count(match.rallies.length, "rally", "rallies")} in ${clock(match.end - match.start)}` : clock(match.end - match.start)}</small></span>
      {sets.some(Boolean) ? (
        <span className="sets">
          {teams.map((name, t) => (
            <span key={t} className={won[t] > won[1 - t] ? "won" : ""}>
              <i>{name}</i>
              {sets.map((p, i) => <b key={i} className={p && p[t] > p[1 - t] ? "won" : ""}>{p ? p[t] : "?"}</b>)}
            </span>
          ))}
        </span>
      ) : <span />}
      {match.rallies.length > 0 ? <Pattern match={match} /> : <span className="pattern none" />}
      <span className={`state${s.ready ? " ready" : ""}`}><Icon name={s.ready ? "check" : "next"} size={18} />{s.text}</span>
    </button>
  );
}

/** A moment of play, or the marked court while there's no preview to take it from. */
function Still({ path, project }: { path: string; project: Project }) {
  const [url, setUrl] = useState("");
  const played = project.matches.find((m) => m.rallies.length);
  const court = project.matches.find((m) => m.courts.length)?.courts[0];
  useEffect(() => {
    // The middle of the longest rally is a good bet for a lively picture.
    const best = played?.rallies.reduce((a, b) => (b.dead - b.serve > a.dead - a.serve ? b : a));
    const at = locate(project, best ? (best.serve + best.dead) / 2 : project.matches[0]?.start ?? 0);
    let current = true;
    if (at) api.still(path, project.sources[at.index], at.local).then((u) => current && setUrl(u), () => {});
    return () => { current = false; };
  }, [path]);
  return (
    <span className="still">
      {url ? <img src={url} alt="" /> : court && <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="court"><CourtLines corners={court.corners} /></svg>}
    </span>
  );
}

function Day({ path, latest, onOpen, onRemove, onFind }: { path: string; latest: boolean; onOpen: Open; onRemove: () => void; onFind: () => void }) {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api.open(path).then((p) => current && setProject(p), (e) => current && setError(message(e)));
    return () => { current = false; };
  }, [path]);
  const next = project?.matches.find((m) => !state(m).ready);
  const date = project && filmed(project);
  if (error) {
    return (
      <section className="day lost">
        <div className="day-text">
          <h2>{fileName(path)}</h2>
          <p className="warn">{error.startsWith("Can't open") ? "This project isn't there any more. It may have been moved, or its drive isn't connected." : error}</p>
          <small>{path}</small>
          <div className="row"><button onClick={onFind}>Look for it…</button><button onClick={onRemove}>Remove from this list</button></div>
        </div>
      </section>
    );
  }
  return (
    <section className={`day${latest ? " latest" : ""}`} aria-label={fileName(path)}>
      <button className="cover" disabled={!project} aria-label={`Open ${project?.name ?? fileName(path)}`} onClick={() => onOpen(path, next?.id)}>
        {project ? <Still path={path} project={project} /> : <span className="still" />}
      </button>
      <div className="day-text">
        <div className="day-head">
          <div>
            <h2>{project?.name || fileName(path)}</h2>
            <p className="hint">{!project ? "Opening…" : !project.sources.length ? "No videos yet" : <>{date && `${date}, `}{clock(dayLength(project))} in {count(project.sources.length, "video")}</>}</p>
          </div>
          <IconButton icon="folder" name="Show in folder" onClick={() => showInFolder(path).catch(() => {})} />
          <IconButton icon="close" name="Remove from this list" onClick={onRemove} />
        </div>
        {project && (project.matches.length
          ? <div className="matches">{project.matches.map((m) => <MatchRow key={m.id} match={m} onOpen={() => onOpen(path, m.id)} />)}</div>
          : <p className="hint">{project.sources.length ? "Its matches aren't marked yet." : "Add the videos of the day to begin."}</p>)}
        {project && latest && (
          <button className="with-icon primary continue" onClick={() => onOpen(path, next?.id)}>
            {next ? `Continue with ${next.name || "the match"}` : "Open the day"}
          </button>
        )}
      </div>
    </section>
  );
}

export function Home({ recent, error, ffmpeg, onOpen, onNew, onPick, onFind, onRemove }: {
  recent: string[];
  error: string;
  ffmpeg: boolean;
  onOpen: Open;
  onNew: () => void;
  onPick: () => void;
  /** Choose where a project went that can't be opened. */
  onFind: (path: string) => void;
  onRemove: (path: string) => void;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !ffmpeg) return;
      const run = { n: onNew, o: onPick }[e.key.toLowerCase()];
      if (run) { e.preventDefault(); run(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <main className="home">
      <div className="home-bar">
        <h1>RallyCut</h1>
        <small>{version}</small>
        <span className="grow" />
        <button className="with-icon" onClick={onPick} disabled={!ffmpeg} title="Ctrl O"><Icon name="folder" />Open project</button>
        <button className="with-icon" onClick={onNew} disabled={!ffmpeg} title="Ctrl N"><Icon name="plus" />New project</button>
      </div>
      {!ffmpeg && <div className="notice"><strong>FFmpeg is missing.</strong> Run <code>winget install Gyan.FFmpeg</code> in a terminal, then restart RallyCut.</div>}
      {error && <div className="notice" role="alert">{error}</div>}
      {recent.length ? (
        <>
          {recent.map((path, i) => <Day key={path} path={path} latest={i === 0} onOpen={ffmpeg ? onOpen : () => {}} onRemove={() => onRemove(path)} onFind={() => onFind(path)} />)}
        </>
      ) : (
        <section className="first">
          <h2>From a day of filming to one video per match</h2>
          <ol>
            <li><strong>Add the videos of the day</strong><span>One project holds all of them, with all their matches. The originals are never changed.</span></li>
            <li><strong>Mark the court and find the rallies</strong><span>RallyCut follows the ball and marks each rally, from the serve to the dead ball.</span></li>
            <li><strong>Check, then export</strong><span>You get a video without the waiting, with the score and chapters for each set.</span></li>
          </ol>
          <button className="with-icon primary" onClick={onNew} disabled={!ffmpeg}><Icon name="plus" />Create your first project</button>
        </section>
      )}
    </main>
  );
}
