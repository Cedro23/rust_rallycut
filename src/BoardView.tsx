import { useEffect, useMemo, useRef } from "react";
import { board, cardAt, corner, draw, place, size } from "./board";
import type { Match, Project } from "./types";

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
