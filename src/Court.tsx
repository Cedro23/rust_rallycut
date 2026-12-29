import { useRef, useState, type PointerEvent } from "react";
import type { Corners } from "./types";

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

export function CourtLines({ corners }: { corners: Corners }) {
  const map = perspective(corners);
  // End lines, side lines, net, and the two 3 m lines (6 m and 12 m out of 18).
  const lines: [number, number, number, number, string?][] = [
    [0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0], [0, 0.5, 1, 0.5, "net"], [0, 1 / 3, 1, 1 / 3], [0, 2 / 3, 1, 2 / 3],
  ];
  return lines.map(([u1, v1, u2, v2, cls], i) => {
    const [a, b] = [map(u1, v1), map(u2, v2)];
    return <line key={i} className={cls} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />;
  });
}

export function CourtEditor({ corners, onChange }: { corners: Corners; onChange: (c: Corners) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  // The drawing area is larger than the picture, so that corners can sit off screen.
  const point = (e: PointerEvent): [number, number] => {
    const b = svg.current!.getBoundingClientRect();
    return [((e.clientX - b.left) / b.width) * 1.5 - 0.25, ((e.clientY - b.top) / b.height) * 1.5 - 0.25];
  };
  return (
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
      onPointerMove={(e) => drag !== null && onChange(corners.map((c, i) => (i === drag ? point(e) : c)))}
      onPointerUp={() => setDrag(null)}
    >
      {corners.length === 4 ? <CourtLines corners={corners} /> : (
        <polyline points={corners.map((c) => c.join(",")).join(" ")} />
      )}
      {corners.map((c, i) => <line key={i} className="corner" x1={c[0]} y1={c[1]} x2={c[0]} y2={c[1]} />)}
    </svg>
  );
}
