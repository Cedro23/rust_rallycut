import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Corners, Side } from "./types";

export const CORNER_NAMES = ["near left", "near right", "far right", "far left"];

/** Maps the court (0..1 across, 0..1 from the near to the far end line) onto the picture. */
function perspective([p0, p1, p2, p3]: Corners) {
  const [dx1, dy1] = [p1[0] - p2[0], p1[1] - p2[1]];
  const [dx2, dy2] = [p3[0] - p2[0], p3[1] - p2[1]];
  const [sx, sy] = [p0[0] - p1[0] + p2[0] - p3[0], p0[1] - p1[1] + p2[1] - p3[1]];
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  const [a, b] = [p1[0] - p0[0] + g * p1[0], p3[0] - p0[0] + h * p3[0]];
  const [d, e] = [p1[1] - p0[1] + g * p1[1], p3[1] - p0[1] + h * p3[1]];
  return (u: number, v: number): [number, number] => {
    const w = g * u + h * v + 1;
    return [(a * u + b * v + p0[0]) / w, (d * u + e * v + p0[1]) / w];
  };
}

// End lines, side lines, net, and the two 3 m lines (6 m and 12 m out of 18).
const lines: [number, number, number, number, string?][] = [
  [0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0], [0, 0.5, 1, 0.5, "net"], [0, 1 / 3, 1, 1 / 3], [0, 2 / 3, 1, 2 / 3],
];

export function CourtLines({ corners }: { corners: Corners }) {
  const map = perspective(corners);
  return lines.map(([u1, v1, u2, v2, cls], i) => {
    const [a, b] = [map(u1, v1), map(u2, v2)];
    return <line key={i} className={cls} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />;
  });
}

/** The half of the court of one team. */
export function HalfCourt({ corners, side }: { corners: Corners; side: Side }) {
  const map = perspective(corners);
  const [a, b] = side === "near" ? [0, 0.5] : [0.5, 1];
  return <polygon className={`half ${side}`} points={([[0, a], [1, a], [1, b], [0, b]] as const).map(([u, v]) => map(u, v).join(",")).join(" ")} />;
}

const LENS = 190;
const ZOOM = 4;

/** Round magnifier beside the mouse, showing the picture and the court lines around it. */
function Lens({ svg, at, corners, visible }: { svg: SVGSVGElement; at: { x: number; y: number }; corners: Corners; visible: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = canvas.current!.getContext("2d")!;
    const video = svg.closest(".picture")!.querySelector("video")!;
    const box = video.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.current!.width = canvas.current!.height = LENS * dpr;
    // From here on, coordinates are window pixels around the mouse, enlarged.
    c.scale(dpr, dpr);
    c.fillStyle = "#0b0d10";
    c.fillRect(0, 0, LENS, LENS);
    const X = (x: number) => (box.left + x * box.width - at.x) * ZOOM + LENS / 2;
    const Y = (y: number) => (box.top + y * box.height - at.y) * ZOOM + LENS / 2;
    if (video.readyState >= 2) c.drawImage(video, X(0), Y(0), box.width * ZOOM, box.height * ZOOM);
    c.lineWidth = 1.5;
    if (corners.length === 4) {
      const map = perspective(corners);
      for (const [u1, v1, u2, v2, net] of lines) {
        const [a, b] = [map(u1, v1), map(u2, v2)];
        c.strokeStyle = net ? "#6db3f2" : "#f5b335";
        c.beginPath();
        c.moveTo(X(a[0]), Y(a[1]));
        c.lineTo(X(b[0]), Y(b[1]));
        c.stroke();
      }
    }
    // Crosshair, open in the middle so that it doesn't cover the corner.
    const m = LENS / 2;
    for (const [color, width] of [["#000a", 3], ["#fff", 1]] as const) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.beginPath();
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        c.moveTo(m + x * 7, m + y * 7);
        c.lineTo(m + x * 34, m + y * 34);
      }
      c.stroke();
    }
  });
  const beside = (v: number, size: number) => (v + 28 + LENS > size ? v - 28 - LENS : v + 28);
  return <canvas ref={canvas} className={`lens${visible ? " visible" : ""}`} style={{ width: LENS, height: LENS, left: beside(at.x, window.innerWidth), top: beside(at.y, window.innerHeight) }} />;
}

export function CourtEditor({ corners, onChange }: { corners: Corners; onChange: (c: Corners) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null);
  const [slow, setSlow] = useState(false);
  const last = useRef({ x: 0, y: 0, at: 0, speed: 0 });
  const rest = useRef(0);
  // The magnifier appears when the mouse slows down, and goes when it speeds up again.
  const follow = (e: PointerEvent) => {
    const l = last.current;
    const dt = Math.max(1, e.timeStamp - l.at);
    const now = Math.hypot(e.clientX - l.x, e.clientY - l.y) / dt;
    const speed = dt > 200 ? now : 0.7 * l.speed + 0.3 * now;
    last.current = { x: e.clientX, y: e.clientY, at: e.timeStamp, speed };
    setMouse({ x: e.clientX, y: e.clientY });
    if (speed < 0.25) setSlow(true);
    else if (speed > 0.8) setSlow(false);
    clearTimeout(rest.current);
    rest.current = window.setTimeout(() => { last.current.speed = 0; setSlow(true); }, 90);
  };
  useLayoutEffect(() => () => clearTimeout(rest.current), []);
  // The drawing area is larger than the picture, so that corners can sit off screen.
  const point = (e: PointerEvent): [number, number] => {
    const b = svg.current!.getBoundingClientRect();
    return [((e.clientX - b.left) / b.width) * 1.5 - 0.25, ((e.clientY - b.top) / b.height) * 1.5 - 0.25];
  };
  return (
    <>
    <svg
      ref={svg}
      className="court editing"
      viewBox="-0.25 -0.25 1.5 1.5"
      preserveAspectRatio="none"
      onPointerDown={(e) => {
        const p = point(e);
        const near = corners.findIndex((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 0.035);
        e.currentTarget.setPointerCapture(e.pointerId);
        if (near >= 0) setDrag(near);
        else if (corners.length < 4) {
          onChange([...corners, p]);
          setDrag(corners.length);
        }
      }}
      onPointerMove={(e) => {
        follow(e);
        if (drag !== null) onChange(corners.map((c, i) => (i === drag ? point(e) : c)));
      }}
      onPointerLeave={() => { clearTimeout(rest.current); setMouse(null); setSlow(false); }}
      onPointerUp={() => setDrag(null)}
    >
      {corners.length === 4 ? <CourtLines corners={corners} /> : (
        <polyline points={corners.map((c) => c.join(",")).join(" ")} />
      )}
      {corners.map((c, i) => <line key={i} className="corner" x1={c[0]} y1={c[1]} x2={c[0]} y2={c[1]} />)}
    </svg>
    {mouse && svg.current && <Lens svg={svg.current} at={mouse} corners={corners} visible={slow} />}
    </>
  );
}
