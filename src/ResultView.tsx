import { useEffect, useRef, useState } from "react";
import { api, message, pick } from "./api";
import { names } from "./board";
import { locate } from "./edit";
import { Icon, IconButton } from "./Icons";
import { coverTime, drawResult, picture, readLogo, readLogos, resultPicture, saveLogo, type Result } from "./result";
import type { Match, Project } from "./types";

type Logos = [HTMLImageElement | null, HTMLImageElement | null];
/** The thumbnail YouTube recommends, a bit larger so that it stays sharp. */
const THUMBNAIL = { width: 1920, height: 1080 };
/** Letters, digits and spaces only, for a file name. */
export const fileSafe = (name: string) => name.replace(/[<>:"/\\|?*]/g, "-");

/** What the end of the video needs, ready to draw. */
export function useResult(path: string, project: Project, match: Match, result: Result | null) {
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [logos, setLogos] = useState<Logos>([null, null]);
  const [version, setVersion] = useState(0);
  const full = useRef<{ time: number; image: Promise<HTMLImageElement | null> } | null>(null);
  const time = coverTime(match);
  const [a, b] = names(match);
  const load = (large: boolean) => {
    const at = locate(project, time);
    return at.index < 0 ? Promise.reject() : api.still(path, project.sources[at.index], at.local, large).then(picture);
  };
  useEffect(() => {
    if (!result) return;
    let current = true;
    // The small one is there at once, the sharp one from the original takes a moment.
    let sharp = false;
    load(false).then((p) => current && !sharp && setPhoto(p), () => {});
    const image = load(true).catch(() => null);
    full.current = { time, image };
    image.then((p) => { if (current && p) { sharp = true; setPhoto(p); } });
    return () => { current = false; };
  }, [time, !result]);
  useEffect(() => {
    let current = true;
    const saved = readLogos();
    Promise.all([a, b].map((n) => (saved[n] ? picture(saved[n]).catch(() => null) : null))).then((l) => current && setLogos(l as Logos));
    return () => { current = false; };
  }, [a, b, version]);
  return {
    photo, logos, time, refreshLogos: () => setVersion((v) => v + 1),
    /** The picture at any size, always with the sharp photo when there is one. */
    async render(size: { width: number; height: number }, quality: number) {
      const sharp = (await full.current?.image) ?? photo;
      return resultPicture(size.width, size.height, result!, sharp, logos, quality);
    },
  };
}

export function ResultView({ path, project, match, result, view, playhead, onMatch, onOptions, onError }: {
  path: string;
  project: Project;
  match: Match;
  result: Result;
  view: ReturnType<typeof useResult>;
  /** Where the player is, in day time. */
  playhead: number;
  onMatch: (m: Match) => void;
  onOptions: (r: { off: boolean; seconds: number }) => void;
  onError: (text: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const team = useRef("");
  const source = project.sources[0];
  const options = project.result ?? { off: false, seconds: 5 };
  const saved = readLogos();
  useEffect(() => {
    const el = canvas.current!;
    const show = () => {
      const sharp = window.devicePixelRatio || 1;
      el.width = Math.round(el.clientWidth * sharp);
      el.height = Math.round(el.clientHeight * sharp);
      if (el.width) drawResult(el.getContext("2d")!, el.width, el.height, result, view.photo, view.logos);
    };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(el);
    return () => resized.disconnect();
  }, [view.photo, view.logos, JSON.stringify(result)]);
  // The longest rallies first: they have the most going on.
  const another = () => {
    const list = [...match.rallies].filter((r) => !r.noPoint).sort((x, y) => y.dead - y.serve - (x.dead - x.serve)).map((r) => (r.serve + r.dead) / 2);
    const now = list.findIndex((t) => Math.abs(t - view.time) < 0.01);
    onMatch({ ...match, cover: list[(now + 1) % list.length] });
  };
  const addLogo = async (f: File | undefined) => {
    if (!f) return;
    try {
      saveLogo(team.current, await readLogo(f));
      view.refreshLogos();
    } catch (e) {
      onError(message(e));
    }
  };
  const savePicture = async () => {
    const out = await pick.pictureFile(path, `${fileSafe(match.name || "match")} thumbnail.jpg`);
    if (!out) return;
    try {
      await api.savePicture(await view.render(THUMBNAIL, 0.9), /\.jpe?g$/i.test(out) ? out : `${out}.jpg`);
    } catch (e) {
      onError(message(e));
    }
  };
  return (
    <>
      <canvas ref={canvas} className="export-picture" style={{ aspectRatio: `${source.width} / ${source.height}` }} aria-label="The final score, as it will look at the end of the video" />
      <div className="row wrap">
        <button onClick={another}>Another picture</button>
        <button disabled={playhead < match.start || playhead > match.end} title="The moment the video is paused at" onClick={() => onMatch({ ...match, cover: playhead })}>Use the paused picture</button>
        <span className="grow" />
        <button onClick={savePicture}>Save as thumbnail…</button>
      </div>
      <div className="row wrap logos">
        {result.names.map((n, i) => (
          <span key={i} className="logo">
            <button className="with-icon" title={saved[n] ? `Change the logo of ${n}` : "SVG, or PNG with a transparent background"} onClick={() => { team.current = n; file.current!.value = ""; file.current!.click(); }}>
              {saved[n] ? <img src={saved[n]} alt="" /> : <Icon name="plus" size={18} />}{saved[n] ? n : `Logo of ${n}`}
            </button>
            {saved[n] && <IconButton icon="close" name={`Remove the logo of ${n}`} onClick={() => { saveLogo(n, null); view.refreshLogos(); }} />}
          </span>
        ))}
        <input ref={file} type="file" hidden accept=".svg,.png,.webp,.jpg,.jpeg" onChange={(e) => addLogo(e.target.files?.[0])} />
      </div>
      <label className="row between">
        <span className="row"><input type="checkbox" checked={!options.off} onChange={(e) => onOptions({ ...options, off: !e.target.checked })} />Show it at the end of the video</span>
        <span><input type="number" min={2} max={30} step={1} aria-label="Seconds" disabled={options.off} value={options.seconds} onChange={(e) => onOptions({ ...options, seconds: Math.min(30, Math.max(1, +e.target.value || 5)) })} /> s</span>
      </label>
    </>
  );
}
export { THUMBNAIL };
