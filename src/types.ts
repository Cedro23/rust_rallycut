// Mirrors crates/core/src/project.rs. Times are seconds on the day timeline.
export type Side = "near" | "far";
/** How a point was won. Only what a serve decides, for now. */
export type How = "ace" | "serveError";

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
  /** Decided by the user. "none" turns a suggestion down. */
  how?: How | "none" | null;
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
  /** Sets (1, 2, ...) where the teams are on the other ends than worked out. */
  swappedSets?: number[];
  /** A time in the set marked as a tie-break by hand. 0 if there is none, null to work it out. */
  tieBreakAt?: number | null;
  /** When the teams changed ends in the deciding set, if it was set by hand. 0 if they didn't. */
  endsChangeAt?: number | null;
  /** The moment behind the final score, in day time. Missing means the longest rally. */
  cover?: number | null;
  /** The last video made of this match. `key` tells whether it changed since. */
  exported?: { path: string; at: string; key: string } | null;
  rallies: Rally[];
  /** Found by the search but probably not rallies. They aren't in the video until someone says yes. */
  maybe?: Rally[];
  courts: Court[];
  /** The court in the picture of each extra camera, by its id. */
  viewCourts?: Record<string, Court[]>;
}
/** How the time of an extra file relates to a main one: main = at + extra * (1 + drift). */
export interface Link {
  main: string;
  extra: string;
  at: number;
  drift: number;
}
/** Another camera that filmed the same day. */
export interface View {
  id: string;
  name: string;
  sources: Source[];
  links: Link[];
  /** Set by hand, not by comparing the sound. */
  manual?: boolean;
}
export interface Margins {
  before: number;
  after: number;
}
/** How the exported video shows the score. */
export interface Scoreboard {
  off: boolean;
  /** "tl", "tr", "bl" or "br". */
  corner: string;
}
export interface Project {
  version: number;
  name: string;
  sources: Source[];
  matches: Match[];
  margins: Margins;
  /** Missing means on, in the default corner. */
  scoreboard?: Scoreboard;
  /** The final score at the end of the video. Missing means on, for 5 seconds. */
  result?: { off: boolean; seconds: number };
  /** Extra cameras. `sources` are from the main one, which gives the time and the exported video. */
  views?: View[];
}
/** What a project takes up, in bytes. */
export interface Space {
  footage: { path: string; camera: string; bytes: number; usedBy: string | null }[];
  /** Videos that are already gone. */
  lost: number;
  previews: number;
  search: number;
  exports: number;
  /** Matches whose exported video is still there. */
  exported: string[];
}
/** Earlier versions of a project, newest first. `at` is in seconds. */
export interface Versions { key: string; name: string; list: { file: string; at: number; matches: number; rallies: number }[] }
export interface TidyPlan { folder: string; new: boolean; moves: { from: string; into: string; name: string }[]; stay: [string, string][] }
export interface Job {
  id: number;
  kind: "preview" | "export" | "detect" | "sync" | "files";
  target: string;
  label: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  error: string | null;
  output: string | null;
  /** How it went, such as how long it took and on what. */
  note?: string | null;
}
/** A picture in which the user shows the ball. */
export interface Moment {
  source: string;
  frame: number;
  time: number;
  /** The search lost the ball here. */
  lost: boolean;
  /** Position as fractions of the picture. */
  answer: { at: [number, number] } | "hidden" | null;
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
/** One way to search, and how it does against the rallies in the match. */
export interface Compared { name: string; rallies: number; stats: Stats | null }
export interface Detected {
  rallies: Rally[];
  /** Probably not rallies, so the user decides. */
  maybe: Rally[];
  stats: Stats | null;
  cameraMoved: number[];
  /** Both ball models were used. False for matches searched by an older version. */
  bothModels: boolean;
  /** People and whistles were used too. False for matches searched by an older version. */
  cues: boolean;
  /** The teams were ready to play, but no rally was found. */
  waiting: number[];
  /** The main camera alone, each extra one alone, and all together. Empty with one camera. */
  compared: Compared[];
  /** What is wrong with an extra camera: its name, and the problem. */
  missing: [string, string][];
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
  /** Twice a second: time, then left, top, width, height, certainty, and 1 when on our court. */
  people: [number, [number, number, number, number, number, number][]][];
  /** When the teams stood waiting, and when the referee whistled: from, to. */
  ready: [number, number][];
  whistles: [number, number][];
}
