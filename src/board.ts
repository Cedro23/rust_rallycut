// The scoreboard on the video: what it says at every moment, and how it's drawn.
import { setOf } from "./edit";
import { endings, HOW } from "./events";
import { scores, show, type Points } from "./score";
import type { Margins, Match, Rally, Scoreboard, Side } from "./types";

export type Corner = "tl" | "tr" | "bl" | "br";
export type Team = 0 | 1;

export interface Card {
  /** Day time. */
  from: number;
  to: number;
  names: [string, string];
  /** Sets won before this one. */
  sets: [number, number];
  /** Missing while the score isn't certain. */
  points: [number, number] | null;
  serving: Team | null;
  /** Who won the point that was just played. */
  scored: Team | null;
  note: string;
}
export interface Board {
  cards: Card[];
  /** Sets whose score can't be worked out. */
  unknown: number[];
  /** Points of the finished sets, team A first. */
  results: [number, number][];
}

export const names = (m: Match): [string, string] => [m.teamA || "A", m.teamB || "B"];

/** Which team is near when each set begins, or null while the first server isn't known.
    Team A serves the first rally, and the teams change ends after every set. */
export function nearTeams(m: Match): (Team | null)[] {
  const first = m.rallies[0]?.serving;
  return Array.from({ length: m.setStarts.length + 1 }, (_, i) =>
    first ? ((Number(first === "far") + i + Number(!!m.swappedSets?.includes(i + 1))) % 2) as Team : null);
}
/** Which team is near during one rally. In a deciding set the teams change ends at 8 points. */
export function nearTeamAt(m: Match, rally: Rally, list = scores(m)): Team | null {
  const set = setOf(m, rally.serve) - 1;
  const near = nearTeams(m)[set];
  const changed = m.rallies.find((r) => r.id === list[set]?.changed);
  return near !== null && changed && rally.serve >= changed.serve ? ((1 - near) as Team) : near;
}
/** Points in the order of the teams, given which one is near. */
export const byTeam = ([n, f]: Points, near: Team | null): [number, number] => (near === 1 ? [f, n] : [n, f]);


export function board(m: Match, margins: Margins): Board {
  const out: Board = { cards: [], unknown: [], results: [] };
  const list = scores(m);
  const how = endings(m);
  const ends = nearTeams(m);
  const label = names(m);
  const sets: [number, number] = [0, 0];
  let certain = true;
  list.forEach((s, i) => {
    const rallies = m.rallies.filter((r) => setOf(m, r.serve) === i + 1);
    if (!rallies.length) return;
    const nearTeam = ends[i];
    const team = (side: Side): Team | null => (nearTeam === null ? null : ((side === "near" ? nearTeam : 1 - nearTeam) as Team));
    const own = (p: Points) => byTeam(p, nearTeam);
    if (!s!.final || nearTeam === null) out.unknown.push(i + 1);

    let points: Points | null = rallies[0].scoreBefore ?? [0, 0];
    const server = (r: Rally): Team | null => {
      const near = nearTeamAt(m, r, list);
      return near === null || !r.serving ? null : ((r.serving === "near" ? near : 1 - near) as Team);
    };
    let serving = server(rallies[0]);
    rallies.forEach((r, k) => {
      const after: Points | null = r.noPoint ? points : s!.after.get(r.id) ?? null;
      let scored: Team | null = null;
      if (!r.noPoint && points && after && nearTeam !== null) scored = team(after[0] > points[0] ? "near" : "far");
      const last = k === rallies.length - 1 && s!.final;
      const known = certain && nearTeam !== null;
      const common = { names: label, sets: [...sets] as [number, number] };
      const next: Rally | undefined = m.rallies[m.rallies.indexOf(r) + 1];
      const before = out.cards.at(-1);
      const until = Math.min(r.dead + margins.after, m.end, next ? next.serve : Infinity);
      out.cards.push({
        ...common, from: Math.max(r.serve - margins.before, m.start, before?.to ?? 0), to: r.dead,
        points: known && points ? own(points) : null, serving: known ? serving : null, scored: null, note: "",
      });
      out.cards.push({
        ...common, from: r.dead, to: until,
        points: known && after ? own(after) : null, serving: null, scored: known ? scored : null,
        note: r.noPoint ? "No point" : !known || scored === null ? "" : last ? `Set ${i + 1}: ${label[scored]} ${show(scored ? [own(after!)[1], own(after!)[0]] : own(after!))}` : how.get(r.id)?.how ? `Point ${label[scored]} · ${HOW[how.get(r.id)!.how!].name}` : `Point ${label[scored]}`,
      });
      if (scored !== null) serving = scored;
      else if (!r.noPoint) serving = rallies[k + 1] ? server(rallies[k + 1]) : null;
      points = after;
    });
    if (s!.final && nearTeam !== null) {
      const [a, b] = own(s!.points);
      out.results.push([a, b]);
      sets[a > b ? 0 : 1]++;
    } else {
      // Without this set, the sets won afterwards aren't known either.
      certain = certain && i === list.length - 1;
    }
  });
  return out;
}

export const cardAt = (b: Board, t: number) => b.cards.findLast((c) => c.from <= t + 1e-6 && t < c.to);
export const corner = (s?: Scoreboard): Corner => (["tl", "tr", "bl", "br"].includes(s?.corner ?? "") ? (s!.corner as Corner) : "tl");

// Sizes for a video 1080 lines high.
const ROW = 50, NOTE = 42, GAP = 8, PAD = 16, SETS = 40, POINTS = 64, DOT = 26, EDGE = 40;
const font = (size: number, weight: number) => `${weight} ${size}px "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`;

/** Size of the board, the same for the whole match so that it doesn't jump. */
export function size(b: Board, c: CanvasRenderingContext2D) {
  c.font = font(28, 700);
  const [x, y] = b.cards[0]?.names ?? ["A", "B"];
  const name = Math.max(50, c.measureText(x).width, c.measureText(y).width);
  c.font = font(24, 700);
  const note = Math.max(0, ...[...new Set(b.cards.map((k) => k.note))].map((n) => c.measureText(n).width)) + 2 * PAD;
  const row = PAD + DOT + name + PAD + SETS + POINTS;
  return { row: Math.ceil(row), width: Math.ceil(Math.max(row, note)), height: 2 * ROW + GAP + NOTE };
}

/** Where the board goes, in pixels of the video. */
export function place(at: Corner, box: { width: number; height: number }, video: { width: number; height: number }) {
  const u = video.height / 1080;
  return {
    x: Math.round(at.endsWith("l") ? EDGE * u : video.width - (EDGE + box.width) * u),
    y: Math.round(at.startsWith("t") ? EDGE * u : video.height - (EDGE + box.height) * u),
  };
}

export function draw(c: CanvasRenderingContext2D, k: Card, box: ReturnType<typeof size>, at: Corner) {
  c.clearRect(0, 0, box.width, box.height);
  const left = at.endsWith("l") ? 0 : box.width - box.row;
  // The note is on the side of the middle of the picture.
  const top = at.startsWith("t") ? 0 : NOTE + GAP;
  c.textBaseline = "middle";
  if (k.points) {
    c.save();
    c.beginPath();
    c.roundRect(left, top, box.row, 2 * ROW, 8);
    c.clip();
    c.fillStyle = "rgba(16, 20, 27, .9)";
    c.fillRect(left, top, box.row, 2 * ROW);
    for (const i of [0, 1] as const) {
      const y = top + i * ROW;
      const won = k.scored === i;
      const x = left + box.row - POINTS;
      c.fillStyle = won ? "#f2b632" : "#2b323d";
      c.fillRect(x, y, POINTS, ROW);
      c.textAlign = "center";
      c.fillStyle = won ? "#201800" : "#fff";
      c.font = font(32, 700);
      c.fillText(String(k.points[i]), x + POINTS / 2, y + ROW / 2 + 1);
      c.fillStyle = "#a3abb7";
      c.font = font(24, 600);
      c.fillText(String(k.sets[i]), x - SETS / 2, y + ROW / 2 + 1);
      c.textAlign = "left";
      c.fillStyle = "#fff";
      c.font = font(28, 700);
      c.fillText(k.names[i], left + PAD + DOT, y + ROW / 2 + 1);
      if (k.serving === i) {
        c.fillStyle = "#f2b632";
        c.beginPath();
        c.arc(left + PAD + 7, y + ROW / 2, 7, 0, 7);
        c.fill();
      }
    }
    c.fillStyle = "rgba(255, 255, 255, .14)";
    c.fillRect(left, top + ROW - 1, box.row, 2);
    c.restore();
  }
  if (k.note) {
    c.font = font(24, 700);
    const w = c.measureText(k.note).width + 2 * PAD;
    const x = at.endsWith("l") ? 0 : box.width - w;
    const y = at.startsWith("t") ? (k.points ? 2 * ROW + GAP : 0) : k.points ? 0 : box.height - NOTE;
    c.fillStyle = k.scored === null ? "rgba(224, 113, 79, .95)" : "rgba(16, 20, 27, .9)";
    c.beginPath();
    c.roundRect(x, y, w, NOTE, 8);
    c.fill();
    c.fillStyle = "#fff";
    c.textAlign = "left";
    c.fillText(k.note, x + PAD, y + NOTE / 2 + 1);
  }
}

export interface Overlay {
  images: string[];
  x: number;
  y: number;
  shown: [number, number, number][];
}

/** Every picture the export needs, at the size of the video. */
export function render(m: Match, margins: Margins, at: Corner, video: { width: number; height: number }): Overlay {
  const b = board(m, margins);
  const canvas = document.createElement("canvas");
  const c = canvas.getContext("2d")!;
  const box = size(b, c);
  const u = video.height / 1080;
  canvas.width = Math.ceil(box.width * u);
  canvas.height = Math.ceil(box.height * u);
  c.scale(u, u);
  const known = new Map<string, number>();
  const images: string[] = [];
  const shown: Overlay["shown"] = [];
  for (const k of b.cards) {
    if (k.to <= k.from || (!k.points && !k.note)) continue;
    const key = JSON.stringify({ ...k, from: 0, to: 0 });
    let i = known.get(key);
    if (i === undefined) {
      draw(c, k, box, at);
      i = images.push(canvas.toDataURL("image/png").split(",")[1]) - 1;
      known.set(key, i);
    }
    shown.push([k.from, k.to, i]);
  }
  return { images, shown, ...place(at, box, video) };
}
