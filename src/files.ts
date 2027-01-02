// Names, sizes and places of files.
export type How = "move" | "copy" | "leave";

/** As the file explorer of Windows counts. */
export function bytes(n: number): string {
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 999.5 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** The folder that holds something. A drive holds itself. */
export function parent(path: string): string {
  const cut = path.replace(/[\\/]+$/, "").search(/[\\/][^\\/]*$/);
  if (cut < 0) return path;
  const up = path.slice(0, cut);
  return /^[A-Za-z]:$/.test(up) ? `${up}\\` : up || "/";
}
/** Where the folders of the days are, going by the last project. */
export const placeOf = (project: string) => parent(parent(project));

const KEY = "rallycut.place";
export const readPlace = (recent: string[]): string => {
  try {
    const kept = localStorage.getItem(KEY);
    if (kept) return kept;
  } catch { /* then the last project tells */ }
  return recent.length ? placeOf(recent[0]) : "";
};
export const keepPlace = (place: string) => {
  try { localStorage.setItem(KEY, place); } catch { /* only a convenience */ }
};
