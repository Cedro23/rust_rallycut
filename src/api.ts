// Talks to the Rust side: directly in the app, over HTTP in a browser during development.
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { Overlay } from "./board";
import type { Compared, Detected, Job, Moment, Project, SightData, Source } from "./types";

const desktop = isTauri();

async function call<T>(cmd: string, args: object = {}): Promise<T> {
  if (desktop) return invoke<T>("call", { cmd, args });
  const r = await fetch(`/api/${cmd}`, { method: "POST", body: JSON.stringify(args) });
  const text = await r.text();
  if (!r.ok) throw text;
  return JSON.parse(text);
}

export type Speeds = { processor: number; cards: { name: string; speed: number | null; reason: string | null }[]; fastest: number | null };
export const api = {
  check: () => call<{ ffmpeg: boolean }>("check"),
  open: (path: string) => call<Project>("open", { path }),
  save: (path: string, project: Project) => call<null>("save", { path, project }),
  probe: (paths: string[]) => call<Source[]>("probe", { paths }),
  previews: (projectPath: string, sources: Source[]) => call<Record<string, string>>("previews", { projectPath, sources }),
  buildPreviews: (projectPath: string, sources: Source[]) => call<null>("buildPreviews", { projectPath, sources }),
  chapters: (project: Project, matchId: string, keepRate: boolean) =>
    call<{ text: string; warning: string | null; duration: number }>("chapters", { project, matchId, keepRate }),
  export: (project: Project, matchId: string, out: string, keepRate: boolean, overlay?: Overlay, result?: { image: string; thumbnail: string; seconds: number }) =>
    call<number>("export", { project, matchId, out, keepRate, ...(overlay && { overlay }), ...(result && { result }) }),
  savePicture: (image: string, out: string) => call<null>("savePicture", { image, out }),
  /** Searches the main camera, and the extra ones too if they are ready. */
  detect: (projectPath: string, project: Project, matchId: string) => call<number>("detect", { projectPath, project, matchId, together: true }),
  detected: (projectPath: string, project: Project, matchId: string, threshold: number, together = false) =>
    call<Detected>("detected", { projectPath, project, matchId, threshold, together }),
  /** Runs the new ball model on a match, only to compare it. */
  tryBall: (projectPath: string, project: Project, matchId: string) => call<number>("tryBall", { projectPath, project, matchId }),
  /** The current ball model and the new one. Empty until the new one was tried on this match. */
  ballModels: (projectPath: string, project: Project, matchId: string, threshold: number) => call<Compared[]>("ballModels", { projectPath, project, matchId, threshold }),
  /** Finds out when an extra camera was recording. Its links are the output of the job. */
  sync: (projectPath: string, project: Project, view: string) => call<number>("sync", { projectPath, project, view }),
  sight: (projectPath: string, project: Project, matchId: string, from: number, to: number) =>
    call<SightData>("sight", { projectPath, project, matchId, from, to }),
  report: (projectPath: string, project: Project, matchId: string, text: string, out: string) =>
    call<null>("report", { projectPath, project, matchId, text, out }),
  teach: (projectPath: string, project: Project, matchId: string) => call<Moment[]>("teach", { projectPath, project, matchId }),
  teachPicture: (projectPath: string, project: Project, matchId: string, m: Moment) =>
    call<string>("teachPicture", { projectPath, project, matchId, source: m.source, frame: m.frame }),
  teachStore: (projectPath: string, project: Project, matchId: string, moments: Moment[]) =>
    call<null>("teachStore", { projectPath, project, matchId, moments }),
  teachSave: (projectPath: string, project: Project, matchId: string, moments: Moment[], out: string) =>
    call<null>("teachSave", { projectPath, project, matchId, moments, out }),
  /** One picture of a video: small from its preview, or full size from the original. */
  still: (projectPath: string, source: Source, time: number, full = false) => call<string>("still", { projectPath, source, time, full }),
  /** Chooses where searches run, and says whether the graphics card can be used. */
  engine: (card: boolean) => call<{ card: string | null; reason: string | null }>("engine", { card }),
  speed: () => call<Speeds>("speed"),
  jobs: () => call<Job[]>("jobs"),
  cancel: (id: number) => call<null>("cancel", { id }),
};

export const mediaUrl = (path: string) => (desktop ? convertFileSrc(path) : `/media/${encodeURIComponent(path)}`);

const projectFilter = [{ name: "RallyCut project", extensions: ["rallycut"] }];
const videoFilter = [{ name: "Video", extensions: ["mp4", "mov", "mts", "m2ts", "mkv", "avi", "MP4", "MOV", "MTS"] }];

export const pick = {
  async openProject(): Promise<string | null> {
    if (!desktop) return prompt("Project file to open");
    return (await import("@tauri-apps/plugin-dialog")).open({ filters: projectFilter });
  },
  async newProject(): Promise<string | null> {
    if (!desktop) return prompt("Where to save the project");
    return (await import("@tauri-apps/plugin-dialog")).save({ filters: projectFilter, defaultPath: "match day.rallycut" });
  },
  async videos(): Promise<string[] | null> {
    if (!desktop) return prompt("Video files, separated by |")?.split("|") ?? null;
    return (await import("@tauri-apps/plugin-dialog")).open({ multiple: true, filters: videoFilter });
  },
  async reportFile(name: string): Promise<string | null> {
    if (!desktop) return prompt("Save the report to", name);
    return (await import("@tauri-apps/plugin-dialog")).save({ filters: [{ name: "Report", extensions: ["zip"] }], defaultPath: name });
  },
  async pictureFile(name: string): Promise<string | null> {
    if (!desktop) return prompt("Save the picture to", name);
    return (await import("@tauri-apps/plugin-dialog")).save({ filters: [{ name: "JPEG picture", extensions: ["jpg"] }], defaultPath: name });
  },
  async exportFile(name: string): Promise<string | null> {
    if (!desktop) return prompt("Export to", name);
    return (await import("@tauri-apps/plugin-dialog")).save({ filters: [{ name: "MP4 video", extensions: ["mp4"] }], defaultPath: name });
  },
};

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Opens the folder of a file in the file explorer, with the file selected. */
export async function showInFolder(path: string) {
  if (!desktop) return void window.dispatchEvent(new CustomEvent("reveal", { detail: path }));
  await (await import("@tauri-apps/plugin-opener")).revealItemInDir(path);
}
