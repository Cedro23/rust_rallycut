import { useEffect, useState } from "react";
import { api, message, type Speeds } from "./api";
import { Dialog } from "./Dialog";

const KEY = "rallycut.card";
export const wantsCard = () => {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
};

/** Where searches run, and how fast each way is. */
export function CardDialog({ searching, onClose }: { searching: boolean; onClose: () => void }) {
  const [wanted, setWanted] = useState(wantsCard);
  const [status, setStatus] = useState<{ card: string | null; reason: string | null } | null>(null);
  const [speed, setSpeed] = useState<Speeds | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setStatus(null);
    api.engine(wanted).then((s) => current && setStatus(s), (e) => current && setError(message(e)));
    return () => { current = false; };
  }, [wanted]);
  const change = (on: boolean) => {
    try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* then it only lasts until the app is closed */ }
    setWanted(on);
  };
  const compare = async () => {
    setBusy(true);
    setError("");
    try {
      setSpeed(await api.speed());
      setStatus(await api.engine(wanted));
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  const row = (name: string, value: number, top: number) => (
    <tr key={name}><th>{name}</th><td><span className="bar" style={{ width: `${(value / top) * 100}%` }} /></td><td>{Math.round(value).toLocaleString("en-GB")} frames/s</td></tr>
  );
  const top = Math.max(speed?.processor ?? 0, ...(speed?.cards.map((c) => c.speed ?? 0) ?? []));
  return (
    <Dialog title="Search speed" onClose={onClose}>
      <label className="check"><span className="row"><input type="checkbox" checked={wanted} disabled={searching || busy} onChange={(e) => change(e.target.checked)} />Use the graphics card if it's faster</span></label>
      <p role="status">{!status ? "Checking what's fastest, a few seconds…" : status.card ? `Searches run on the ${status.card}.` : "Searches run on the processor."}</p>
      {status && !status.card && wanted && status.reason && <p className="hint">{status.reason}</p>}
      {speed && (
        <>
          <table className="speeds"><tbody>
            {row("Processor", speed.processor, top)}
            {speed.cards.map((c) => c.speed !== null && row(c.name, c.speed, top))}
          </tbody></table>
          {speed.cards.map((c) => c.reason && <p className="hint" key={c.name}>{c.reason}</p>)}
          {!wanted && speed.fastest !== null && <p>The {speed.cards[speed.fastest].name} is faster. Tick the box above to use it.</p>}
          <p className="hint">Only looking for the ball. A whole search also has to read the video, find the players and listen for whistles, so it may gain less.</p>
        </>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
      {searching && <p className="hint">Wait for the search to finish before you change or compare this.</p>}
      <button disabled={!status || busy || searching} onClick={compare}>{busy ? "Comparing, a few seconds each…" : speed ? "Compare again" : "Compare the speed"}</button>
    </Dialog>
  );
}
