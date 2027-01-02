// Extra cameras: what they show at a time of the day, and changes to them.
import { courtAt, dayLength, locate, newId, setCourt } from "./edit";
import type { Corners, Link, Match, Project, Source, View } from "./types";

/** Which pictures are shown: all, the main one, or the camera with this id. */
export type Focus = "all" | "main" | string;

/** Every file, of all cameras. */
export const allSources = (p: Project): Source[] => [...p.sources, ...(p.views ?? []).flatMap((v) => v.sources)];

/** What an extra camera filmed at a time of the day. */
export function viewAt(p: Project, v: View, t: number): { source: Source; local: number; rate: number } | null {
  let from = 0;
  for (const main of p.sources) {
    if (t < from + main.duration || main === p.sources.at(-1)) {
      for (const l of v.links) {
        const source = l.main === main.id && v.sources.find((s) => s.id === l.extra);
        const local = (t - from - l.at) / (1 + l.drift);
        if (source && local >= 0 && local < source.duration) return { source, local, rate: 1 / (1 + l.drift) };
      }
      return null;
    }
    from += main.duration;
  }
  return null;
}

const change = (p: Project, id: string, f: (v: View) => View): Project => ({ ...p, views: (p.views ?? []).map((v) => (v.id === id ? f(v) : v)) });
export function nextName(p: Project): string {
  const names = new Set((p.views ?? []).map((v) => v.name));
  let n = 2;
  while (names.has(`Camera ${n}`)) n++;
  return `Camera ${n}`;
}
export function addView(p: Project, sources: Source[]): { project: Project; view: View } {
  const view: View = { id: newId(), name: nextName(p), sources, links: [] };
  return { project: { ...p, views: [...(p.views ?? []), view] }, view };
}
export const renameView = (p: Project, id: string, name: string) => change(p, id, (v) => ({ ...v, name }));
export const setLinks = (p: Project, id: string, links: Link[], manual = false) => change(p, id, (v) => ({ ...v, links, manual }));
export const setPaths = (p: Project, to: Record<string, string>): Project => {
  const put = (s: Source) => (to[s.id] ? { ...s, path: to[s.id] } : s);
  return { ...p, sources: p.sources.map(put), ...(p.views && { views: p.views.map((v) => ({ ...v, sources: v.sources.map(put) })) }) };
};
export const removeView = (p: Project, id: string): Project => ({
  ...p,
  views: p.views?.filter((v) => v.id !== id),
  matches: p.matches.map((m) => (m.viewCourts?.[id] ? { ...m, viewCourts: Object.fromEntries(Object.entries(m.viewCourts).filter(([k]) => k !== id)) } : m)),
});

/** A first guess when the sound didn't help: the camera began with the day, its files one after the other. */
export function guessLinks(p: Project, v: View): Link[] {
  const out: Link[] = [];
  let a = 0;
  for (const main of p.sources) {
    let b = 0;
    for (const extra of v.sources) {
      out.push({ main: main.id, extra: extra.id, at: b - a, drift: 0 });
      b += extra.duration;
    }
    a += main.duration;
  }
  return out;
}
/** Shows the camera's picture from `by` seconds later. */
export const nudge = (p: Project, id: string, by: number) => change(p, id, (v) => ({ ...v, manual: true, links: v.links.map((l) => ({ ...l, at: l.at - by })) }));

const seenBy = (m: Match, id: string): Match => ({ ...m, courts: m.viewCourts?.[id] ?? [] });
export const viewCourtAt = (m: Match, id: string, t: number) => courtAt(seenBy(m, id), t);
export const setViewCourt = (m: Match, id: string, t: number, corners: Corners): Match =>
  ({ ...m, viewCourts: { ...m.viewCourts, [id]: setCourt(seenBy(m, id), t, corners).courts } });

/** A picture of an extra camera that stays while the main one moves, to line both up. */
export interface Held { view: string; source: string; local: number }
/** From now on, the held picture belongs to this time of the day. */
export function pin(p: Project, h: Held, t: number): Project {
  const { index, local } = locate(p, t);
  const main = p.sources[index].id;
  return change(p, h.view, (v) => {
    const l = v.links.find((x) => x.main === main && x.extra === h.source);
    const at = local - h.local * (1 + (l?.drift ?? 0));
    // The files of a camera belong together, so they all move.
    return { ...v, manual: true, links: l ? v.links.map((x) => ({ ...x, at: x.at + at - l.at })) : [...v.links, { main, extra: h.source, at, drift: 0 }] };
  });
}
/** Does it film any of this match? */
export const films = (p: Project, v: View, m: Match) => {
  const step = Math.max(1, (m.end - m.start) / 40);
  for (let t = m.start + 0.01; t < Math.min(m.end, dayLength(p)); t += step) if (viewAt(p, v, t)) return true;
  return false;
};
