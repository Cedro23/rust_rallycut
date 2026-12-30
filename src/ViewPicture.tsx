import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { mediaUrl } from "./api";
import { viewAt, type Held } from "./views";
import type { Project, View } from "./types";

/** The picture of an extra camera, which follows the main one. It has no sound of its own. */
export function ViewPicture({ project, view, previews, time, playing, rate, held, hidden, onToggle, onFocus, children }: {
  project: Project;
  view: View;
  previews: Record<string, string>;
  time: number;
  playing: boolean;
  rate: number;
  held: Held | null;
  hidden: boolean;
  onToggle: () => void;
  onFocus: () => void;
  children?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const now = held ? { source: view.sources.find((s) => s.id === held.source)!, local: held.local, rate: 1 } : viewAt(project, view, time);
  const path = now?.source && previews[now.source.id];
  const src = path ? mediaUrl(path) : null;
  const moving = playing && !held && !hidden;
  useEffect(() => {
    const v = video.current;
    if (!v || !src || !now || hidden) return;
    const off = now.local - v.currentTime;
    if (!moving) {
      if (!v.paused) v.pause();
      if (Math.abs(off) > 0.004 && !v.seeking) v.currentTime = now.local;
      return;
    }
    if (v.paused) void v.play().catch(() => {});
    // Small differences are caught up with a slightly other speed, which doesn't show.
    if (Math.abs(off) > 0.25) { if (!v.seeking) v.currentTime = now.local; }
    else v.playbackRate = rate * now.rate * (1 + Math.max(-0.1, Math.min(0.1, off)));
  });
  useEffect(() => () => video.current?.pause(), []);
  const first = view.sources[0];
  const settle = () => {
    // The place may have changed while it was still looking for the last one.
    const v = video.current;
    if (v && now && !moving && Math.abs(now.local - v.currentTime) > 0.004) v.currentTime = now.local;
  };
  return (
    <div className={`picture angle${hidden ? " away" : ""}`} style={{ "--ar": first ? first.width / first.height : 16 / 9 } as CSSProperties}>
      {src && <video ref={video} key={src} src={src} muted preload="auto" onLoadedMetadata={settle} onSeeked={settle} onClick={onToggle} onDoubleClick={onFocus} />}
      {src && children}
      {!src && <div className="empty"><p>{!view.links.length ? "Not matched with the main camera yet." : now ? "Its preview isn't ready yet." : "It wasn't filming here."}</p></div>}
    </div>
  );
}
