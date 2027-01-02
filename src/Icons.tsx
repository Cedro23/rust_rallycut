import { useRef, type ButtonHTMLAttributes } from "react";

const PATHS = {
  back: "M15 5l-7 7 7 7",
  save: "M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM8.5 4v5h6V4M8 20v-6h8v6",
  eye: "M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.5S5 16.5 2.5 12M12 9a3 3 0 110 6 3 3 0 010-6",
  check: "M5 12.5l4.5 4.5L19 7.5",
  settings: "M4 7h8.8M17.2 7H20M4 17h2.8M11.2 17H20M15 4.8a2.2 2.2 0 110 4.4 2.2 2.2 0 010-4.4M9 14.8a2.2 2.2 0 110 4.4 2.2 2.2 0 010-4.4",
  plus: "M12 5v14M5 12h14",
  undo: "M8 5L4 9l4 4M4 9h10a5.5 5.5 0 010 11h-3",
  redo: "M16 5l4 4-4 4M20 9H10a5.5 5.5 0 000 11h3",
  find: "M10.5 4.5a6 6 0 110 12 6 6 0 010-12M15 15l5 5M8 10.5h5M10.5 8v5",
  export: "M12 15V4M8 8l4-4 4 4M5 14v5h14v-5",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  rewind: "M11 6l-6 6 6 6M19 6l-6 6 6 6",
  forward: "M13 6l6 6-6 6M5 6l6 6-6 6",
  play: "M9 6l9 6-9 6z",
  pause: "M8.5 6v12M15.5 6v12",
  sound: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 010 6M18 6.5a8 8 0 010 11",
  muted: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5",
  cut: "M3 8h5v8H3zM10 8h4v8h-4zM16 8h5v8h-5z",
  serveHere: "M6 5v14M20 12H10M14 8l-4 4 4 4",
  endHere: "M18 5v14M4 12h10M10 8l4 4-4 4",
  split: "M6.5 4.3a2.5 2.5 0 110 5 2.5 2.5 0 010-5M6.5 14.7a2.5 2.5 0 110 5 2.5 2.5 0 010-5M8.6 8.2L20 17.5M8.6 15.8L20 6.5",
  merge: "M12 4v16M3 12h6M6 9l3 3-3 3M21 12h-6M18 9l-3 3 3 3",
  flag: "M6 21V4h11l-2.5 4L17 12H6",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  folder: "M3.5 7.5a2 2 0 012-2h4l2 2.5h7a2 2 0 012 2v7a2 2 0 01-2 2h-13a2 2 0 01-2-2z",
  next: "M5 12h13M13 7l5 5-5 5",
  close: "M6 6l12 12M18 6L6 18",
  court: "M3 19L8 6h8l5 13zM5.5 12.5h13",
  clock: "M12 4a8 8 0 110 16 8 8 0 010-16M12 8v4.5l3 2",
  film: "M4 6h16v12H4zM8 6v12M16 6v12M4 12h16",
  keyboard: "M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8",
  details: "M5 19v-8M10 19V5M15 19v-6M20 19V8",
  camera: "M3 7.5h12v9H3zM15 11l6-3.5v9L15 13",
  ball: "M12 4a8 8 0 110 16 8 8 0 010-16M12 12c0-3.5-1.5-6-4-7M12 12c3 1.8 6 1.8 8 .5M12 12c-3 1.7-4.6 4.2-4.4 6.7",
  speed: "M4.5 17a8.5 8.5 0 1115 0M12 14l4-5M12 13a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4",
  disk: "M4 14h16v5H4zM6 14l2.5-9h7L18 14M16.5 16.5h.01",
  tidy: "M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z",
  update: "M20 12a8 8 0 11-2.5-5.8M20 4v4h-4",
};
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 20 }: { name: IconName; size?: number }) => (
  <svg className={`icon i-${name}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

/** A button with only an icon. Its name and key appear on hover. */
export function IconButton({ icon, name, shortcut, tip = "below", className = "", ...rest }: {
  icon: IconName;
  name: string;
  shortcut?: string;
  tip?: "below" | "above";
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "name">) {
  const label = useRef<HTMLSpanElement>(null);
  // Moves the label sideways when it would stick out of the window.
  const place = () => {
    const l = label.current;
    if (!l) return;
    l.style.marginLeft = "0px";
    const { left, right } = l.getBoundingClientRect();
    const by = left < 8 ? 8 - left : Math.min(0, document.documentElement.clientWidth - 8 - right);
    l.style.marginLeft = `${by}px`;
  };
  return (
    <button {...rest} onPointerEnter={place} onFocus={place} className={`icon-button ${className}`} aria-label={name} aria-keyshortcuts={shortcut}>
      <Icon name={icon} />
      <span ref={label} className={`tip ${tip}`} aria-hidden="true">{name}{shortcut && <kbd>{shortcut}</kbd>}</span>
    </button>
  );
}
