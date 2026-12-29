import { isTauri } from "@tauri-apps/api/core";
import type { Update } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { api, message } from "./api";

const CHECK = "rallycut:check-for-update";
export const checkForUpdate = () => { window.dispatchEvent(new Event(CHECK)); };

/** Offers a newer version when there is one. Nothing is installed without a click. */
export function Updater({ beforeInstall }: { beforeInstall: () => Promise<void> }) {
  const [update, setUpdate] = useState<Update | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [news, setNews] = useState("");

  useEffect(() => {
    const installed = isTauri() && !import.meta.env.DEV;
    const check = async () => {
      if (!installed) return false;
      const found = await (await import("@tauri-apps/plugin-updater")).check();
      if (found) setUpdate(found);
      return !!found;
    };
    // At startup, being offline is no reason to bother anyone.
    check().catch(() => undefined);
    const asked = () => {
      setNews("Checking for updates…");
      check().then((found) => setNews(found ? "" : installed ? "You have the latest version." : "Only the installed app can update itself."), () => setNews("Couldn't check for updates. Are you online?"));
    };
    window.addEventListener(CHECK, asked);
    return () => window.removeEventListener(CHECK, asked);
  }, []);
  if (!update) {
    return news ? <div className="update" role="status"><div className="row between"><span>{news}</span><button onClick={() => setNews("")}>OK</button></div></div> : null;
  }

  const install = async () => {
    try {
      const busy = (await api.jobs()).some((j) => j.status === "running" || j.status === "queued");
      if (busy) return setError("Wait until the previews, searches and exports are done, then update.");
      setError("");
      setProgress(0);
      let size = 0;
      let done = 0;
      await update.download((e) => {
        if (e.event === "Started") size = e.data.contentLength ?? 0;
        if (e.event === "Progress") {
          done += e.data.chunkLength;
          if (size) setProgress(done / size);
        }
      });
      await beforeInstall();
      await update.install();
      await (await import("@tauri-apps/plugin-process")).relaunch();
    } catch (e) {
      setProgress(null);
      setError(`The update didn't work: ${message(e)}`);
    }
  };
  return (
    <div className="update" role="status">
      <strong>RallyCut {update.version} is available</strong>
      {error && <span className="warn">{error}</span>}
      {progress === null ? (
        <div className="row">
          <button className="primary" onClick={install}>Update and restart</button>
          <button onClick={() => setUpdate(null)}>Later</button>
        </div>
      ) : <progress value={progress} aria-label="Download" />}
    </div>
  );
}
