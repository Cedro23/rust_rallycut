import { useEffect, useRef, useState } from "react";
import { api, message } from "./api";
import { CourtLines } from "./Court";
import { courtAt } from "./edit";
import { IconButton } from "./Icons";
import type { Match, Project, Rally, SightData } from "./types";

const PART = 20; // seconds loaded at once
const KEY = "rallycut.sight";
const LAYERS = [
  ["court", "Court and net", "Where it thinks the court is"],
  ["people", "People", "White boxes are on or next to this court"],
  ["spots", "Possible balls", "Everything that looked like a ball. Brighter is more certain."],
  ["path", "Ball it follows", "Its path, height and speed. Grey is on another court."],
  ["serve", "Serve guesses", "How much a flight looks like a serve"],
] as const;
type Layer = (typeof LAYERS)[number][0];

const readLayers = (): Record<Layer, boolean> => {
  const all = { court: true, people: true, spots: true, path: true, serve: true };
  try {
    return { ...all, ...JSON.parse(localStorage.getItem(KEY)!) };
  } catch {
    return all;
  }
};

/** Draws what the search sees over the video, with a switch for each layer. */
export function Sight({ path, project, match, time, ratio, onClose }: {
  path: string;
  project: Project;
  match: Match;
  time: number;
  /** Width of the picture divided by its height. */
  ratio: number;
  onClose: () => void;
}) {
  const [layers, setLayers] = useState(readLayers);
  const [parts, setParts] = useState<Record<string, SightData>>({});
  const [rallies, setRallies] = useState<Rally[]>([]);
  const [error, setError] = useState("");
  const asked = useRef(new Set<string>());
  // Positions stay valid until the match, its limits or its court change.
  const base = JSON.stringify([match.id, match.start, match.end, match.courts]);
  const part = Math.floor(time / PART);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(layers));
    } catch { /* only a convenience */ }
  }, [layers]);
  useEffect(() => {
    let current = true;
    setRallies([]);
    api.detected(path, project, match.id, 1).then((d) => current && setRallies(d.rallies), () => {});
    return () => { current = false; };
  }, [base]);
  useEffect(() => {
    setError("");
    for (const k of [part, part + 1]) {
      const key = `${base} ${k}`;
      if (asked.current.has(key) || k * PART >= match.end || (k + 1) * PART <= match.start) continue;
      asked.current.add(key);
      api.sight(path, project, match.id, k * PART, (k + 1) * PART).then(
        (d) => setParts((p) => ({ ...p, [key]: d })),
        (e) => {
          asked.current.delete(key);
          setError(/hasn't finished|Mark the court/.test(message(e)) ? "Find the rallies of this match first." : message(e));
        },
      );
    }
  }, [base, part]);

  const loaded = [part - 1, part, part + 1].flatMap((k) => parts[`${base} ${k}`] ?? []);
  const now = parts[`${base} ${part}`];
  const h = 1000 / ratio;
  const at = (x: number, y: number) => `${(x * 1000).toFixed(1)},${(y * h).toFixed(1)}`;
  const court = courtAt(match, time);
  const net = now?.nets.findLast(([t]) => t <= time + 1e-6)?.[1] ?? now?.nets[0]?.[1];
  const spots = now?.spots.findLast(([t]) => t <= time + 0.005);
  const flights = loaded.flatMap((d) => d.flights).filter((f) => f.points[0][0] <= time + 0.005 && f.points[f.points.length - 1][0] > time - 0.7);
  // People are looked at twice a second.
  const people = loaded.flatMap((d) => d.people).findLast(([t]) => t <= time + 0.25);
  const during = (list: [number, number][] | undefined, extra: number) => !!list?.some(([a, b]) => time >= a && time <= b + extra);
  const cues = [during(now?.ready, 0) && "Teams ready", during(now?.whistles, 0.6) && "Whistle"].filter(Boolean).join(" · ");
  const rally = rallies.find((r) => time >= r.serve && time < r.dead);

  return (
    <>
      {layers.court && court && <svg className="court" viewBox="0 0 1 1" preserveAspectRatio="none"><CourtLines corners={court.corners} /></svg>}
      <svg className="sight" viewBox={`0 0 1000 ${h}`} aria-hidden="true">
        {layers.court && net && <polygon className="net" points={net.map(([x, y]) => at(x, y)).join(" ")} />}
        {layers.people && people && people[0] > time - 0.6 && people[1].map(([x, y, w, hh, , ours], i) => (
          <rect key={i} className={ours ? "person" : "person other"} x={x * 1000} y={y * h} width={w * 1000} height={hh * h} rx="3" />
        ))}
        {layers.spots && spots && spots[0] > time - 0.1 && spots[1].map(([x, y, sure, size], i) => (
          <circle key={i} className="spot" cx={x * 1000} cy={y * h} r={Math.max(6, size * 500 + 3)} opacity={0.25 + 0.75 * Math.min(1, sure)} />
        ))}
        {(layers.path || layers.serve) && flights.map((f) => {
          const past = f.points.filter((p) => p[0] <= time + 0.005);
          const [t, x, y, size, height, speed] = past[past.length - 1];
          const live = t > time - 0.12;
          const [sx, sy] = [f.points[0][1] * 1000, f.points[0][2] * h];
          return (
            <g key={f.points[0].slice(0, 3).join()} className={f.ours ? "flight" : "flight other"}>
              {layers.path && <polyline points={past.map((p) => at(p[1], p[2])).join(" ")} />}
              {layers.path && live && <circle cx={x * 1000} cy={y * h} r={Math.max(8, size * 500 + 6)} />}
              {layers.path && live && f.ours && <text x={x * 1000 + 16} y={y * h - 12}>{height.toFixed(1)} m · {Math.round(speed / 5) * 5} km/h</text>}
              {layers.serve && f.ours && (f.toss || f.serve >= 0.25) && (
                <text className="serve" x={sx} y={sy + 34} textAnchor="middle">{f.toss ? "Toss" : `Serve? ${Math.round(f.serve * 100)}%`}</text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="sight-panel" role="group" aria-label="What RallyCut sees">
        <div className="row between"><strong>What RallyCut sees</strong><IconButton icon="close" name="Hide" shortcut="B" onClick={onClose} /></div>
        {error ? <p className="hint">{error}</p> : (
          <p className={rally ? "in-rally" : "hint"}>{rally ? `Rally, ${Math.round((rally.confidence ?? 0) * 100)}% certain` : "No rally here"}</p>
        )}
        {cues && <p className="cues">{cues}</p>}
        {now && !now.ready.length && !now.people.length && <p className="hint">People: not searched yet</p>}
        {LAYERS.map(([key, name, detail]) => (
          <label key={key} className={`layer layer-${key}`} title={detail}>
            <input type="checkbox" checked={layers[key]} onChange={(e) => { setLayers({ ...layers, [key]: e.target.checked }); e.target.blur(); }} />
            <i />{name}
          </label>
        ))}
      </div>
    </>
  );
}
