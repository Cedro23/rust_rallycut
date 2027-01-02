import { useEffect, useRef, useState } from "react";
import { api, message, pick, showInFolder } from "./api";
import { CourtLines } from "./Court";
import { clock, dayLength, locate } from "./edit";
import { SpaceDialog, TidyDialog, VersionsDialog } from "./DayDialogs";
import { keepPlace, placeOf } from "./files";
import { Icon, IconButton, type IconName } from "./Icons";
import { count, MatchRow } from "./MatchRow";
import { nextMatch } from "./state";
import type { Project, Versions } from "./types";
import { version } from "../package.json";

export const fileName = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.rallycut$/i, "");
type Open = (path: string, match?: string) => void;

const filmed = (p: Project) => {
  const d = new Date(p.sources[0]?.created ?? "");
  return Number.isNaN(+d) ? null : d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};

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

/** Everything about the files of a day. */
function DayMenu({ tidy, onPick }: { tidy: boolean; onPick: (what: "folder" | "space" | "versions" | "tidy" | "remove") => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", away);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", away); };
  }, [open]);
  const item = (icon: IconName, name: string, detail: string, what: Parameters<typeof onPick>[0]) => (
    <button onClick={() => { setOpen(false); onPick(what); }}><Icon name={icon} /><span>{name}<small>{detail}</small></span></button>
  );
  return (
    <div ref={box} className="day-menu">
      <IconButton icon="more" name="More" aria-expanded={open} onClick={() => setOpen((o) => !o)} />
      {open && (
        <div className="menu">
          {item("folder", "Show in folder", "Opens the file explorer", "folder")}
          {item("disk", "Free up space", "What it takes up, and what can go", "space")}
          {item("clock", "Earlier versions", "Go back to older corrections", "versions")}
          {!tidy && item("tidy", "Tidy up this project", "One folder for everything of this day", "tidy")}
          {item("close", "Remove from this list", "Its files stay", "remove")}
        </div>
      )}
    </div>
  );
}

function Day({ path, latest, others, onOpen, onRemove, onFind, onMoved }: { path: string; latest: boolean; others: string[]; onOpen: Open; onRemove: () => void; onFind: () => void; /** The project file is somewhere else now. */ onMoved: (path: string) => void }) {
  const [tidy, setTidy] = useState(true);
  const [dialog, setDialog] = useState<"space" | "versions" | "tidy" | null>(null);
  const [versions, setVersions] = useState<Versions | null>(null);
  const [note, setNote] = useState("");
  /** Goes up when the files of the same path are different ones. */
  const [round, setRound] = useState(0);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api.open(path).then((p) => current && setProject(p), (e) => {
      if (!current) return;
      setError(message(e));
      api.versions(path).then((v) => current && setVersions(v), () => {});
    });
    api.isTidy(path).then((t) => current && setTidy(t), () => {});
    return () => { current = false; };
  }, [path, round]);
  const next = project && nextMatch(project);
  const date = project && filmed(project);
  const choose = async (what: "folder" | "space" | "versions" | "tidy" | "remove") => {
    setNote("");
    if (what === "folder") return showInFolder(path).catch(() => setNote("Couldn't open the folder."));
    if (what === "remove") return onRemove();
    if (what === "versions") setVersions(await api.versions(path).catch(() => null));
    setDialog(what);
  };
  /** The project is at `to` now, which can be where it was. */
  const settled = (to: string) => {
    setDialog(null);
    setError("");
    setRound((r) => r + 1);
    onMoved(to);
  };
  const goBack = async (file: string) => {
    await api.restore(path, versions!.key, file);
    setProject(await api.open(path));
    setDialog(null);
    setNote("Went back to that version. The one before is kept under Earlier versions.");
  };
  const bringBack = async (file: string) => {
    const place = await pick.folder(placeOf(path));
    if (!place) return;
    const to = await api.restore(path, versions!.key, file, place);
    keepPlace(place);
    settled(to);
  };
  if (error) {
    return (
      <section className="day lost">
        <div className="day-text">
          <h2>{fileName(path)}</h2>
          <p className="warn">{error.startsWith("Can't open") ? "This project isn't there any more. It may have been moved, or its drive isn't connected." : error}</p>
          <small>{path}</small>
          <div className="row wrap"><button onClick={onFind}>Look for it…</button>{versions && <button onClick={() => setDialog("versions")}>Bring back my corrections…</button>}<button onClick={onRemove}>Remove from this list</button></div>
        </div>
        {dialog === "versions" && versions && <VersionsDialog name={versions.name} versions={versions} action="Bring back" onUse={bringBack} onClose={() => setDialog(null)} />}
      </section>
    );
  }
  return (
    <section className={`day${latest ? " latest" : ""}`} aria-label={fileName(path)}>
      <button className="cover" disabled={!project} aria-label={`Open ${project?.name ?? fileName(path)}`} onClick={() => onOpen(path, next?.id)}>
        {project ? <Still key={round} path={path} project={project} /> : <span className="still" />}
      </button>
      <div className="day-text">
        <div className="day-head">
          <div>
            <h2>{project?.name || fileName(path)}</h2>
            <p className="hint">{!project ? "Opening…" : !project.sources.length ? "No videos yet" : <>{date && `${date}, `}{clock(dayLength(project))} in {count(project.sources.length, "video")}</>}</p>
          </div>
          {project && <DayMenu tidy={tidy} onPick={choose} />}
        </div>
        {note && <p role="status">{note}</p>}
        {project && (project.matches.length
          ? <div className="matches">{project.matches.map((m) => <MatchRow key={m.id} project={project} match={m} onOpen={() => onOpen(path, m.id)} />)}</div>
          : <p className="hint">{project.sources.length ? "Its matches aren't marked yet." : "Add the videos of the day to begin."}</p>)}
        {project && latest && (
          <button className="with-icon primary continue" onClick={() => onOpen(path, next?.id)}>
            {next ? `Continue with ${next.name || "the match"}` : "Open the day"}
          </button>
        )}
      </div>
      {project && dialog === "space" && <SpaceDialog path={path} project={project} others={others} onClose={() => setDialog(null)} />}
      {project && dialog === "versions" && <VersionsDialog name={project.name} versions={versions} action="Go back" onUse={goBack} onClose={() => setDialog(null)} />}
      {project && dialog === "tidy" && <TidyDialog path={path} project={project} others={others} onDone={settled} onClose={() => setDialog(null)} />}
    </section>
  );
}

export function Home({ recent, error, ffmpeg, onOpen, onNew, onPick, onFind, onRemove, onMoved }: {
  recent: string[];
  error: string;
  ffmpeg: boolean;
  onOpen: Open;
  onNew: () => void;
  onPick: () => void;
  /** Choose where a project went that can't be opened. */
  onFind: (path: string) => void;
  onRemove: (path: string) => void;
  onMoved: (from: string, to: string) => void;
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
          {recent.map((path, i) => <Day key={path} path={path} latest={i === 0} onOpen={ffmpeg ? onOpen : () => {}} onRemove={() => onRemove(path)} onFind={() => onFind(path)} others={recent.filter((r) => r !== path)} onMoved={(to) => onMoved(path, to)} />)}
        </>
      ) : (
        <section className="first">
          <h2>From a day of filming to one video per match</h2>
          <ol>
            <li><strong>Add the videos of the day</strong><span>One folder holds all of them, with the finished matches. What is filmed is never changed.</span></li>
            <li><strong>Mark the court and find the rallies</strong><span>RallyCut follows the ball and marks each rally, from the serve to the dead ball.</span></li>
            <li><strong>Check, then export</strong><span>You get a video without the waiting, with the score and chapters for each set.</span></li>
          </ol>
          <button className="with-icon primary" onClick={onNew} disabled={!ffmpeg}><Icon name="plus" />Create your first project</button>
        </section>
      )}
    </main>
  );
}
