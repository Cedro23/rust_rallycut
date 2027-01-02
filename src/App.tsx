import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { Editor } from "./Editor";
import { Home } from "./Home";
import { wantsCard } from "./CardDialog";
import { Updater } from "./Updater";
import type { How } from "./files";
import { NewProject } from "./NewProject";
import type { Project } from "./types";

/** Videos that were chosen with a new project. */
type Arriving = { paths: string[]; how: How };

const RECENT = "rallycut.recent";
const readRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    return [];
  }
};

export function App() {
  const [doc, setDoc] = useState<{ path: string; project: Project; match?: string; arriving?: Arriving } | null>(null);
  const [naming, setNaming] = useState(false);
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
  const show = (path: string, project: Project, match?: string, arriving?: Arriving) => {
    remember([path, ...recent.filter((r) => r !== path)].slice(0, 12));
    setError("");
    setDoc({ path, project, match, arriving });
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
  const created = (path: string, project: Project, arriving?: Arriving) => {
    setNaming(false);
    show(path, project, undefined, arriving);
  };
  const moved = (from: string, to: string) => {
    remember(recent.map((r) => (r === from ? to : r)));
  };

  const updater = <Updater beforeInstall={() => save.current()} />;
  if (doc) {
    return (
      <>
        <Editor key={doc.path} path={doc.path} initial={doc.project} first={doc.match} arriving={doc.arriving} saveRef={save} onClose={() => setDoc(null)} />
        {updater}
      </>
    );
  }
  return (
    <>
      <Home recent={recent} error={error} ffmpeg={ffmpeg} onOpen={open} onNew={() => setNaming(true)} onPick={async () => open(await pick.openProject())} onFind={find} onRemove={(path) => remember(recent.filter((r) => r !== path))} onMoved={moved} />
      {naming && <NewProject recent={recent} onCreated={created} onClose={() => setNaming(false)} />}
      {updater}
    </>
  );
}
