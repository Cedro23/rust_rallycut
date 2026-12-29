import { useEffect, useMemo, useRef } from "react";
import { board, cardAt, corner, draw, place, size, type Board, type Card } from "./board";
import type { Match, Project } from "./types";

/** One state of the scoreboard, at its size on a video of the given height. */
export function BoardCard({ all, card, at, height }: { all: Board; card: Card; at: ReturnType<typeof corner>; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const c = canvas.getContext("2d")!;
    const box = size(all, c);
    const u = height / 1080;
    const sharp = window.devicePixelRatio || 1;
    canvas.width = Math.ceil(box.width * u * sharp);
    canvas.height = Math.ceil(box.height * u * sharp);
    canvas.style.width = `${box.width * u}px`;
    canvas.style.height = `${box.height * u}px`;
    c.scale(u * sharp, u * sharp);
    draw(c, card, box, at);
  }, [all, card, at, height]);
  return <canvas ref={ref} />;
}

/** The scoreboard over the player, just as in the exported video. */
export function BoardOverlay({ project, match, time }: { project: Project; match: Match; time: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const all = useMemo(() => board(match, project.margins), [match, project.margins]);
  const at = corner(project.scoreboard);
  const card = cardAt(all, time);
  useEffect(() => {
    const c = canvas.current!.getContext("2d")!;
    const show = () => {
      const video = { width: holder.current!.clientWidth, height: holder.current!.clientHeight };
      const box = size(all, c);
      const u = video.height / 1080;
      const sharp = window.devicePixelRatio || 1;
      Object.assign(canvas.current!, { width: Math.ceil(box.width * u * sharp), height: Math.ceil(box.height * u * sharp) });
      const { x, y } = place(at, box, video);
      Object.assign(canvas.current!.style, { width: `${box.width * u}px`, height: `${box.height * u}px`, left: `${x}px`, top: `${y}px` });
      c.scale(u * sharp, u * sharp);
      if (card) draw(c, card, box, at);
    };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(holder.current!);
    return () => resized.disconnect();
  }, [all, card, at]);
  return <div ref={holder} className="board-overlay"><canvas ref={canvas} /></div>;
}
