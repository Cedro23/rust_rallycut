import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { clock, doubts, moveEdge, rallyAt, setOf } from "./edit";
import { names } from "./board";
import { Pattern } from "./MatchRow";
import { results } from "./state";
import type { Match, Project } from "./types";

type Drag =
  | { kind: "edge"; id: string; edge: "serve" | "dead"; grab: number }
  | { kind: "seek" }
  | null;

const STEPS = [0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600];

export function Timeline({ project, match, range, time, selected, pending, onSeek, onSelect, onSelectMatch, onChange }: {
  project: Project;
  match: Match | null;
  range: [number, number];
  time: number;
  selected: string | null;
  pending: number | null;
  onSeek: (t: number) => void;
  onSelect: (id: string) => void;
  onSelectMatch: (id: string) => void;
  onChange: (m: Match) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [lo, hi] = range;
  const [view, setView] = useState({ start: lo, span: hi - lo });
  const [drag, setDrag] = useState<Drag>(null);
  const [draft, setDraft] = useState<Match | null>(null);
  const m = draft ?? match;
  // "set" follows the set being played. Scrolling on the timeline sets it free.
  const [zoom, setZoom] = useState<"set" | "all" | "free">("set");
  const bounds = match ? [match.start, ...match.setStarts, match.end] : [];
  const set = match ? Math.min(bounds.length - 2, setOf(match, time) - 1) : 0;
  const many = bounds.length > 2;

  const clampView = (start: number, span: number) => {
    const s = Math.min(Math.max(span, Math.min(4, hi - lo)), hi - lo);
    return { start: Math.min(Math.max(start, lo), hi - s), span: s };
  };
  /** A set from just before its first serve to just after its last rally. */
  const showSet = (i: number) => {
    const inside = match!.rallies.filter((r) => r.serve >= bounds[i] && r.serve < bounds[i + 1]);
    const from = Math.max(bounds[i], (inside[0]?.serve ?? bounds[i]) - 10);
    setView(clampView(from, Math.min(bounds[i + 1], (inside.at(-1)?.dead ?? bounds[i + 1]) + 10) - from));
  };
  useEffect(() => {
    if (zoom === "set" && many) showSet(set);
    else if (zoom !== "free") setView({ start: lo, span: hi - lo });
  }, [lo, hi, zoom, set, match?.setStarts.length]);
  useEffect(() => setZoom("set"), [match?.id]);
  useLayoutEffect(() => {
    const o = new ResizeObserver(() => setWidth(box.current!.clientWidth));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  // Keep the playhead visible, except while the user is dragging.
  useEffect(() => {
    if (!drag) setView((v) => (time < v.start || time > v.start + v.span ? clampView(time - v.span * 0.1, v.span) : v));
  }, [time]);
  // React listens to the wheel passively, which would not stop the page from scrolling.
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom("free");
      setView((v) => {
        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          return clampView(v.start + ((e.deltaX || e.deltaY) / 600) * v.span, v.span);
        }
        const b = el.getBoundingClientRect();
        const f = (e.clientX - b.left) / b.width;
        const span = clampView(0, v.span * Math.exp(e.deltaY / 400)).span;
        return clampView(v.start + f * (v.span - span), span);
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [lo, hi]);

  const x = (t: number) => ((t - view.start) / view.span) * width;
  const at = (clientX: number) => {
    const b = box.current!.getBoundingClientRect();
    return Math.min(hi, Math.max(lo, view.start + ((clientX - b.left) / b.width) * view.span));
  };
  const visible = (a: number, b: number) => b >= view.start && a <= view.start + view.span;
  const step = STEPS.find((s) => (s / view.span) * width > 80) ?? 7200;
  const ticks: number[] = [];
  for (let t = Math.ceil((view.start - lo) / step) * step; t <= view.start + view.span - lo; t += step) ticks.push(t);
  let offset = 0;
  const files = project.sources.slice(0, -1).map((s) => (offset += s.duration));

  const points = useMemo(() => (match ? results(match) : []), [match]);
  // On the whole day, all its rallies, with a line where each match begins.
  const shape = useMemo(() => match ?? { start: lo, end: hi, rallies: project.matches.flatMap((k) => k.rallies), setStarts: project.matches.slice(1).map((k) => k.start) }, [match, project.matches, lo, hi]);
  const [a, b] = match ? names(match) : ["", ""];
  const named = !!(match?.teamA || match?.teamB);
  const part = (t: number) => `${((t - lo) / (hi - lo)) * 100}%`;
  const zoomed = view.span < hi - lo - 0.01;
  /** Moves the part being shown by dragging over the whole match. */
  const pan = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = lo + ((e.clientX - box.left) / box.width) * (hi - lo);
    setZoom("free");
    setView((v) => clampView(t - v.span / 2, v.span));
  };

  return (
    <div className="timeline">
      <div className="overview">
        <button className="whole" aria-pressed={!zoomed} title="Show the whole length on the timeline" onClick={() => setZoom("all")}>All</button>
        <div className="parts">
          {many && (
            <div className="set-tabs" role="group" aria-label="Sets">
              {bounds.slice(0, -1).map((t, i) => (
                <button key={i} aria-pressed={zoom === "set" && i === set} style={{ left: part(t), width: `calc(${part(lo + bounds[i + 1] - t)} - 2px)` }}
                  title={`Show set ${i + 1} on the timeline`}
                  onClick={() => { setZoom("set"); if (i === set) showSet(i); else onSeek(Math.max(t, (match!.rallies.find((r) => r.serve >= t)?.serve ?? t) - project.margins.before)); }}>
                  <strong>Set {i + 1}</strong>
                  {points[i] && <span>{named && <i>{a}</i>} <b className={points[i]![0] > points[i]![1] ? "won" : ""}>{points[i]![0]}</b>–<b className={points[i]![1] > points[i]![0] ? "won" : ""}>{points[i]![1]}</b> {named && <i>{b}</i>}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="mini" title={zoomed ? "Drag to move along the match" : undefined}
            onPointerDown={(e) => { if (e.button || !zoomed) return; e.currentTarget.setPointerCapture(e.pointerId); pan(e); }}
            onPointerMove={(e) => { if (e.buttons & 1 && zoomed) pan(e); }}>
            <Pattern match={shape} />
            {zoomed && <div className="window" style={{ left: part(view.start), width: part(lo + view.span) }} />}
            <div className="here" style={{ left: part(time) }} />
          </div>
        </div>
      </div>
      <div
        ref={box}
        className="track"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const d = (e.target as HTMLElement).dataset;
          const grabbed = d.edge && match?.rallies.find((r) => r.id === d.id);
          if (grabbed) {
            const edge = d.edge as "serve" | "dead";
            setDrag({ kind: "edge", id: grabbed.id, edge, grab: at(e.clientX) - grabbed[edge] });
            onSelect(grabbed.id);
          } else {
            // Short rallies are only a few pixels wide, so close is good enough.
            const t = at(e.clientX);
            const slack = (6 / width) * view.span;
            const under = match && (rallyAt(match, t) ?? match.rallies.find((r) => t > r.serve - slack && t < r.dead + slack));
            if (d.id || under) onSelect(d.id ?? under!.id);
            if (d.match) onSelectMatch(d.match);
            setDrag({ kind: "seek" });
            onSeek(at(e.clientX));
          }
        }}
        onPointerMove={(e) => {
          if (drag?.kind === "seek") onSeek(at(e.clientX));
          if (drag?.kind === "edge" && match) {
            const next = moveEdge(match, drag.id, drag.edge, at(e.clientX) - drag.grab);
            setDraft(next);
            onSeek(next.rallies.find((r) => r.id === drag.id)![drag.edge]);
          }
        }}
        onPointerUp={() => {
          if (draft) onChange(draft);
          setDraft(null);
          setDrag(null);
        }}
      >
        {ticks.map((t) => <div key={t} className="tick" style={{ left: x(lo + t) }}>{clock(t, step < 1)}</div>)}
        {files.filter((t) => visible(t, t)).map((t) => <div key={t} className="file" style={{ left: x(t) }} title="Next video file" />)}
        {!match && project.matches.map((k) => (
          <div key={k.id} data-match={k.id} className="match-block" style={{ left: x(k.start), width: x(k.end) - x(k.start) }}>
            {k.name}
          </div>
        ))}
        {m?.setStarts.filter((t) => visible(t, t)).map((t) => (
          <div key={t} className="set" style={{ left: x(t) }}><span>Set {setOf(m, t)}</span></div>
        ))}
        {m?.rallies.filter((r) => visible(r.serve - project.margins.before, r.dead + project.margins.after)).map((r) => {
          const left = x(r.serve);
          const w = Math.max(3, x(r.dead) - left);
          return (
            <div key={r.id}>
              <div className="margin" style={{ left: x(r.serve - project.margins.before), width: Math.max(3, x(r.dead + project.margins.after) - x(r.serve - project.margins.before)) }} />
              <div data-id={r.id} className={`rally${r.id === selected ? " selected" : ""}${r.flagged ? " flagged" : ""}`} style={{ left, width: w }}>
                {w > 24 && <i data-id={r.id} data-edge="serve" />}
                {w > 24 && <i data-id={r.id} data-edge="dead" />}
              </div>
            </div>
          );
        })}
        {m && doubts(m).filter((r) => visible(r.serve, r.dead)).map((r) => (
          <div key={r.id} data-id={r.id} className={`rally doubt${r.id === selected ? " selected" : ""}`} title="Maybe a rally" style={{ left: x(r.serve), width: Math.max(3, x(r.dead) - x(r.serve)) }} />
        ))}
        {pending !== null && <div className="rally pending" style={{ left: x(pending), width: Math.max(2, x(time) - x(pending)) }} />}
        <div className="playhead" style={{ left: x(time) }} />
      </div>
    </div>
  );
}
