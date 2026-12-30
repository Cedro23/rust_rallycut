// The final score over a moment of the match: the end of the video, and its thumbnail.
import { names } from "./board";
import { results } from "./state";
import type { Match } from "./types";

export interface Result {
  title: string;
  date: string;
  names: [string, string];
  /** Points of every set, team A first. */
  sets: [number, number][];
  won: [number, number];
}
/** Null while the score of a set isn't certain. */
export function result(m: Match, filmed: string | null): Result | null {
  const sets = results(m);
  if (!sets.length || sets.some((s) => !s)) return null;
  const list = sets as [number, number][];
  const d = new Date(filmed ?? "");
  return {
    title: m.name,
    date: Number.isNaN(+d) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    names: names(m),
    sets: list,
    won: [list.filter(([a, b]) => a > b).length, list.filter(([a, b]) => b > a).length],
  };
}
/** The moment behind the score: the chosen one, or the middle of the longest rally. */
export function coverTime(m: Match): number {
  if (m.cover != null && m.cover >= m.start && m.cover <= m.end) return m.cover;
  const best = m.rallies.reduce((a, b) => (b.dead - b.serve > a.dead - a.serve ? b : a));
  return (best.serve + best.dead) / 2;
}

const FONT = '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';
const YELLOW = "#f2b632", INK = "#10141b";
type Logos = [HTMLImageElement | null, HTMLImageElement | null];

/** Everything is measured for a picture 1080 lines high, whatever its width. */
export function drawResult(c: CanvasRenderingContext2D, width: number, height: number, r: Result, photo: CanvasImageSource & { width: number; height: number } | null, logos: Logos) {
  const u = height / 1080;
  const W = width / u;
  c.save();
  c.scale(u, u);
  c.fillStyle = "#29313c";
  c.fillRect(0, 0, W, 1080);
  if (photo) {
    const k = Math.max(W / photo.width, 1080 / photo.height);
    c.imageSmoothingQuality = "high";
    c.drawImage(photo, (W - photo.width * k) / 2, (1080 - photo.height * k) / 2, photo.width * k, photo.height * k);
  }
  // Darker towards the score, so that the players stay visible above it.
  const shade = c.createLinearGradient(0, 200, 0, 1080);
  shade.addColorStop(0, "rgba(10, 13, 18, 0)");
  shade.addColorStop(0.55, "rgba(10, 13, 18, .62)");
  shade.addColorStop(1, "rgba(10, 13, 18, .92)");
  c.fillStyle = shade;
  c.fillRect(0, 0, W, 1080);

  const EDGE = 64, ROW = 190, TILE = 190, PAD = 34;
  const top = 1080 - EDGE - 2 * ROW;
  const draws = r.won[0] === r.won[1];
  c.textBaseline = "alphabetic";
  const middle = (text: string, x: number, y: number) => {
    // By the height of the digits and capitals, which looks centred, unlike the line height.
    const m = c.measureText("H");
    c.fillText(text, x, y + m.actualBoundingBoxAscent / 2);
  };
  // The names take the room they need, the sets what is left of the width.
  const mark = logos[0] || logos[1] ? 150 : 0;
  c.font = `800 150px ${FONT}`;
  const name = Math.max(...r.names.map((n) => c.measureText(n).width));
  const SET = Math.min(150, (W - 2 * EDGE - PAD * 3 - mark - name - TILE) / Math.max(3, r.sets.length));
  const board = PAD + (mark ? mark + PAD : 0) + name + PAD + TILE + r.sets.length * SET + (r.sets.length ? 16 : 0);

  c.save();
  c.beginPath();
  c.roundRect(EDGE, top, board, 2 * ROW, 20);
  c.clip();
  c.fillStyle = "rgba(16, 20, 27, .94)";
  c.fillRect(EDGE, top, board, 2 * ROW);
  for (const i of [0, 1] as const) {
    const y = top + i * ROW + ROW / 2;
    const winner = r.won[i] > r.won[1 - i];
    let x = EDGE + PAD;
    if (mark) {
      const logo = logos[i];
      if (logo) {
        const k = Math.min(mark / logo.naturalWidth, mark / logo.naturalHeight);
        c.drawImage(logo, x + (mark - logo.naturalWidth * k) / 2, y - (logo.naturalHeight * k) / 2, logo.naturalWidth * k, logo.naturalHeight * k);
      }
      x += mark + PAD;
    }
    c.textAlign = "left";
    c.fillStyle = winner || draws ? "#fff" : "#aab3c0";
    c.font = `800 150px ${FONT}`;
    middle(r.names[i], x, y);
    x += name + PAD;
    c.fillStyle = winner ? YELLOW : "#2b323d";
    c.fillRect(x, y - ROW / 2, TILE, ROW);
    c.textAlign = "center";
    c.fillStyle = winner ? INK : "#fff";
    c.font = `800 160px ${FONT}`;
    middle(String(r.won[i]), x + TILE / 2, y);
    x += TILE + 8;
    r.sets.forEach((s, k) => {
      const own = s[i] > s[1 - i];
      c.fillStyle = own ? "#fff" : "#8d97a5";
      c.font = `${own ? 800 : 500} 84px ${FONT}`;
      middle(String(s[i]), x + k * SET + SET / 2, y);
    });
  }
  c.fillStyle = "rgba(255, 255, 255, .16)";
  c.fillRect(EDGE, top + ROW - 1, board, 3);
  c.restore();

  c.textAlign = "left";
  c.shadowColor = "rgba(0, 0, 0, .7)";
  c.shadowBlur = 24;
  c.fillStyle = "#fff";
  // A long name gets smaller instead of running out of the picture.
  c.font = `800 92px ${FONT}`;
  const fit = Math.min(1, (W - 2 * EDGE) / Math.max(1, c.measureText(r.title).width));
  c.font = `800 ${92 * fit}px ${FONT}`;
  c.fillText(r.title, EDGE - 4, top - (r.date ? 96 : 40));
  c.font = `600 46px ${FONT}`;
  c.fillText(r.date, EDGE, top - 34);
  c.restore();
}

/** The picture as a JPEG in base64. */
export function resultPicture(width: number, height: number, r: Result, photo: HTMLImageElement | null, logos: Logos, quality: number): string {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  drawResult(canvas.getContext("2d")!, width, height, r, photo, logos);
  return canvas.toDataURL("image/jpeg", quality).split(",")[1];
}

// --- logos: one for each team name, kept for every project on this computer ---
const LOGOS = "rallycut.logos";
export const readLogos = (): Record<string, string> => {
  try { return JSON.parse(localStorage.getItem(LOGOS)!) ?? {}; } catch { return {}; }
};
export function saveLogo(team: string, url: string | null) {
  const { [team]: _, ...rest } = readLogos();
  localStorage.setItem(LOGOS, JSON.stringify(url ? { ...rest, [team]: url } : rest));
}
export const picture = async (url: string) => {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
};
/** Reads a logo file, cuts the empty border off and brings it to a sensible size. */
export async function readLogo(file: File): Promise<string> {
  const url = await new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => fail(new Error("Couldn't read this file."));
    r.readAsDataURL(file);
  });
  const image = await picture(url).catch(() => { throw new Error("This isn't a picture RallyCut can read. Use SVG or PNG."); });
  const SIZE = 700;
  const k = SIZE / Math.max(image.naturalWidth || 1, image.naturalHeight || 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * k));
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  c.imageSmoothingQuality = "high";
  c.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data, width, height } = c.getImageData(0, 0, canvas.width, canvas.height);
  let [l, t, r, b] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 12) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
  }
  if (r < 0) throw new Error("This picture is empty.");
  const out = document.createElement("canvas");
  out.width = r - l + 1;
  out.height = b - t + 1;
  out.getContext("2d")!.drawImage(canvas, -l, -t);
  return out.toDataURL("image/png");
}
