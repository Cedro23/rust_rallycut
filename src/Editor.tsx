import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api, message, pick } from "./api";
import { CORNER_NAMES, CourtEditor, CourtLines } from "./Court";
import { DetectDialog } from "./DetectDialog";
import * as edit from "./edit";
import { ExportDialog } from "./ExportDialog";
import { Player, type PlayerHandle } from "./Player";
import { RallyList } from "./RallyList";
import { Timeline } from "./Timeline";
import type { Corners, Job, Match, Project } from "./types";

const RATES = [0.25, 0.5, 1, 1.5, 2, 4];
const KEYS: [string, string][] = [
  ["Space", "Play or pause"], ["S", "Serve contact"], ["D", "Ball dead"], ["← →", "One frame"], ["Shift ← →", "One second"],
  ["J  L", "5 seconds back, forward"], ["↑ ↓", "Previous, next rally"], ["I  O", "Move the serve, the end, to the playhead"],
  ["X", "Split at the playhead"], ["M", "Merge with the next rally"], ["Delete", "Delete the rally"], ["N", "New set starts here"],
  ["T", "Serving side"], ["F", "Flag for checking"], ["R", "Replay, no point"], ["C", "Play only the rallies"], ["+  -", "Speed"], ["V", "Mute or unmute"], ["Ctrl Z / Y", "Undo, redo"],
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
const base = (p: string) => p.split(/[\\/]/).pop();

export function Editor({ path, initial, saveRef, onClose }: { path: string; initial: Project; saveRef: RefObject<() => Promise<void>>; onClose: () => void }) {
  const [history, setHistory] = useState({ past: [] as Project[], now: initial, future: [] as Project[] });
  const project = history.now;
  const [matchId, setMatchId] = useState<string | null>(initial.matches[0]?.id ?? null);
  const [rallyId, setRallyId] = useState<string | null>(null);
  const [time, setTime] = useState(initial.matches[0]?.start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [sound, setSound] = useState(readSound);
  const [cutOnly, setCutOnly] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [court, setCourt] = useState<Corners | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [jobs, setJobs] = useState<Job[]>([]);
  const [hidden, setHidden] = useState<number[]>([]);
  const [saved, setSaved] = useState<"saved" | "saving" | "failed">("saved");
  const [note, setNote] = useState("");
  const [exporting, setExporting] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [help, setHelp] = useState(false);
  const player = useRef<PlayerHandle>(null);

  const match = project.matches.find((m) => m.id === matchId) ?? null;
  const rally = match?.rallies.find((r) => r.id === rallyId) ?? null;
  const day = edit.dayLength(project);
  const clips = useMemo(() => (match ? edit.clips(match, project.margins) : []), [match, project.margins]);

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
      const ready = await api.previews(path, latest.current.sources);
      setPreviews((old) => (JSON.stringify(old) === JSON.stringify(ready) ? old : ready));
      setJobs(await api.jobs());
    } catch (e) {
      setNote(message(e));
    }
  }, [path]);
  useEffect(() => {
    if (initial.sources.length) api.buildPreviews(path, initial.sources).catch((e) => setNote(message(e)));
    void refresh();
    const id = setInterval(refresh, 700);
    return () => clearInterval(id);
  }, [refresh, path, initial.sources]);

  const addVideos = async () => {
    const paths = await pick.videos();
    if (!paths?.length) return;
    try {
      const known = new Set(project.sources.map((s) => s.path));
      const fresh = paths.filter((p) => !known.has(p));
      if (!fresh.length) return setNote("Those videos are already in the project.");
      const sources = await api.probe(fresh);
      // New files go at the end, so existing cuts keep their place.
      commit({ ...latest.current, sources: [...latest.current.sources, ...sources] });
      await api.buildPreviews(path, sources);
      setNote("");
    } catch (e) {
      setNote(message(e));
    }
  };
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
    const m = latest.current.matches.find((x) => x.rallies.some((r) => r.id === id));
    const r = m?.rallies.find((x) => x.id === id);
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
    const m = project.matches.find((x) => x.id === id);
    if (m && (time < m.start || time >= m.end)) player.current?.seek(m.start);
  };
  const neighbour = (dir: 1 | -1) => {
    const list = need().rallies;
    const i = list.findIndex((r) => r.id === rallyId);
    const next = i >= 0 ? list[i + dir] : dir > 0 ? list.find((r) => r.serve > time) : list.findLast((r) => r.serve < time);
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
      const id = needRally();
      const i = m.rallies.findIndex((r) => r.id === id);
      setMatch(edit.removeRally(m, id));
      setRallyId((m.rallies[i + 1] ?? m.rallies[i - 1])?.id ?? null);
    },
    n: () => setMatch(edit.toggleSetStart(need(), time)),
    t: () => setMatch(edit.cycleServing(need(), needRally())),
    f: () => setMatch(edit.toggleFlag(need(), needRally())),
    r: () => setMatch(edit.toggleNoPoint(need(), needRally())),
    c: () => setCutOnly((c) => !c),
    v: mute,
    j: () => seek(time - 5),
    l: () => seek(time + 5),
    "+": () => setRate((r) => RATES[Math.min(RATES.length - 1, RATES.indexOf(r) + 1)]),
    "-": () => setRate((r) => RATES[Math.max(0, RATES.indexOf(r) - 1)]),
    arrowup: () => neighbour(-1),
    arrowdown: () => neighbour(1),
    escape: () => { setPending(null); setCourt(null); },
  };
  const run = (key: string) => () => attempt(actions[key]);
  const onKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (exporting || detecting || (el.matches("input, select, textarea") && !el.matches("[type=range]"))) return;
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
  const shownJobs = jobs.filter((j) => !hidden.includes(j.id) && (j.kind !== "preview" ? j.status !== "cancelled" && project.matches.some((m) => m.id === j.target) : ["queued", "running", "failed"].includes(j.status) && project.sources.some((x) => x.id === j.target)));
  const removeSet = useCallback((i: number) => match && setMatch({ ...match, setStarts: match.setStarts.filter((_, k) => k !== i) }), [match, setMatch]);

  return (
    <div className="editor">
      <header>
        <button className="link" onClick={async () => { await save(); if (written.current === latest.current) onClose(); }}>All projects</button>
        <strong>{project.name}</strong>
        <small className={saved}>{saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Not saved"}</small>
        <span className="grow" />
        <button onClick={undo} disabled={!history.past.length}>Undo</button>
        <button onClick={redo} disabled={!history.future.length}>Redo</button>
        <button onClick={() => setHelp((h) => !h)} aria-expanded={help}>Shortcuts</button>
        <button disabled={!match} onClick={() => { player.current?.pause(); setDetecting(true); }}>Find rallies</button>
        <button className="primary" disabled={!match?.rallies.length} onClick={() => { player.current?.pause(); setExporting(true); }}>Export match</button>
      </header>

      <aside className="left">
        <h2>Matches</h2>
        <button className="item" aria-pressed={!match} onClick={() => selectMatch(null)}>Whole day <small>{edit.clock(day)}</small></button>
        {project.matches.map((m) => (
          <button key={m.id} className="item" aria-pressed={m.id === matchId} onClick={() => selectMatch(m.id)}>
            {m.name || "Unnamed match"} <small>{m.rallies.length} {m.rallies.length === 1 ? "rally" : "rallies"}</small>
          </button>
        ))}
        <button disabled={!day} onClick={() => attempt(newMatch)}>
          {project.matches.length ? "New match at playhead" : "Create the first match"}
        </button>

        <h2>Video files</h2>
        {project.sources.map((s, i) => {
          const job = jobs.findLast((j) => j.kind === "preview" && j.target === s.id);
          return (
            <div key={s.id} className="source" title={s.path}>
              <span>{base(s.path)}</span>
              <small>
                {edit.clock(s.duration)}, {s.height}p {Math.round(s.fpsNum / s.fpsDen)} fps
                {!previews[s.id] && (job?.status === "running" ? `, preview ${Math.floor(job.progress * 100)}%` : job?.status === "failed" || job?.status === "cancelled" ? ", no preview" : ", preview waiting")}
              </small>
              <span>
                {!previews[s.id] && (job?.status === "failed" || job?.status === "cancelled") && (
                  <button className="link" onClick={() => api.buildPreviews(path, [s]).then(refresh)}>Retry</button>
                )}
                <button className="link" onClick={() => removeSource(i)}>Remove</button>
              </span>
            </div>
          );
        })}
        <button onClick={addVideos}>Add videos</button>
      </aside>

      <main>
        <Player ref={player} project={project} previews={previews} rate={rate} volume={sound.muted ? 0 : sound.volume} onTime={onTime} onPlaying={setPlaying}>
          {court && <CourtEditor corners={court} onChange={setCourt} />}
          {!court && !playing && activeCourt && (
            <svg className="court" viewBox="0 0 1 1" preserveAspectRatio="none"><CourtLines corners={activeCourt.corners} /></svg>
          )}
          {!hereReady && (
            <div className="empty">
              {!project.sources.length ? <><p>Add the video files of the day to begin.</p><button className="primary" onClick={addVideos}>Add videos</button></>
                : hereJob ? <p>Preparing the preview of this file{hereJob.status === "running" ? `: ${Math.floor(hereJob.progress * 100)}%` : ", others come first"}.</p>
                : <p>This file has no preview yet.</p>}
            </div>
          )}
        </Player>

        <div className="note" role="status">
          {court ? (
            <>
              <span>{court.length < 4 ? `Click the ${CORNER_NAMES[court.length]} corner. It can be outside the picture.` : "Drag the corners until the lines match the court."}</span>
              <button className="primary" disabled={court.length < 4} onClick={() => attempt(() => { setMatch(edit.setCourt(need(), time, court)); setCourt(null); })}>Save court</button>
              <button onClick={() => setCourt([])}>Start again</button>
              <button onClick={() => setCourt(null)}>Cancel</button>
            </>
          ) : note ? <span className="warn">{note}</span>
            : pending !== null ? <span>Serve marked. Press D when the ball is dead, or Escape to cancel.</span>
            : !match && day ? <span>{project.matches.length ? "Choose a match, or play to where the next one starts." : "Create a match, then mark its rallies."}</span>
            : null}
        </div>

        <div className="transport">
          <button className="play" onClick={run(" ")} disabled={!hereReady}>{playing ? "Pause" : "Play"}</button>
          <time>{edit.clock(time - range[0], true)} <small>/ {edit.clock(range[1] - range[0])}</small></time>
          <select aria-label="Speed" value={rate} onChange={(e) => { setRate(+e.target.value); e.target.blur(); }}>
            {RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
          </select>
          <span className="sound">
            <button onClick={mute} aria-pressed={sound.muted} title="Mute or unmute (V)">{sound.muted || !sound.volume ? "Unmute" : "Mute"}</button>
            <input type="range" aria-label="Volume" min={0} max={1} step={0.05} value={sound.muted ? 0 : sound.volume}
              onChange={(e) => setSound({ volume: +e.target.value, muted: false })} />
          </span>
          <label className="check"><input type="checkbox" checked={cutOnly} onChange={(e) => { setCutOnly(e.target.checked); e.target.blur(); }} /> Only rallies</label>
          <span className="grow" />
          <span className="marks">
          <button disabled={!match} onClick={run("s")}>Serve <kbd>S</kbd></button>
          <button disabled={pending === null} onClick={run("d")}>Ball dead <kbd>D</kbd></button>
          <button disabled={!match} onClick={run("n")}>New set <kbd>N</kbd></button>
          </span>
        </div>

        {day > 0 && (
          <Timeline project={project} match={match} range={range} time={time} selected={rallyId} pending={pending}
            onSeek={seek} onSelect={setRallyId} onSelectMatch={selectMatch} onChange={setMatch} />
        )}
      </main>

      <aside className="right">
        {match ? (
          <>
            <div className="fields">
              <label>Match<input value={match.name} onChange={(e) => setMatch({ ...match, name: e.target.value })} /></label>
              <label>Team A<input maxLength={3} placeholder="AAA" value={match.teamA} onChange={(e) => setMatch({ ...match, teamA: e.target.value.toUpperCase() })} /></label>
              <label>Team B<input maxLength={3} placeholder="BBB" value={match.teamB} onChange={(e) => setMatch({ ...match, teamB: e.target.value.toUpperCase() })} /></label>
            </div>
            <div className="row wrap">
              <button onClick={() => attempt(() => commit(edit.moveMatchEdge(project, match.id, "start", time)))}>Match starts here</button>
              <button onClick={() => attempt(() => commit(edit.moveMatchEdge(project, match.id, "end", time)))}>Match ends here</button>
              <button onClick={() => { player.current?.pause(); setCourt(activeCourt?.corners ?? []); }}>{activeCourt ? "Adjust court" : "Mark court"}</button>
              <button onClick={() => { commit({ ...project, matches: project.matches.filter((m) => m.id !== match.id) }); selectMatch(null); }}>Delete match</button>
            </div>
            {rally && (
              <div className="selected-rally">
                <div className="row wrap">
                  <button onClick={run("i")}>Serve here <kbd>I</kbd></button>
                  <button onClick={run("o")}>End here <kbd>O</kbd></button>
                  <button onClick={run("x")}>Split <kbd>X</kbd></button>
                  <button onClick={run("m")}>Merge <kbd>M</kbd></button>
                  <button onClick={run("t")}>Side <kbd>T</kbd></button>
                  <button onClick={run("f")}>{rally.flagged ? "Unflag" : "Flag"} <kbd>F</kbd></button>
                  <button onClick={run("r")}>{rally.noPoint ? "Counts" : "No point"} <kbd>R</kbd></button>
                  <button onClick={run("delete")}>Delete <kbd>Del</kbd></button>
                </div>
              </div>
            )}
            {match.rallies.length ? <RallyList match={match} selected={rallyId} onSelect={selectRally} onGo={goTo} onRemoveSet={removeSet} />
              : <p className="hint">No rallies yet. Mark the court, then click Find rallies. To mark them yourself, press S when the server hits the ball and D when the ball is dead.</p>}
          </>
        ) : (
          <>
            <p className="hint">Rallies appear here once a match is selected.</p>
            {before && <button onClick={() => attempt(() => commit(edit.moveMatchEdge(project, before.id, "end", time)))}>End {before.name || "the match"} at the playhead</button>}
            {after && <button onClick={() => attempt(() => commit(edit.moveMatchEdge(project, after.id, "start", time)))}>Start {after.name || "the match"} at the playhead</button>}
          </>
        )}
      </aside>

      {shownJobs.length > 0 && (
        <div className="jobs">
          {shownJobs.map((j) => (
            <div key={j.id} className={j.status}>
              <span>{j.label}</span>
              {j.status === "running" && <progress value={j.progress} aria-label={j.label} />}
              <small>{j.status === "running" ? `${Math.floor(j.progress * 100)}%` : j.status === "queued" ? "Waiting" : j.status === "done" ? (j.kind === "detect" ? "Done. Open Find rallies to see the result." : `Done: ${j.output}`) : j.error}</small>
              {j.status === "running" || j.status === "queued"
                ? <button className="link" onClick={() => api.cancel(j.id).then(refresh)}>Stop</button>
                : <button className="link" onClick={() => setHidden((h) => [...h, j.id])}>Dismiss</button>}
            </div>
          ))}
        </div>
      )}
      {help && (
        <div className="help">
          <dl>{KEYS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
          <p>On the timeline, scroll to zoom, hold Shift to move sideways, and drag a rally's edges to adjust it.</p>
        </div>
      )}
      {detecting && match && (
        <DetectDialog path={path} project={project} match={match} job={jobs.findLast((j) => j.kind === "detect" && j.target === match.id)}
          onStarted={refresh} onUse={(r) => { setMatch(edit.useDetected(match, r)); setRallyId(null); }} onAdd={(r) => setMatch(edit.addDetected(match, r))} onGo={seek} onClose={() => setDetecting(false)} />
      )}
      {exporting && match && <ExportDialog project={project} match={match} onMargins={(margins) => commit({ ...project, margins })} onClose={() => setExporting(false)} />}
    </div>
  );
}
