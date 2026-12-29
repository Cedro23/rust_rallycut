import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { Editor } from "./Editor";
import { Updater } from "./Updater";
import type { Project } from "./types";

const RECENT = "rallycut.recent";
const readRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    return [];
  }
};
const fileName = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.rallycut$/i, "");

export function App() {
  const [doc, setDoc] = useState<{ path: string; project: Project } | null>(null);
  const [error, setError] = useState("");
  const [ffmpeg, setFfmpeg] = useState(true);
  // Lets an update wait until the open project is safely on disk.
  const save = useRef(async () => {});
  const [recent, setRecent] = useState(readRecent);

  useEffect(() => {
    api.check().then((c) => setFfmpeg(c.ffmpeg), (e) => setError(message(e)));
  }, []);

  const show = (path: string, project: Project) => {
    const list = [path, ...recent.filter((r) => r !== path)].slice(0, 6);
    setRecent(list);
    try {
      localStorage.setItem(RECENT, JSON.stringify(list));
    } catch { /* only a convenience */ }
    setError("");
    setDoc({ path, project });
  };
  const open = async (path: string | null) => {
    if (!path) return;
    try {
      show(path, await api.open(path));
    } catch (e) {
      setError(message(e));
    }
  };
  const create = async () => {
    let path = await pick.newProject();
    if (!path) return;
    if (!/\.rallycut$/i.test(path)) path += ".rallycut";
    const project: Project = { version: 1, name: fileName(path), sources: [], matches: [], margins: { before: 2, after: 1.5 } };
    try {
      await api.save(path, project);
      show(path, project);
    } catch (e) {
      setError(message(e));
    }
  };

  const updater = <Updater beforeInstall={() => save.current()} />;
  if (doc) {
    return (
      <>
        <Editor key={doc.path} path={doc.path} initial={doc.project} saveRef={save} onClose={() => setDoc(null)} />
        {updater}
      </>
    );
  }
  return (
    <main className="start">
      <h1>RallyCut</h1>
      <p>One project holds a full day of footage, with all its matches.</p>
      {!ffmpeg && (
        <div className="notice">
          <strong>FFmpeg is missing.</strong> Run <code>winget install Gyan.FFmpeg</code> in a terminal, then restart RallyCut.
        </div>
      )}
      <div className="row">
        <button className="primary" onClick={create} disabled={!ffmpeg}>New project</button>
        <button onClick={async () => open(await pick.openProject())} disabled={!ffmpeg}>Open project</button>
      </div>
      {error && <div className="notice" role="alert">{error}</div>}
      {recent.length > 0 && (
        <section>
          <h2>Recent</h2>
          {recent.map((r) => (
            <button key={r} className="recent" onClick={() => open(r)} disabled={!ffmpeg}>
              <span>{fileName(r)}</span>
              <small>{r}</small>
            </button>
          ))}
        </section>
      )}
      {updater}
    </main>
  );
}
