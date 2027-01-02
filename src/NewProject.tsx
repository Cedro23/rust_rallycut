import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { bytes, keepPlace, readPlace, type How } from "./files";
import { count } from "./MatchRow";
import { fileSafe } from "./ResultView";
import type { Project } from "./types";

const sizes = (info: { bytes: number } | null) => (info ? `, ${bytes(info.bytes)}` : "");

/** How videos get into the folder of their day. */
export function Arrival({ info, n, how, onHow }: { info: { bytes: number; sameDrive: boolean }; n: number; how: How; onHow: (h: How) => void }) {
  const them = n === 1 ? "it" : "them";
  const choice = (value: How, text: string, detail: string) => (
    <label className="choice"><input type="radio" name="arrival" checked={how === value} onChange={() => onHow(value)} /><span>{text}<small>{detail}</small></span></label>
  );
  return (
    <fieldset>
      <legend>{n === 1 ? "The video" : "The videos"}</legend>
      {info.sameDrive
        ? choice("move", `Move ${them} into the project's folder`, "Takes no time and no extra space")
        : choice("copy", `Copy ${them} into the project's folder`, `Needs ${bytes(info.bytes)} there. ${n === 1 ? "The original stays" : "The originals stay"} untouched`)}
      {choice("leave", `Leave ${them} where ${n === 1 ? "it is" : "they are"}`, info.sameDrive ? "Don't move or delete them later without telling RallyCut" : "That drive has to be connected whenever you export")}
    </fieldset>
  );
}

/** Asks that for videos added to a project that has a folder. */
export function ArrivalDialog({ path, paths, onAdd, onClose }: { path: string; paths: string[]; onAdd: (how: How) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<{ bytes: number; sameDrive: boolean } | null>(null);
  const [how, setHow] = useState<How>("leave");
  useEffect(() => {
    api.files(path, paths).then((f) => { setInfo(f); setHow(f.sameDrive ? "move" : "copy"); ref.current?.showModal(); }, () => onAdd("leave"));
  }, []);
  return (
    <dialog ref={ref} className="files" onClose={onClose} aria-label="Add videos">
      <h2>Add {count(paths.length, "video")}{sizes(info)}</h2>
      {info && <Arrival info={info} n={paths.length} how={how} onHow={setHow} />}
      <div className="row end"><button onClick={() => ref.current!.close()}>Cancel</button><button className="primary" autoFocus onClick={() => onAdd(how)}>Add</button></div>
    </dialog>
  );
}

const today = () => new Date().toLocaleDateString("sv-SE");

export function NewProject({ recent, onCreated, onClose }: { recent: string[]; onCreated: (path: string, project: Project, arriving?: { paths: string[]; how: How }) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(`${today()} `);
  const [typed, setTyped] = useState(false);
  const [place, setPlace] = useState(() => readPlace(recent));
  const [paths, setPaths] = useState<string[]>([]);
  const [info, setInfo] = useState<{ bytes: number; sameDrive: boolean } | null>(null);
  const [how, setHow] = useState<How>("move");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current!.showModal();
    field.current!.focus();
    field.current!.setSelectionRange(name.length, name.length);
  }, []);
  useEffect(() => {
    if (!paths.length || !place) return setInfo(null);
    let current = true;
    api.files(place, paths).then((f) => { if (current) { setInfo(f); setHow((h) => (h === "leave" ? h : f.sameDrive ? "move" : "copy")); } }, (e) => current && setError(message(e)));
    return () => { current = false; };
  }, [place, paths]);

  const choosePlace = async () => {
    const p = await pick.folder(place || undefined);
    if (p) { setPlace(p); setError(""); }
  };
  const chooseVideos = async () => {
    const p = await pick.videos();
    if (!p?.length) return;
    setPaths(p);
    setError("");
    if (typed) return;
    // The day of filming is a better name than today.
    const first = await api.probe(p).then((s) => s[0]?.created, () => null);
    const d = first ? new Date(first) : null;
    if (d && !Number.isNaN(+d)) setName((n) => n.replace(/^\d{4}-\d\d-\d\d/, d.toLocaleDateString("sv-SE")));
  };
  const create = async () => {
    setBusy(true);
    setError("");
    const project: Project = { version: 1, name: name.trim(), sources: [], matches: [], margins: { before: 2, after: 1.5 } };
    try {
      const path = await api.create(place, project);
      keepPlace(place);
      onCreated(path, project, paths.length ? { paths, how } : undefined);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  };
  const ready = !!name.trim() && !!place && !busy;
  return (
    <dialog ref={ref} className="files" onClose={onClose} aria-label="New project">
      <h2>New project</h2>
      <form onSubmit={(e) => { e.preventDefault(); if (ready) void create(); }}>
        <label className="stacked">Name
          <input ref={field} value={name} placeholder="AVL Day 4" onChange={(e) => { setName(e.target.value); setTyped(true); }} />
        </label>
        <div className="stacked">Where
          <div className="row between"><span className="path">{place || <span className="hint">Choose the folder that holds all your days</span>}</span><button type="button" onClick={choosePlace}>{place ? "Change" : "Choose"}</button></div>
        </div>
        <div className="stacked">Videos of the main camera
          <div className="row between"><span>{paths.length ? `${count(paths.length, "video")}${sizes(info)}` : <span className="hint">You can also add them later</span>}</span><button type="button" onClick={chooseVideos}>{paths.length ? "Change" : "Choose"}</button></div>
        </div>
        {info && <Arrival info={info} n={paths.length} how={how} onHow={setHow} />}
        {place && name.trim() && (
          <div className="tree" aria-label="What is created">
            <strong>{fileSafe(name.trim())}</strong>
            <span>Footage<small>The original videos, by camera</small></span>
            <span>Exports<small>Finished matches and thumbnails</small></span>
            <span>Reports<small>Files to send and share</small></span>
            <span>Cache<small>Previews and search results</small></span>
          </div>
        )}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="row end"><button type="button" onClick={() => ref.current!.close()}>Cancel</button><button className="primary" disabled={!ready}>Create project</button></div>
      </form>
    </dialog>
  );
}
