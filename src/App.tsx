import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { Editor } from "./Editor";
import { fileName, Home } from "./Home";
import { wantsCard } from "./CardDialog";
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

export function App() {
  const [doc, setDoc] = useState<{ path: string; project: Project; match?: string } | null>(null);
  const [error, setError] = useState("");
  const [ffmpeg, setFfmpeg] = useState(true);
  // Lets an update wait until the open project is safely on disk.
  const save = useRef(async () => {});
  const [recent, setRecent] = useState(readRecent);

  useEffect(() => {
    if (!wantsCard()) api.engine(false).catch(() => {});
    api.check().then((c) => setFfmpeg(c.ffmpeg), (e) => setError(message(e)));
  }, []);

  const remember = (list: string[]) => {
    setRecent(list);
    try {
      localStorage.setItem(RECENT, JSON.stringify(list));
    } catch { /* only a convenience */ }
  };
  const show = (path: string, project: Project, match?: string) => {
    remember([path, ...recent.filter((r) => r !== path)].slice(0, 12));
    setError("");
    setDoc({ path, project, match });
  };
  const open = async (path: string | null, match?: string) => {
    if (!path) return;
    try {
      show(path, await api.open(path), match);
    } catch (e) {
      setError(message(e));
    }
  };
  const find = async (lost: string) => {
    const path = await pick.openProject();
    if (!path) return;
    try {
      const project = await api.open(path);
      remember([path, ...recent.filter((r) => r !== path && r !== lost)]);
      setError("");
      setDoc({ path, project });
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
        <Editor key={doc.path} path={doc.path} initial={doc.project} first={doc.match} saveRef={save} onClose={() => setDoc(null)} />
        {updater}
      </>
    );
  }
  return (
    <>
      <Home recent={recent} error={error} ffmpeg={ffmpeg} onOpen={open} onNew={create} onPick={async () => open(await pick.openProject())} onFind={find} onRemove={(path) => remember(recent.filter((r) => r !== path))} />
      {updater}
    </>
  );
}
