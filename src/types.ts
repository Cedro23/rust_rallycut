// Mirrors crates/core/src/project.rs. Times are seconds on the day timeline.
export type Side = "near" | "far";

export interface Source {
  id: string;
  path: string;
  duration: number;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  hasAudio: boolean;
  created: string | null;
}
export interface Rally {
  id: string;
  serve: number;
  dead: number;
  serving: Side | null;
  origin: "manual" | "auto";
  confidence: number | null;
  flagged: boolean;
  /** Replayed, or nobody scored. Missing in projects from version 0.1. */
  noPoint?: boolean;
  /** On the first rally of a set whose beginning wasn't filmed: the score before it, near side first. */
  scoreBefore?: [number, number] | null;
}
export type Corners = [number, number][];
export interface Court {
  from: number;
  corners: Corners;
}
export interface Match {
  id: string;
  name: string;
  teamA: string;
  teamB: string;
  start: number;
  end: number;
  setStarts: number[];
  rallies: Rally[];
  courts: Court[];
}
export interface Margins {
  before: number;
  after: number;
}
export interface Project {
  version: number;
  name: string;
  sources: Source[];
  matches: Match[];
  margins: Margins;
}
export interface Job {
  id: number;
  kind: "preview" | "export" | "detect";
  target: string;
  label: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  error: string | null;
  output: string | null;
}
export interface Stats {
  compared: number;
  found: number;
  missed: number[];
  extra: number[];
  startError: number;
  endError: number;
  worstStart: number;
  worstEnd: number;
}
export interface Detected {
  rallies: Rally[];
  stats: Stats | null;
  cameraMoved: number[];
}
/** What the search sees in a short part of a match. Positions are fractions of the picture. */
export interface SightData {
  /** Time, then x, y, certainty and width of everything that looked like a ball. */
  spots: [number, [number, number, number, number][]][];
  flights: {
    /** Time, x, y, width, height in metres, speed in km/h. */
    points: [number, number, number, number, number, number][];
    ours: boolean;
    serve: number;
    toss: boolean;
  }[];
  nets: [number, [number, number][]][];
}
