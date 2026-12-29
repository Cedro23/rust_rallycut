import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clock, moveEdge, rallyAt, setOf } from "./edit";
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

  const clampView = (start: number, span: number) => {
    const s = Math.min(Math.max(span, Math.min(4, hi - lo)), hi - lo);
    return { start: Math.min(Math.max(start, lo), hi - s), span: s };
  };
  useEffect(() => setView({ start: lo, span: hi - lo }), [lo, hi]);
  useLayoutEffect(() => {
    const o = new ResizeObserver(() => setWidth(box.current!.clientWidth));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  // Keep the playhead visible, except while the user is dragging.
  useEffect(() => {
    if (!drag && (time < view.start || time > view.start + view.span)) setView((v) => clampView(time - v.span * 0.1, v.span));
  }, [time]);
  // React listens to the wheel passively, which would not stop the page from scrolling.
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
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

  return (
    <div className="timeline">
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
            const under = match && rallyAt(match, at(e.clientX));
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
        {pending !== null && <div className="rally pending" style={{ left: x(pending), width: Math.max(2, x(time) - x(pending)) }} />}
        <div className="playhead" style={{ left: x(time) }} />
      </div>
      <input
        type="range"
        className="scroll"
        aria-label="Scroll the timeline"
        min={lo}
        max={Math.max(lo + 0.01, hi - view.span)}
        step="any"
        value={view.start}
        disabled={view.span >= hi - lo - 0.01}
        onChange={(e) => setView((v) => clampView(+e.target.value, v.span))}
      />
    </div>
  );
}
