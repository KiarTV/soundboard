import { useEffect, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";

const HOUR = 60 * 60 * 1000;

/** Offers a new release from GitHub; checks at start and every hour. */
export function UpdateNotice() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const look = () =>
      check()
        .then(setUpdate)
        .catch((e) => console.warn("update check failed", e));
    look();
    const timer = setInterval(look, HOUR);
    return () => clearInterval(timer);
  }, []);

  if (!update || dismissed === update.version) return null;

  async function install(u: Update) {
    setError(null);
    let total = 0;
    let done = 0;
    try {
      // Windows: the installer runs and the app closes; it opens again when done.
      await u.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress") {
          done += e.data.chunkLength;
          setProgress(total ? `${Math.round((done / total) * 100)}%` : "…");
        }
        if (e.event === "Finished") setProgress("Installing…");
      });
    } catch (e) {
      setProgress(null);
      setError(`Update failed: ${e}`);
    }
  }

  return (
    <div className="notice quiet" role="status">
      <span>
        {error ??
          (progress
            ? `Updating to ${update.version}: ${progress}`
            : `Version ${update.version} is out.`)}
      </span>
      {!progress && (
        <>
          <button
            type="button"
            className="btn small"
            onClick={() => install(update)}
          >
            Update now
          </button>
          <button
            type="button"
            className="btn small quiet"
            onClick={() => setDismissed(update.version)}
          >
            Later
          </button>
        </>
      )}
    </div>
  );
}
