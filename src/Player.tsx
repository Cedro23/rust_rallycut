import { useEffect, useImperativeHandle, useRef, type CSSProperties, type ReactNode, type Ref } from "react";
import { mediaUrl } from "./api";
import { dayLength, locate } from "./edit";
import type { Project } from "./types";

export interface PlayerHandle {
  seek(t: number): void;
  toggle(): void;
  pause(): void;
}

/** Plays the previews of all files as if they were one long video. */
export function Player({ ref, project, previews, rate, volume, hidden = false, beside, onTime, onPlaying, children }: {
  ref: Ref<PlayerHandle>;
  project: Project;
  previews: Record<string, string>;
  rate: number;
  /** 0 to 1; 0 when muted. */
  volume: number;
  /** Another camera is shown alone. This one goes on, because it gives the time and the sound. */
  hidden?: boolean;
  /** Pictures of other cameras. */
  beside?: ReactNode;
  onTime: (t: number) => void;
  onPlaying: (p: boolean) => void;
  children?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const s = useRef({ time: 0, index: -1, playing: false, project, previews, rate, onTime, onPlaying });
  Object.assign(s.current, { project, previews, rate, onTime, onPlaying });

  const setPlaying = (p: boolean) => {
    s.current.playing = p;
    s.current.onPlaying(p);
  };
  const show = (t: number) => {
    const c = s.current;
    const v = video.current!;
    c.time = Math.min(Math.max(t, 0), dayLength(c.project));
    const { index, local } = locate(c.project, c.time);
    const path = index >= 0 ? c.previews[c.project.sources[index].id] : undefined;
    if (!path) {
      c.index = -1;
      v.removeAttribute("src");
      v.load();
      setPlaying(false);
    } else if (index !== c.index) {
      c.index = index;
      v.src = mediaUrl(path);
      v.currentTime = local;
      v.playbackRate = c.rate;
      if (c.playing) void v.play().catch(() => setPlaying(false));
    } else {
      v.currentTime = local;
    }
    c.onTime(c.time);
  };
  const toggle = () => {
    const c = s.current;
    if (c.index < 0) return;
    const v = video.current!;
    setPlaying(!c.playing);
    if (c.playing) void v.play().catch(() => setPlaying(false));
    else v.pause();
  };
  useImperativeHandle(ref, () => ({ seek: show, toggle, pause: () => s.current.playing && toggle() }));

  // A preview has just become ready, or files were added.
  useEffect(() => {
    if (s.current.index < 0 && project.sources.length) show(s.current.time);
  }, [previews, project.sources]);
  useEffect(() => {
    if (video.current) video.current.playbackRate = rate;
  }, [rate]);
  useEffect(() => {
    if (video.current) video.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const c = s.current;
      const v = video.current;
      if (v && c.playing && !v.seeking && v.readyState >= 2 && c.index >= 0) {
        const offset = c.project.sources.slice(0, c.index).reduce((n, x) => n + x.duration, 0);
        c.time = offset + v.currentTime;
        c.onTime(c.time);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const ended = () => {
    const c = s.current;
    if (c.index + 1 >= c.project.sources.length) return setPlaying(false);
    show(c.project.sources.slice(0, c.index + 1).reduce((n, x) => n + x.duration, 0));
  };

  const first = project.sources[0];
  const ratio = first?.height ? first.width / first.height : 16 / 9;
  return (
    <div className={`stage${beside ? " many" : ""}`}>
      <div className={`picture${hidden ? " away" : ""}`} style={{ "--ar": ratio } as CSSProperties}>
        <video ref={video} preload="auto" onEnded={ended} onClick={toggle} />
        {children}
      </div>
      {beside}
    </div>
  );
}
