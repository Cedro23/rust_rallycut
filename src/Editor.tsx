import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api, message, pick, showInFolder } from "./api";
import { CORNER_NAMES, CourtEditor, CourtLines } from "./Court";
import { CardDialog } from "./CardDialog";
import { DetectDialog } from "./DetectDialog";
import * as edit from "./edit";
import { ExportDialog } from "./ExportDialog";
import { Player, type PlayerHandle } from "./Player";
import { Dialog } from "./Dialog";
import { Icon, IconButton, type IconName } from "./Icons";
import { confirm, endings, setHow } from "./events";
import { BoardOverlay } from "./BoardView";
import { ServeCue } from "./ServeCue";
import { Sight } from "./Sight";
import { Teach } from "./Teach";
import { ArrivalDialog } from "./NewProject";
import type { How } from "./files";
import { CamerasPanel } from "./CamerasPanel";
import { ViewPicture } from "./ViewPicture";
import * as views from "./views";
import { MatchRange, MatchSettings } from "./MatchSettings";
import { DoubtTools, RallyList, RallyTools, type Show } from "./RallyPanel";
import { checkForUpdate } from "./Updater";
import { MatchRow } from "./MatchRow";
import { exportKey, nextMatch, state, toCheck } from "./state";
import { Timeline } from "./Timeline";
import type { Corners, Job, Match, Project, Side, View } from "./types";
import { version } from "../package.json";

const RATES = [0.25, 0.5, 1, 1.5, 2, 4];
const KEYS: [string, string][] = [
  ["Space", "Play or pause"], ["S", "Serve contact"], ["D", "Ball dead"], ["← →", "One frame"], ["Shift ← →", "One second"],
  ["J  L", "5 seconds back, forward"], ["↑ ↓", "Previous, next rally"], ["I  O", "Move the serve, the end, to the playhead"],
  ["X", "Split at the playhead"], ["M", "Merge with the next rally"], ["Delete", "Delete the rally"], ["N", "New set starts here"],
  ["T", "Serving side"], ["F", "Flag for checking"], ["R", "Replay, no point"], ["E", "Confirm how the point was won"], ["C", "Play only the rallies"], ["+  -", "Speed"], ["V", "Mute or unmute"], ["B", "Show what RallyCut sees"], ["0", "Show all cameras"], ["1  2 …", "Show one camera only"], ["Ctrl Z / Y", "Undo, redo"],
];
const SOUND = "rallycut.sound";
const readSound = (): { volume: number; muted: boolean } => {
  try {
    const s = JSON.parse(localStorage.getItem(SOUND)!);
    return { volume: Math.min(1, Math.max(0, +s.volume)) || 0, muted: !!s.muted };
  } catch {
    return { volume: 1, muted: false };
  }
};
const BY_HAND = "rallycut.by-hand";
const readByHand = () => {
  try { return localStorage.getItem(BY_HAND) === "yes"; } catch { return false; }
};
/** What each match looked like when its export began. Kept while the app runs, also between projects. */
const exportsBegun = new Map<number, string>();
/** Videos that are being copied into a project. */
const copiesBegun = new Map<number, { path: string; camera: boolean }>();
/** Camera matchings whose result still has to be put into the project. */
const syncsBegun = new Set<number>();
const base = (p: string) => p.split(/[\\/]/).pop();

export function Editor({ path, initial, first, arriving, saveRef, onClose }: { path: string; initial: Project; /** Videos chosen with a new project. */ arriving?: { paths: string[]; how: How }; /** The match to begin with. */ first?: string; saveRef: RefObject<() => Promise<void>>; onClose: () => void }) {
  const [history, setHistory] = useState({ past: [] as Project[], now: initial, future: [] as Project[] });
  const project = history.now;
  const [matchId, setMatchId] = useState<string | null>((initial.matches.find((m) => m.id === first) ?? initial.matches[0])?.id ?? null);
  const [rallyId, setRallyId] = useState<string | null>(null);
  const [time, setTime] = useState((initial.matches.find((m) => m.id === first) ?? initial.matches[0])?.start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [sound, setSound] = useState(readSound);
  const [cutOnly, setCutOnly] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [moments, setMoments] = useState<number[]>([]);
  const [sight, setSight] = useState(false);
  const [court, setCourt] = useState<Corners | null>(null);
  /** The extra camera whose court is being marked. */
  const [courtOf, setCourtOf] = useState<string | null>(null);
  const [focused, setFocus] = useState<views.Focus>("all");
  const [held, setHeld] = useState<views.Held | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [jobs, setJobs] = useState<Job[]>([]);
  const [chosen, setChosen] = useState<{ paths: string[]; camera: boolean } | null>(null);
  /** The first look at previews and jobs is over. */
  const [asked, setAsked] = useState(false);
  const [lost, setLost] = useState<string[]>([]);
  const [hidden, setHidden] = useState<number[]>([]);
  const [saved, setSaved] = useState<"saved" | "saving" | "failed">("saved");
  const [note, setNote] = useState("");
  const [exporting, setExporting] = useState(false);
  const [detecting, setDetecting] = useState<false | "simple" | "details">(false);
  const [panel, setPanel] = useState<"rallies" | "settings" | "cameras">("rallies");
  const [showing, setShowing] = useState<Show>("all");
  const [teaching, setTeaching] = useState(false);
  const [byHand, setByHand] = useState(readByHand);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<"videos" | "shortcuts" | "speed" | null>(null);
  const player = useRef<PlayerHandle>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  useEffect(() => { activeTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [matchId]);

  const extra = project.views ?? [];
  // A camera that was removed can't stay in focus.
  const focus: views.Focus = !extra.length ? "main" : focused === "all" || focused === "main" || extra.some((v) => v.id === focused) ? focused : "all";
  const match = project.matches.find((m) => m.id === matchId) ?? null;
  const rally = match?.rallies.find((r) => r.id === rallyId) ?? null;
  const doubt = (match && edit.doubts(match).find((r) => r.id === rallyId)) ?? null;
  const day = edit.dayLength(project);
  const clips = useMemo(() => (match ? edit.clips(match, project.margins, !project.scoreboard?.off) : []), [match, project.margins, project.scoreboard]);

  useEffect(() => {
    try {
      localStorage.setItem(SOUND, JSON.stringify(sound));
    } catch { /* only a convenience */ }
  }, [sound]);
  // Unmuting at zero would do nothing, so it brings some sound back.
  const mute = () => setSound((s) => (s.muted || !s.volume ? { volume: s.volume || 0.5, muted: false } : { ...s, muted: true }));

  // --- changing the project -------------------------------------------------
  const commit = useCallback((next: Project) => {
    setHistory((h) => ({ past: [...h.past.slice(-199), h.now], now: next, future: [] }));
  }, []);
  const undo = () => setHistory((h) => h.past.length ? { past: h.past.slice(0, -1), now: h.past.at(-1)!, future: [h.now, ...h.future] } : h);
  const redo = () => setHistory((h) => h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h);
  const attempt = (f: () => void) => {
    try {
      f();
      setNote("");
    } catch (e) {
      setNote(message(e));
    }
  };
  const setMatch = useCallback((m: Match) => commit({ ...project, matches: project.matches.map((x) => (x.id === m.id ? m : x)) }), [project, commit]);
  const need = (): Match => {
    if (!match) throw new Error("Choose or create a match first.");
    return match;
  };
  const needRally = () => {
    if (!rally) throw new Error("Select a rally first.");
    return rally.id;
  };

  // --- saving, previews and background jobs ----------------------------------
  const latest = useRef(project);
  const writing = useRef(Promise.resolve());
  const written = useRef(initial);
  latest.current = project;
  const save = useCallback(() => {
    // One at a time, always with the newest version.
    writing.current = writing.current.then(async () => {
      const p = latest.current;
      if (p === written.current) return;
      setSaved("saving");
      try {
        await api.save(path, p);
        written.current = p;
        setSaved("saved");
      } catch (e) {
        setSaved("failed");
        setNote(message(e));
      }
    });
    return writing.current;
  }, [path]);
  useEffect(() => {
    saveRef.current = async () => {
      await save();
      if (written.current !== latest.current) throw new Error("The project couldn't be saved.");
    };
    return () => { saveRef.current = async () => {}; };
  }, [save, saveRef]);
  useEffect(() => {
    if (project === written.current) return;
    setSaved("saving");
    const id = setTimeout(save, 400);
    return () => clearTimeout(id);
  }, [project, save]);

  const refresh = useCallback(async () => {
    try {
      // In this order, a preview that gets done in between is never taken for a missing one.
      const all = await api.jobs();
      const ready = await api.previews(path, views.allSources(latest.current));
      setPreviews((old) => (JSON.stringify(old) === JSON.stringify(ready) ? old : ready));
      setJobs(all);
      setAsked(true);
    } catch (e) {
      setNote(message(e));
    }
  }, [path]);
  useEffect(() => {
    void (initial.sources.length ? api.buildPreviews(path, views.allSources(initial), true).catch((e) => setNote(message(e))) : Promise.resolve()).then(refresh);
    const id = setInterval(refresh, 700);
    return () => clearInterval(id);
  }, [refresh, path, initial]);

  // Videos may have been moved or deleted, or their drive isn't connected.
  const places = views.allSources(project).map((s) => s.path).join("|");
  useEffect(() => {
    const look = () => void api.missing(views.allSources(latest.current)).then((m) => setLost((old) => (old.join() === m.join() ? old : m)), () => {});
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [places]);

  // A finished export is noted on its match. It isn't an edit, so undo leaves it alone.
  useEffect(() => {
    const done = jobs.filter((j) => j.kind === "export" && j.status === "done" && j.output && exportsBegun.has(j.id) && latest.current.matches.some((m) => m.id === j.target));
    if (!done.length) return;
    const notes = new Map(done.map((j) => [j.target, { path: j.output!, at: new Date().toISOString(), key: exportsBegun.get(j.id)! }]));
    done.forEach((j) => exportsBegun.delete(j.id));
    const note = (p: Project): Project => ({ ...p, matches: p.matches.map((m) => (notes.has(m.id) ? { ...m, exported: notes.get(m.id) } : m)) });
    setHistory((h) => ({ past: h.past.map(note), now: note(h.now), future: h.future.map(note) }));
  }, [jobs]);

  // A finished matching goes into its camera. Not an edit either.
  useEffect(() => {
    for (const j of jobs.filter((j) => j.kind === "sync" && syncsBegun.has(j.id) && !["queued", "running"].includes(j.status))) {
      syncsBegun.delete(j.id);
      if (j.status !== "done") continue;
      const links = JSON.parse(j.output!);
      // Without a match, what was lined up before stays.
      const put = (p: Project) => (links.length ? views.setLinks(p, j.target, links) : p);
      setHistory((h) => ({ past: h.past.map(put), now: put(h.now), future: h.future.map(put) }));
      if (!links.length) setNote("The sound couldn't be matched with the main camera. Line the camera up by hand.");
    }
  }, [jobs]);
  const matchSound = async (p: Project, id: string) => {
    try {
      syncsBegun.add(await api.sync(path, p, id));
      await refresh();
    } catch (e) {
      setNote(message(e));
    }
  };
  /** Videos are where they belong, so the project can use them. */
  const landed = async (paths: string[], camera: boolean) => {
    try {
      const sources = await api.probe(paths);
      if (!camera) {
        // New files go at the end, so existing cuts keep their place.
        commit({ ...latest.current, sources: [...latest.current.sources, ...sources] });
        await api.buildPreviews(path, sources);
        return;
      }
      const { project: next, view } = views.addView(latest.current, sources);
      commit(next);
      setFocus("all");
      // Both wait in the same line, so the matching starts when the previews are there.
      await api.buildPreviews(path, views.allSources(next));
      await matchSound(next, view.id);
    } catch (e) {
      setNote(message(e));
    }
  };
  const bringIn = async (paths: string[], how: How, camera: boolean) => {
    setChosen(null);
    setNote("");
    if (how === "leave") return landed(paths, camera);
    try {
      const r = await api.bringIn(path, camera ? views.nextName(latest.current) : "Main", paths, how === "copy");
      if (r.paths) return await landed(r.paths, camera);
      copiesBegun.set(r.job!, { path, camera });
      await refresh();
    } catch (e) {
      setNote(message(e));
    }
  };
  // Copied videos come into the project when the last one is there, even if it was closed in between.
  useEffect(() => {
    for (const j of jobs.filter((j) => copiesBegun.get(j.id)?.path === path && !["queued", "running"].includes(j.status))) {
      const { camera } = copiesBegun.get(j.id)!;
      copiesBegun.delete(j.id);
      if (j.status === "done") void landed(JSON.parse(j.output!), camera);
    }
  }, [jobs]);
  const begun = useRef(false);
  useEffect(() => {
    if (arriving && !begun.current) { begun.current = true; void bringIn(arriving.paths, arriving.how, false); }
  }, []);
  const choose = async (camera: boolean) => {
    const paths = await pick.videos();
    if (!paths?.length) return;
    const known = new Set(views.allSources(latest.current).map((s) => s.path));
    const fresh = paths.filter((p) => !known.has(p));
    if (!fresh.length) return setNote("Those videos are already in the project.");
    if (camera && fresh.length < paths.length) return setNote("One of those videos is already in the project.");
    // Only projects with a folder of their own take videos in.
    if (!await api.isTidy(path).catch(() => false) || (await api.files(path, fresh).catch(() => null))?.inside) return landed(fresh, camera);
    setChosen({ paths: fresh, camera });
  };
  const addCamera = () => choose(true);
  const addVideos = () => choose(false);
  const findVideos = async () => {
    const paths = await pick.videos();
    if (!paths?.length) return;
    try {
      const all = views.allSources(latest.current);
      const found = await api.relink(all, paths);
      const n = Object.keys(found).length;
      // Where a file is isn't an edit either.
      setHistory((h) => ({ past: h.past.map((p) => views.setPaths(p, found)), now: views.setPaths(h.now, found), future: h.future.map((p) => views.setPaths(p, found)) }));
      setNote(n ? "" : "Those aren't the missing videos. They need the same length and picture size.");
    } catch (e) {
      setNote(message(e));
    }
  };
  const hold = (v: View) => attempt(() => {
    if (held?.view === v.id) {
      commit(views.pin(project, held, time));
      setHeld(null);
      return;
    }
    const at = views.viewAt(project, v, time);
    if (!at) throw new Error("That camera has no picture here. Move the playhead first.");
    player.current?.pause();
    setFocus("all");
    setHeld({ view: v.id, source: at.source.id, local: at.local });
  });

  const removeSource = (index: number) => attempt(() => {
    const from = project.sources.slice(0, index).reduce((n, s) => n + s.duration, 0);
    if (project.matches.some((m) => m.end > from + 0.01)) throw new Error("Only files after the last match can be removed.");
    commit({ ...project, sources: project.sources.filter((_, i) => i !== index) });
  });

  // --- moving around ----------------------------------------------------------
  const range: [number, number] = match ? [match.start, match.end] : [0, day];
  const seek = (t: number) => player.current?.seek(Math.min(range[1], Math.max(range[0], t)));
  const selectRally = useCallback((id: string) => {
    setRallyId(id);
    const all = (x: Match) => [...x.rallies, ...(x.maybe ?? [])];
    const m = latest.current.matches.find((x) => all(x).some((r) => r.id === id));
    const r = m && all(m).find((x) => x.id === id);
    if (m && r) player.current?.seek(Math.max(m.start, r.serve - latest.current.margins.before));
  }, []);
  const goTo = useCallback((t: number) => {
    setRallyId(null);
    player.current?.seek(t);
  }, []);
  const selectMatch = (id: string | null) => {
    setMatchId(id);
    setRallyId(null);
    setPending(null);
    setCourt(null);
    if (!id && panel === "settings") setPanel("rallies");
    const m = project.matches.find((x) => x.id === id);
    if (m && (time < m.start || time >= m.end)) player.current?.seek(m.start);
  };
  const neighbour = (dir: 1 | -1) => {
    // With "To check" or "Suggested" on, the arrows only go to those rallies.
    const m = need();
    const how = showing === "suggested" ? endings(m) : null;
    const list = how ? m.rallies.filter((r) => how.get(r.id)?.suggested) : showing === "all" ? [...m.rallies, ...edit.doubts(m)].sort((a, b) => a.serve - b.serve) : toCheck(m);
    const from = (rally ?? doubt)?.serve ?? time;
    const next = dir > 0 ? list.find((r) => r.serve > from) : list.findLast((r) => r.serve < from);
    if (next) selectRally(next.id);
  };
  const onTime = (t: number) => {
    setTime(t);
    if (!playing) return;
    // The selection follows the video. Between two rallies the last one stays
    // selected, so its end can still be corrected.
    const current = match && edit.currentRally(match, t, project.margins.before);
    if (current) setRallyId(current.id);
    if (match && t >= match.end) return player.current?.pause();
    if (cutOnly && match && !clips.some((c) => t >= c.start - 0.05 && t < c.end)) {
      const next = clips.find((c) => c.start > t);
      if (next) player.current?.seek(next.start);
      else player.current?.pause();
    }
  };

  // --- commands ----------------------------------------------------------------
  const frame = project.sources.length
    ? 1 / Math.min(60, (() => { let f = project.sources[0].fpsNum / project.sources[0].fpsDen; while (f > 60.5) f /= 2; return f; })())
    : 0.02;
  const newMatch = () => {
    const r = edit.addMatch(project, project.matches.length ? time : 0);
    commit(r.project);
    setMatchId(r.id);
    setRallyId(null);
  };
  /** Whether something the search wasn't sure of is a rally. */
  const answer = (id: string, yes: boolean) => {
    setMatch((yes ? edit.acceptDoubt : edit.dropDoubt)(need(), id));
    setRallyId(yes ? id : null);
  };
  const actions: Record<string, () => void> = {
    " ": () => player.current?.toggle(),
    s: () => {
      const m = need();
      if (edit.rallyAt(m, time)) throw new Error("There's already a rally here. Press I to move its serve.");
      setPending(time);
    },
    d: () => {
      if (pending === null) throw new Error("Press S at the serve first.");
      const r = edit.addRally(need(), pending, time);
      setMatch(r.match);
      setRallyId(r.id);
      setPending(null);
    },
    i: () => setMatch(edit.moveEdge(need(), needRally(), "serve", time)),
    o: () => setMatch(edit.moveEdge(need(), needRally(), "dead", time)),
    x: () => {
      const r = edit.split(need(), time);
      setMatch(r.match);
      setRallyId(r.id);
    },
    m: () => setMatch(edit.mergeNext(need(), needRally())),
    delete: () => {
      const m = need();
      if (doubt) return answer(doubt.id, false);
      const id = needRally();
      const i = m.rallies.findIndex((r) => r.id === id);
      setMatch(edit.removeRally(m, id));
      setRallyId((m.rallies[i + 1] ?? m.rallies[i - 1])?.id ?? null);
    },
    n: () => setMatch(edit.toggleSetStart(need(), time)),
    t: () => setMatch(edit.cycleServing(need(), needRally())),
    f: () => setMatch(edit.toggleFlag(need(), needRally())),
    r: () => setMatch(edit.toggleNoPoint(need(), needRally())),
    e: () => {
      if (doubt) return answer(doubt.id, true);
      const id = needRally();
      if (!endings(need()).get(id)?.suggested) throw new Error("There's no suggestion for this rally.");
      setMatch(confirm(need(), id));
    },
    c: () => setCutOnly((c) => !c),
    v: mute,
    b: () => { need(); setSight((v) => !v); },
    j: () => seek(time - 5),
    l: () => seek(time + 5),
    "+": () => setRate((r) => RATES[Math.min(RATES.length - 1, RATES.indexOf(r) + 1)]),
    "-": () => setRate((r) => RATES[Math.max(0, RATES.indexOf(r) - 1)]),
    arrowup: () => neighbour(-1),
    arrowdown: () => neighbour(1),
    escape: () => { setPending(null); if (court) endCourt(); setHeld(null); setMenu(false); },
    ...(extra.length && !court ? { "0": () => setFocus("all"), "1": () => setFocus("main"), ...Object.fromEntries(extra.map((v, i) => [String(i + 2), () => setFocus(v.id)])) } : {}),
  };
  const run = (key: string) => () => attempt(actions[key]);
  const onKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (document.querySelector("dialog[open]") || (el.matches("input, select, textarea") && !el.matches("[type=range]"))) return;
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === "z") e.shiftKey ? redo() : undo();
      else if (key === "y") redo();
      else return;
    } else if (key === "arrowleft" || key === "arrowright") {
      seek(time + (key === "arrowleft" ? -1 : 1) * (e.shiftKey ? 1 : frame));
    } else if (!e.altKey && actions[key]) {
      // Holding a key repeats movement only, never an edit.
      if (!e.repeat || ["j", "l", "arrowup", "arrowdown"].includes(key)) attempt(actions[key]);
    } else return;
    e.preventDefault();
    // A button clicked earlier shouldn't keep its focus ring and tooltip.
    if (el.matches("button")) el.blur();
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  const here = project.sources.length ? edit.locate(project, time) : null;
  const hereReady = here && previews[project.sources[here.index].id];
  const hereJob = here && jobs.find((j) => j.kind === "preview" && j.target === project.sources[here.index].id && (j.status === "running" || j.status === "queued"));
  // In the whole-day view, the matches around the playhead can be made longer or shorter.
  const before = project.matches.findLast((m) => m.start < time);
  const after = project.matches.find((m) => m.end > time);
  const activeCourt = match && edit.courtAt(match, time);
  const shownJobs = jobs.filter((j) => !hidden.includes(j.id) && (j.kind === "files" ? j.target === path && ["queued", "running", "failed"].includes(j.status) : j.kind === "sync" ? ["queued", "running", "failed"].includes(j.status) && extra.some((v) => v.id === j.target) : j.kind !== "preview" ? j.status !== "cancelled" && project.matches.some((m) => m.id === j.target) : ["queued", "running", "failed"].includes(j.status) && views.allSources(project).some((x) => x.id === j.target)));
  const removeSet = useCallback((i: number) => match && setMatch({ ...match, setStarts: match.setStarts.filter((_, k) => k !== i) }), [match, setMatch]);

  const moveEdge = (edge: "start" | "end") => () => match && attempt(() => commit(edit.moveMatchEdge(project, match.id, edge, time)));
  const answerRow = useCallback((id: string, yes: boolean) => {
    if (!match) return;
    setMatch((yes ? edit.acceptDoubt : edit.dropDoubt)(match, id));
    setRallyId((now) => (yes ? id : now === id ? null : now));
  }, [match, setMatch]);
  const confirmAll = useCallback(() => match && setMatch(confirm(match)), [match, setMatch]);
  const swapEnds = useCallback((set: number) => match && setMatch(edit.swapEnds(match, set)), [match, setMatch]);
  const tieBreak = useCallback((at: number | null) => match && setMatch(edit.setTieBreak(match, at)), [match, setMatch]);
  const endsChange = useCallback((at: number | null) => match && setMatch(edit.setEndsChange(match, at)), [match, setMatch]);
  const startSet = useCallback((t: number) => match && setMatch(edit.toggleSetStart(match, t)), [match, setMatch]);
  // Moments worth a look come with the search, so ask again when one finishes or the court changes.
  const searched = jobs.findLast((j) => j.kind === "detect" && j.target === matchId)?.status;
  const about = match && JSON.stringify([match.id, match.start, match.end, match.courts]);
  useEffect(() => {
    setMoments([]);
    if (!match?.courts.length || searched === "running" || searched === "queued") return;
    let current = true;
    api.detected(path, project, match.id, 1).then((d) => current && setMoments(d.waiting), () => {});
    return () => { current = false; };
  }, [about, searched]);
  const markCourt = () => {
    player.current?.pause();
    setDetecting(false);
    setCourtOf(null);
    if (extra.length) setFocus("main");
    setCourt(activeCourt?.corners ?? []);
  };
  const markViewCourt = (id: string) => match && attempt(() => {
    if (!views.viewAt(project, extra.find((v) => v.id === id)!, time)) throw new Error("That camera has no picture here. Move the playhead to where it was filming.");
    player.current?.pause();
    setCourtOf(id);
    setFocus(id);
    setCourt(views.viewCourtAt(match, id, time)?.corners ?? []);
  });
  const endCourt = () => { setCourt(null); if (extra.length) setFocus("all"); };
  const setSide = (side: Side) => match && rally && setMatch({ ...match, rallies: match.rallies.map((r) => (r.id === rally.id ? { ...r, serving: r.serving === side ? null : side } : r)) });
  const openFind = (view: "simple" | "details") => () => {
    player.current?.pause();
    setMenu(false);
    setDetecting(view);
  };
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => !(e.target as HTMLElement).closest(".menu, .menu-button") && setMenu(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);
  const progress = match && state(match, project);
  const check = () => {
    if (!match || !progress) return;
    const flagged = toCheck(match);
    setPanel("rallies");
    setShowing(flagged.length ? "flagged" : "all");
    // The next one from here, so pressing it again goes on.
    const id = (flagged.find((r) => r.serve > ((rally ?? doubt)?.serve ?? -1)) ?? flagged[0])?.id ?? progress.select;
    if (id) selectRally(id);
  };
  const toggleByHand = () => setByHand((v) => {
    try { localStorage.setItem(BY_HAND, v ? "no" : "yes"); } catch { /* only a convenience */ }
    return !v;
  });
  const onward = nextMatch(project);
  const search = jobs.findLast((j) => j.kind === "detect" && j.target === matchId);
  const waiting = project.sources.filter((s) => !previews[s.id]).length;
  // Previews that nobody is making: they were deleted to free up space, or making them failed.
  const without = views.allSources(project).filter((s) => !previews[s.id] && !lost.includes(s.id) && !jobs.some((j) => j.kind === "preview" && j.target === s.id && (j.status === "queued" || j.status === "running")));
  const menuItem = (icon: IconName, name: string, detail: string, onClick: () => void, disabled = false) => (
    <button disabled={disabled} onClick={() => { setMenu(false); onClick(); }}><Icon name={icon} /><span>{name}<small>{detail}</small></span></button>
  );

  return (
    <div className="editor">
      <header>
        <IconButton icon="back" name="All projects" onClick={async () => { await save(); if (written.current === latest.current) onClose(); }} />
        <strong className="project">{project.name}</strong>
        <small className={`saved ${saved}`} role="status"><Icon name="save" size={16} /><span className={saved === "failed" ? "" : "wide-only"}>{saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Not saved"}</span></small>
        <nav aria-label="Matches">
          <button aria-pressed={!match} onClick={() => selectMatch(null)}>Whole day</button>
          {project.matches.map((m) => (
            <button key={m.id} ref={m.id === matchId ? activeTab : null} aria-pressed={m.id === matchId} onClick={() => selectMatch(m.id)}>{m.name || "Unnamed match"}</button>
          ))}
        </nav>
        {match && <IconButton icon="settings" name="Match settings" aria-pressed={panel === "settings"} onClick={() => setPanel((p) => (p === "settings" ? "rallies" : "settings"))} />}
        {project.matches.length > 0 && <IconButton icon="plus" name="New match at the playhead" onClick={() => attempt(newMatch)} />}
        <span className="grow" />
        <IconButton icon="undo" name="Undo" shortcut="Ctrl Z" onClick={undo} disabled={!history.past.length} />
        <IconButton icon="redo" name="Redo" shortcut="Ctrl Y" onClick={redo} disabled={!history.future.length} />
        {match && match.rallies.length > 0 && (
          <>
            {progress!.step === "check" && <button className="with-icon primary" onClick={check}><Icon name="flag" />{progress!.text}</button>}
            <button className="with-icon" title="Find rallies" aria-label="Find rallies" onClick={openFind("simple")}><Icon name="find" /><span className="wide-only">Find rallies</span></button>
            <button className={`with-icon${progress!.step === "export" ? " primary" : ""}`} onClick={() => { player.current?.pause(); setExporting(true); }}><Icon name={progress!.step === "done" ? "check" : "export"} />{progress!.step === "done" ? "Exported" : "Export match"}</button>
          </>
        )}
        <IconButton icon="more" name="More" className="menu-button" aria-expanded={menu} onClick={() => setMenu((m) => !m)} />
        {menu && (
          <div className="menu">
            {menuItem("film", "Video files", `${project.sources.length} ${project.sources.length === 1 ? "file" : "files"}${waiting ? `, ${waiting} without a preview yet` : ""}`, () => setDialog("videos"))}
            {menuItem("camera", "Cameras", extra.length ? `Main camera and ${extra.length} more` : "Add a second point of view", () => setPanel("cameras"), !day)}
            {menuItem("keyboard", "Keyboard shortcuts", "Every key on one page", () => setDialog("shortcuts"))}
            {menuItem("details", "Search accuracy", "Comparison with your list, and report", openFind("details"), !match)}
            {menuItem("ball", "Show it the ball", "Helps it follow the ball better", () => { player.current?.pause(); setTeaching(true); }, !match?.rallies.length)}
            {menuItem("speed", "Search speed", "Graphics card or processor", () => setDialog("speed"))}
            {menuItem("update", "Check for updates", `You have version ${version}`, checkForUpdate)}
          </div>
        )}
      </header>

      <main>
        <div className="viewer">
        {lost.length > 0 && (
          <div className="notice row between files-note"><span>{lost.length === 1 ? "One video isn't" : `${lost.length} videos aren't`} where {lost.length === 1 ? "it was" : "they were"}. You can go on with the previews, but not export.</span><button onClick={findVideos}>Find {lost.length === 1 ? "it" : "them"}…</button></div>
        )}
        {without.length > 0 && asked && (
          <div className="notice row between files-note"><span>{without.length === 1 ? "One video has" : `${without.length} videos have`} no preview, so you can't watch or search {without.length === 1 ? "it" : "them"}.</span><button onClick={() => api.buildPreviews(path, without).then(refresh)}>Make {without.length === 1 ? "it" : "them"}</button></div>
        )}
        <Player ref={player} project={project} previews={previews} rate={rate} volume={sound.muted ? 0 : sound.volume} hidden={focus !== "all" && focus !== "main"}
          beside={extra.length > 0 && extra.map((v) => {
            const lines = match && views.viewCourtAt(match, v.id, time);
            return (
              <ViewPicture key={v.id} project={project} view={v} previews={previews} time={time} playing={playing} rate={rate} held={held?.view === v.id ? held : null}
                hidden={focus !== "all" && focus !== v.id} onToggle={() => player.current?.toggle()} onFocus={() => setFocus(focus === "all" ? v.id : "all")}>
                {court && courtOf === v.id ? <CourtEditor corners={court} onChange={setCourt} />
                  : !court && !playing && lines && <svg className="court" viewBox="0 0 1 1" preserveAspectRatio="none"><CourtLines corners={lines.corners} /></svg>}
              </ViewPicture>
            );
          })} onTime={onTime} onPlaying={setPlaying}>
          {court && !courtOf && <CourtEditor corners={court} onChange={setCourt} />}
          {!court && sight && match && hereReady && (
            <Sight key={match.id} path={path} project={project} match={match} time={time} ratio={project.sources[0].width / project.sources[0].height} onClose={() => setSight(false)} />
          )}
          {!court && !playing && activeCourt && !(sight && hereReady) && (
            <svg className="court" viewBox="0 0 1 1" preserveAspectRatio="none"><CourtLines corners={activeCourt.corners} /></svg>
          )}
          {!court && hereReady && match && cutOnly && !project.scoreboard?.off && <BoardOverlay project={project} match={match} time={time} />}
          {!court && hereReady && match && rally && time >= rally.serve - project.margins.before - 0.05 && time <= rally.dead + project.margins.after && (
            <ServeCue match={match} rally={rally} time={time} onSide={setSide} />
          )}
          {!hereReady && (
            <div className="empty">
              {!project.sources.length ? <><p>Add the video files of the day to begin.</p><button className="primary" onClick={addVideos}>Add videos</button></>
                : hereJob ? <p>Preparing the preview of this file{hereJob.status === "running" ? `: ${Math.floor(hereJob.progress * 100)}%` : ", others come first"}.</p>
                : <p>This file has no preview yet. See Video files in the menu.</p>}
            </div>
          )}
        </Player>
        {extra.length > 0 && !court && (
          <div className="segmented angles" role="group" aria-label="Cameras shown">
            {[["all", "All cameras"], ["main", "Main"], ...extra.map((v) => [v.id, v.name])].map(([id, name], i) => (
              <button key={id} aria-pressed={focus === id} title={`Key ${i}`} onClick={(e) => { setFocus(id); e.currentTarget.blur(); }}>{name}</button>
            ))}
          </div>
        )}

        {(court || note || pending !== null) && (
          <div className={court ? "note" : "note floating"} role="status">
            {court ? (
              <>
                <span>{court.length < 4 ? `Click the ${CORNER_NAMES[court.length]} corner${courtOf ? ", as this camera sees it" : ""}. It can be outside the picture.` : "Drag the corners until the lines match the court."}</span>
                <button className="primary" disabled={court.length < 4} onClick={() => attempt(() => { setMatch(courtOf ? views.setViewCourt(need(), courtOf, time, court) : edit.setCourt(need(), time, court)); endCourt(); })}>Save court</button>
                <button onClick={() => setCourt([])}>Start again</button>
                <button onClick={endCourt}>Cancel</button>
              </>
            ) : note ? <><span className="warn">{note}</span><IconButton icon="close" name="Dismiss" tip="above" onClick={() => setNote("")} /></>
              : <span>Serve marked. Press D when the ball is dead, or Escape to cancel.</span>}
          </div>
        )}
        </div>

        <div className="transport">
          <IconButton icon="rewind" name="Back 5 seconds" shortcut="J" tip="above" onClick={run("j")} disabled={!hereReady} />
          <IconButton icon={playing ? "pause" : "play"} name={playing ? "Pause" : "Play"} shortcut="Space" tip="above" className="play" onClick={run(" ")} disabled={!hereReady} />
          <IconButton icon="forward" name="Forward 5 seconds" shortcut="L" tip="above" onClick={run("l")} disabled={!hereReady} />
          <time>{edit.clock(time - range[0], true)} <small>/ {edit.clock(range[1] - range[0])}</small></time>
          <IconButton icon={sound.muted || !sound.volume ? "muted" : "sound"} name={sound.muted || !sound.volume ? "Unmute" : "Mute"} shortcut="V" tip="above" onClick={mute} />
          <input className="volume" type="range" aria-label="Volume" min={0} max={1} step={0.05} value={sound.muted ? 0 : sound.volume}
            onChange={(e) => setSound({ volume: +e.target.value, muted: false })} />
          <select aria-label="Speed" value={rate} onChange={(e) => { setRate(+e.target.value); e.target.blur(); }}>
            {RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
          </select>
          <button className="with-icon toggle" aria-pressed={cutOnly} disabled={!match} onClick={run("c")}><Icon name="cut" size={18} />Only rallies</button>
          <IconButton icon="eye" name="What RallyCut sees" shortcut="B" tip="above" aria-pressed={sight} disabled={!match} onClick={run("b")} />
          <span className="grow" />
          <span className="marks">
            {match && (byHand || pending !== null || !match.rallies.length) && (
              <>
                <button onClick={run("s")}>Serve <kbd>S</kbd></button>
                <button disabled={pending === null} onClick={run("d")}>Ball dead <kbd>D</kbd></button>
              </>
            )}
            {match && match.rallies.length > 0 && <button className="toggle" aria-pressed={byHand} title="Buttons to add a rally the search missed" onClick={(e) => { toggleByHand(); e.currentTarget.blur(); }}>Mark by hand</button>}
            {match && <button disabled={!match.rallies.length} onClick={run("n")}>New set <kbd>N</kbd></button>}
          </span>
        </div>

        {day > 0 && (
          <Timeline project={project} match={match} range={range} time={time} selected={rallyId} pending={pending}
            onSeek={seek} onSelect={setRallyId} onSelectMatch={selectMatch} onChange={setMatch} />
        )}
      </main>

      <aside>
        {panel === "cameras" ? (
          <CamerasPanel project={project} match={match} time={time} previews={previews} jobs={jobs} held={held} onAdd={addCamera} onClose={() => { setHeld(null); setPanel("rallies"); }}
            onRename={(id, name) => commit(views.renameView(project, id, name))} onRemove={(id) => { commit(views.removeView(project, id)); setNote("The camera was removed. Undo brings it back."); }}
            onMatchSound={(id) => void matchSound(project, id)} onByHand={(id) => commit(views.setLinks(project, id, views.guessLinks(project, extra.find((v) => v.id === id)!), true))}
            onNudge={(id, by) => commit(views.nudge(project, id, by))} onHold={hold} onCourt={markViewCourt} />
        ) : !match ? (
          <div className="settings">
            <h2>Whole day <small>{edit.clock(day)}</small></h2>
            {!project.matches.length ? (
              <>
                <p className="hint">{day ? "Create the first match, then find its rallies. It covers the whole day until you add the next one." : "Add your videos first."}</p>
                <button className="with-icon primary" disabled={!day} onClick={() => attempt(newMatch)}><Icon name="plus" />Create the first match</button>
              </>
            ) : (
              <>
                <div className="day-matches">
                  {project.matches.map((m) => <MatchRow key={m.id} project={project} match={m} onOpen={() => selectMatch(m.id)} />)}
                </div>
                {onward && <button className="with-icon primary" onClick={() => selectMatch(onward.id)}>Continue with {onward.name || "the match"}</button>}
                <h3>At the playhead</h3>
                <button className="with-icon" onClick={() => attempt(newMatch)}><Icon name="plus" />Start a new match</button>
                {before && <button className="with-icon" onClick={() => attempt(() => commit(edit.moveMatchEdge(project, before.id, "end", time)))}><Icon name="endHere" />End {before.name || "the match"} here</button>}
                {after && <button className="with-icon" onClick={() => attempt(() => commit(edit.moveMatchEdge(project, after.id, "start", time)))}><Icon name="serveHere" />Start {after.name || "the match"} here</button>}
              </>
            )}
          </div>
        ) : panel === "settings" ? (
          <MatchSettings match={match} margins={project.margins} onMargins={(margins) => commit({ ...project, margins })} hasCourt={!!activeCourt} onChange={setMatch} onClose={() => setPanel("rallies")} onCourt={markCourt}
            onStart={moveEdge("start")} onEnd={moveEdge("end")}
            onDelete={() => { commit({ ...project, matches: project.matches.filter((m) => m.id !== match.id) }); selectMatch(null); setNote(`${match.name || "The match"} was deleted. Undo brings it back.`); }} />
        ) : match.rallies.length ? (
          <>
            {rally ? <RallyTools match={match} rally={rally} run={run} onSide={setSide} onScore={(score) => setMatch(edit.setScoreBefore(match, rally.id, score))} onHow={(how) => setMatch(setHow(match, rally.id, how))} /> : doubt ? <DoubtTools match={match} doubt={doubt} onAnswer={(yes) => attempt(() => answer(doubt.id, yes))} /> : <p className="hint tools">Select a rally to change it, or press ↓ for the next one.</p>}
            <RallyList match={match} selected={rallyId} showing={showing} onShow={setShowing} onConfirmAll={confirmAll} onSelect={selectRally} onGo={goTo} onRemoveSet={removeSet} onStartSet={startSet} onSwapEnds={swapEnds} onEndsChange={endsChange} onTieBreak={tieBreak} waiting={moments} onAnswer={answerRow} />
          </>
        ) : (
          <div className="settings">
            <h2>{match.name || "New match"} <small>{edit.clock(match.end - match.start)}</small></h2>
            <section>
              <h3>1. Set its start and end</h3>
              <p className="hint">Move the playhead to where the match really starts or ends, then:</p>
              <MatchRange match={match} onStart={moveEdge("start")} onEnd={moveEdge("end")} />
            </section>
            <section>
              <h3>2. Mark the court</h3>
              <p className="hint">{activeCourt ? "The court is marked." : "Its corners are needed to find the rallies."}</p>
              <button className={`with-icon${activeCourt ? "" : " primary"}`} disabled={!hereReady} onClick={markCourt}><Icon name="court" />{activeCourt ? "Adjust court" : "Mark court"}</button>
            </section>
            <section>
              <h3>3. Find the rallies</h3>
              <p className="hint">Mark where sets 2 and 3 start afterwards, once the rallies are there.</p>
              <button className={`with-icon${activeCourt ? " primary" : ""}`} disabled={!activeCourt} onClick={openFind("simple")}>
                <Icon name="find" />{search?.status === "running" ? `Searching: ${Math.floor(search.progress * 100)}%` : search?.status === "queued" ? "Waiting to search" : search?.status === "done" ? "See the rallies it found" : "Find rallies"}
              </button>
            </section>
            <p className="hint">To mark them yourself, press <kbd>S</kbd> when the server hits the ball and <kbd>D</kbd> when the ball is dead.</p>
          </div>
        )}
      </aside>

      {shownJobs.length > 0 && (
        <div className="jobs">
          {shownJobs.map((j) => (
            <div key={j.id} className={j.status}>
              <span>{j.label}</span>
              {j.status === "running" && <progress value={j.progress} aria-label={j.label} />}
              <small>{j.status === "running" ? `${Math.floor(j.progress * 100)}%` : j.status === "queued" ? "Waiting" : j.status === "done" ? (j.kind === "detect" ? `Done${j.output ? ` in ${j.output}` : ""}. Open Find rallies to see the result.` : <>Done{j.note && ` in ${j.note}`}: <button className="link path" title="Show it in the file explorer" onClick={() => showInFolder(j.output!).catch(() => setNote("Couldn't open the folder. The video may have been moved."))}>{j.output}</button></>) : j.error}</small>
              {j.status === "running" || j.status === "queued"
                ? <button className="link" onClick={() => api.cancel(j.id).then(refresh)}>Stop</button>
                : <button className="link" onClick={() => setHidden((h) => [...h, j.id])}>Dismiss</button>}
            </div>
          ))}
        </div>
      )}

      {teaching && match && <Teach path={path} project={project} match={match} onClose={() => setTeaching(false)} />}
      {dialog === "speed" && <CardDialog searching={jobs.some((j) => j.kind === "detect" && (j.status === "running" || j.status === "queued"))} onClose={() => setDialog(null)} />}
      {dialog === "shortcuts" && (
        <Dialog title="Keyboard shortcuts" onClose={() => setDialog(null)}>
          <dl>{KEYS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
          <p className="hint">On the timeline, scroll to zoom, hold Shift to move sideways, and drag a rally's edges to adjust it.</p>
        </Dialog>
      )}
      {chosen && <ArrivalDialog path={path} paths={chosen.paths} onAdd={(how) => bringIn(chosen.paths, how, chosen.camera)} onClose={() => setChosen(null)} />}
      {dialog === "videos" && (
        <Dialog title="Video files" onClose={() => setDialog(null)}>
          {project.sources.map((s, i) => {
            const job = jobs.findLast((j) => j.kind === "preview" && j.target === s.id);
            const failed = !previews[s.id] && (job?.status === "failed" || job?.status === "cancelled");
            return (
              <div key={s.id} className="source" title={s.path}>
                <span>{base(s.path)}<small>{edit.clock(s.duration)}, {s.height}p {Math.round(s.fpsNum / s.fpsDen)} fps, {lost.includes(s.id) && "can't be found, "}{previews[s.id] ? "preview ready" : job?.status === "running" ? `preview ${Math.floor(job.progress * 100)}%` : failed ? "no preview" : "preview waiting"}</small></span>
                {failed && <button onClick={() => api.buildPreviews(path, [s]).then(refresh)}>Retry</button>}
                <IconButton icon="trash" name="Remove" onClick={() => removeSource(i)} />
              </div>
            );
          })}
          {note && <p className="notice" role="alert">{note}</p>}
          <button className="with-icon" onClick={addVideos}><Icon name="plus" />Add videos</button>
        </Dialog>
      )}
      {detecting && match && (
        <DetectDialog path={path} project={project} match={match} job={jobs.findLast((j) => j.kind === "detect" && j.target === match.id)}
          details={detecting === "details"} onMarkCourt={markCourt}
          onStarted={refresh} onUse={(r, maybe) => { setMatch(edit.useDetected(match, r, maybe)); setRallyId(null); }} onAdd={(r, maybe) => setMatch(edit.addDetected(match, r, maybe))} onGo={seek} onClose={() => setDetecting(false)} />
      )}
      {exporting && match && <ExportDialog path={path} project={project} match={match} playhead={time} onResult={(result) => commit({ ...project, result })} onStarted={(job) => { exportsBegun.set(job, exportKey(match, project)); void refresh(); }} onMargins={(margins) => commit({ ...project, margins })} onMatch={setMatch} onScoreboard={(scoreboard) => commit({ ...project, scoreboard })} onClose={() => setExporting(false)} />}
    </div>
  );
}
