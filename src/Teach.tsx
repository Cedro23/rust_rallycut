import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { api, message, pick, showInFolder } from "./api";
import { clock } from "./edit";
import { Icon } from "./Icons";
import type { Match, Moment, Project } from "./types";

const FRAMES = 9; // three by three in one picture, the moment itself is in the middle
const MIDDLE = 4;
const LENS = 200;
const ZOOM = 4;

/** Shows moments of the match one by one, where the user clicks the ball. */
export function Teach({ path, project, match, onClose }: { path: string; project: Project; match: Match; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lens = useRef<HTMLCanvasElement>(null);
  const [moments, setMoments] = useState<Moment[] | null>(null);
  const [index, setIndex] = useState(0);
  const [sheet, setSheet] = useState<{ index: number; image: HTMLImageElement } | null>(null);
  const [frame, setFrame] = useState(0);
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedTo, setSavedTo] = useState("");
  const pictures = useRef(new Map<number, Promise<HTMLImageElement>>());
  const storing = useRef<Promise<unknown>>(Promise.resolve());

  const moment = moments?.[index];
  const answered = moments?.filter((m) => m.answer).length ?? 0;
  const image = sheet?.index === index ? sheet.image : null;
  const still = !!image && frame === FRAMES;

  useEffect(() => {
    dialog.current!.showModal();
    api.teach(path, project, match.id).then((list) => {
      const first = list.findIndex((m) => !m.answer);
      setMoments(list);
      setIndex(first < 0 ? list.length : first);
      if (!list.length) setError("There's nothing to show for this match.");
    }, (e) => setError(message(e)));
  }, []);

  const load = useCallback((i: number) => {
    const m = moments?.[i];
    if (!m) return null;
    let p = pictures.current.get(i);
    if (!p) {
      p = api.teachPicture(path, project, match.id, m).then(async (url) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      });
      p.catch(() => pictures.current.delete(i));
      pictures.current.set(i, p);
      // These are large, so only the ones close by are kept.
      for (const k of pictures.current.keys()) if (Math.abs(k - i) > 4) pictures.current.delete(k);
    }
    return p;
  }, [moments?.length]);

  useEffect(() => {
    let current = true;
    setFrame(0);
    load(index)?.then((image) => {
      if (!current) return;
      setError("");
      setSheet({ index, image });
      load(index + 1)?.then(() => load(index + 2), () => {});
    }, (e) => current && setError(message(e)));
    return () => { current = false; };
  }, [index, load]);

  // Plays the nine frames once, then stays on the moment itself.
  useEffect(() => {
    if (!image || frame >= FRAMES) return;
    const id = setTimeout(() => setFrame(frame + 1), 75);
    return () => clearTimeout(id);
  }, [image, frame]);

  const tile = frame >= FRAMES ? MIDDLE : frame;
  useEffect(() => {
    if (!image || !canvas.current) return;
    const [w, h] = [image.naturalWidth / 3, image.naturalHeight / 3];
    canvas.current.width = w;
    canvas.current.height = h;
    canvas.current.getContext("2d")!.drawImage(image, (tile % 3) * w, Math.floor(tile / 3) * h, w, h, 0, 0, w, h);
  }, [image, tile]);
  useEffect(() => {
    if (!still || !mouse || !lens.current) return;
    const c = lens.current.getContext("2d")!;
    const box = canvas.current!.getBoundingClientRect();
    const scale = canvas.current!.width / box.width;
    const part = (LENS / ZOOM) * scale;
    const dpr = window.devicePixelRatio || 1;
    lens.current.width = lens.current.height = LENS * dpr;
    c.scale(dpr, dpr);
    c.fillStyle = "#0b0d10";
    c.fillRect(0, 0, LENS, LENS);
    c.drawImage(canvas.current!, (mouse.x - box.left) * scale - part / 2, (mouse.y - box.top) * scale - part / 2, part, part, 0, 0, LENS, LENS);
    // A ring instead of a cross, so that the ball stays visible.
    for (const [color, width] of [["#000a", 3], ["#fff", 1]] as const) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.beginPath();
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        c.moveTo(LENS / 2 + x * 26, LENS / 2 + y * 26);
        c.lineTo(LENS / 2 + x * 44, LENS / 2 + y * 44);
      }
      c.stroke();
    }
  });

  const answer = (a: Moment["answer"]) => {
    if (!moments || !moment || !still) return;
    const next = moments.map((m, i) => (i === index ? { ...m, answer: a } : m));
    setMoments(next);
    setIndex(index + 1);
    setSavedTo("");
    storing.current = storing.current.then(() => api.teachStore(path, project, match.id, next)).catch((e) => setError(message(e)));
  };
  const click = (e: PointerEvent) => {
    if (e.button !== 0) return;
    // While it plays, a click only stops it. Otherwise it would mark the wrong frame.
    if (!still) return setFrame(FRAMES);
    const box = canvas.current!.getBoundingClientRect();
    answer({ at: [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height] });
  };
  const move = (by: number) => moments && setIndex((i) => Math.min(moments.length, Math.max(0, i + by)));
  const onKey = (e: React.KeyboardEvent) => {
    const run = ({ h: () => answer("hidden"), " ": () => setFrame(0), arrowleft: () => move(-1), arrowright: () => move(1) } as Record<string, () => void>)[e.key.toLowerCase()];
    if (!run || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (!e.repeat || e.key.startsWith("Arrow")) run();
  };
  const save = async () => {
    const name = (match.name || "match").replace(/[<>:"/\\|?*]/g, "-");
    let out = await pick.reportFile(path, `${name} ball.zip`);
    if (!out) return;
    if (!/\.zip$/i.test(out)) out += ".zip";
    setSaving(true);
    setError("");
    try {
      await storing.current;
      await api.teachSave(path, project, match.id, moments!, out);
      setSavedTo(out);
    } catch (e) {
      setError(message(e));
    }
    setSaving(false);
  };

  const beside = (v: number, size: number) => (v + 28 + LENS > size ? v - 28 - LENS : v + 28);
  const at = moment?.answer && moment.answer !== "hidden" ? moment.answer.at : null;
  const finished = moments && moments.length > 0 && index >= moments.length;
  return (
    <dialog ref={dialog} className="teach" aria-label="Show it the ball" onClose={onClose} onKeyDown={onKey}>
      <div className="row between">
        <h2>Show it the ball</h2>
        {moments && moments.length > 0 && <span className="count">{finished ? "" : `Picture ${index + 1} of ${moments.length} · `}{answered} done</span>}
        <button onClick={() => dialog.current!.close()}>Close</button>
      </div>
      {finished ? (
        <div className="finished">
          <p>{answered === moments.length ? "All pictures are done." : `You've reached the end. ${moments.length - answered} pictures were skipped.`}</p>
          <button onClick={() => setIndex(Math.max(0, moments.findIndex((m) => !m.answer)))}>{answered === moments.length ? "Look at them again" : "Go to the skipped ones"}</button>
        </div>
      ) : (
        <div className="picture-box">
          <canvas ref={canvas} width={1280} height={720} className={still ? "" : "playing"} aria-label="Moment of the match" onPointerDown={click}
            onPointerMove={(e) => setMouse({ x: e.clientX, y: e.clientY })} onPointerLeave={() => setMouse(null)} />
          {still && at && <i className="ball-mark" style={{ left: `${at[0] * 100}%`, top: `${at[1] * 100}%` }} />}
          {!image && !error && <p className="loading">Loading…</p>}
        </div>
      )}
      {still && mouse && <canvas ref={lens} className="lens visible" style={{ width: LENS, height: LENS, left: beside(mouse.x, window.innerWidth), top: beside(mouse.y, window.innerHeight) }} />}
      <div className="row between">
        <div className="row">
          <button disabled={!index} onClick={() => move(-1)}>Back <kbd>←</kbd></button>
          <button disabled={!image} onClick={() => setFrame(0)}>Play again <kbd>Space</kbd></button>
          <button disabled={!still} aria-pressed={still && moment?.answer === "hidden"} className="toggle" onClick={() => answer("hidden")}>Can't see it <kbd>H</kbd></button>
        </div>
        <p className="hint">{moment && !finished ? <>Click the middle of this match's ball. {clock(moment.time - match.start)} in the match.</> : ""}</p>
        <button className="with-icon primary" disabled={!answered || saving} onClick={save}><Icon name="save" size={18} />{saving ? "Saving…" : "Save for training"}</button>
      </div>
      {error ? <p className="warn" role="alert">{error}</p>
        : savedTo ? <p className="hint" role="status">Saved: <button className="link path" title="Show it in the file explorer" onClick={() => showInFolder(savedTo).catch(() => setError("Couldn't open the folder. The file may have been moved."))}>{savedTo}</button></p>
        : <p className="hint">You can stop at any time, your answers are kept. The saved file has under a second of video for each picture, without sound.</p>}
    </dialog>
  );
}
