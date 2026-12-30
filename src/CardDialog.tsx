import { useEffect, useState } from "react";
import { api, message } from "./api";
import { Dialog } from "./Dialog";

const KEY = "rallycut.card";
export const wantsCard = () => {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
};

/** Where searches run, and how fast each way is. */
export function CardDialog({ searching, onClose }: { searching: boolean; onClose: () => void }) {
  const [wanted, setWanted] = useState(wantsCard);
  const [status, setStatus] = useState<{ card: boolean; reason: string | null } | null>(null);
  const [speed, setSpeed] = useState<{ card: number | null; processor: number; difference: number | null } | null>(null);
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
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  const row = (name: string, value: number, top: number) => (
    <tr><th>{name}</th><td><span className="bar" style={{ width: `${(value / top) * 100}%` }} /></td><td>{Math.round(value).toLocaleString("en-GB")} frames/s</td></tr>
  );
  const top = Math.max(speed?.card ?? 0, speed?.processor ?? 0);
  return (
    <Dialog title="Search speed" onClose={onClose}>
      <label className="check"><span className="row"><input type="checkbox" checked={wanted} disabled={searching || busy} onChange={(e) => change(e.target.checked)} />Search with the graphics card</span></label>
      <p role="status">{!status ? "Checking…" : status.card ? "Your graphics card works, and gives the same answers as the processor." : !wanted ? "Searches run on the processor." : "Searches run on the processor, because the graphics card can't be used."}</p>
      {status && !status.card && wanted && status.reason && <p className="hint">{status.reason}</p>}
      {speed && (
        <>
          <table className="speeds"><tbody>
            {speed.card !== null && row("Graphics card", speed.card, top)}
            {row("Processor", speed.processor, top)}
          </tbody></table>
          <p className="hint">Only looking for the ball. A whole search also has to read the video, find the players and listen for whistles, so it may gain less.</p>
        </>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
      {searching && <p className="hint">Wait for the search to finish before you change or compare this.</p>}
      <button disabled={!status || busy || searching} onClick={compare}>{busy ? "Comparing, about 15 seconds…" : speed ? "Compare again" : "Compare the speed"}</button>
    </Dialog>
  );
}
