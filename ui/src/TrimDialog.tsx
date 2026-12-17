import { useEffect, useState } from "react";
import { api, type Sound } from "./api";

/** Longest part the shared library takes (ADR 0004). */
const MAX_MS = 15_000;
const STEP_MS = 10;

type Props = {
  sound: Sound;
  /** Returns an error message, or null once the sound is shared. */
  onShare: (startMs: number, endMs: number) => Promise<string | null>;
  onClose: () => void;
};

const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

/** Pick the part of a sound to share, at most 15 s, and listen to it first. */
export function TrimDialog({ sound, onShare, onClose }: Props) {
  const duration = sound.durationMs;
  const [peaks, setPeaks] = useState<number[]>([]);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(Math.min(duration, MAX_MS));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .soundWaveform(sound.key)
      .then((w) => setPeaks(w.peaks))
      .catch((e) => setError(String(e)));
  }, [sound.key]);

  // Moving one end drags the other along when the part would get too long or empty.
  function moveStart(v: number) {
    setStart(v);
    setEnd((e) => Math.min(Math.max(e, v + STEP_MS), v + MAX_MS, duration));
  }
  function moveEnd(v: number) {
    setEnd(v);
    setStart((s) => Math.max(Math.min(s, v - STEP_MS), v - MAX_MS, 0));
  }

  async function share() {
    setBusy(true);
    setError(null);
    const err = await onShare(start, end);
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  const n = Math.max(peaks.length, 1);
  const from = (start / duration) * n;
  const to = (end / duration) * n;

  return (
    <div className="dialog-backdrop" onMouseDown={busy ? undefined : onClose}>
      <div
        className="dialog wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trim-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}
      >
        <h2 id="trim-title">Share “{sound.name}”</h2>
        <svg
          className="waveform"
          viewBox={`0 0 ${n} 100`}
          preserveAspectRatio="none"
          aria-hidden
        >
          {peaks.map((p, i) => {
            const h = Math.max(p * 96, 1);
            return <rect key={i} x={i} y={50 - h / 2} width={0.7} height={h} />;
          })}
          <rect className="cut" x={0} y={0} width={from} height={100} />
          <rect className="cut" x={to} y={0} width={n - to} height={100} />
        </svg>
        <label className="field slider">
          <span>Start</span>
          <input
            type="range"
            min={0}
            max={Math.max(duration - STEP_MS, 0)}
            step={STEP_MS}
            value={start}
            onChange={(e) => moveStart(Number(e.target.value))}
          />
          <output>{secs(start)}</output>
        </label>
        <label className="field slider">
          <span>End</span>
          <input
            type="range"
            min={STEP_MS}
            max={duration}
            step={STEP_MS}
            value={end}
            onChange={(e) => moveEnd(Number(e.target.value))}
          />
          <output>{secs(end)}</output>
        </label>
        <p className="help">
          {((end - start) / 1000).toFixed(1)} s of{" "}
          {(duration / 1000).toFixed(1)} s. Shared sounds can be 15 s at most
          and are evened out to the same loudness as the others.
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn quiet"
            onClick={() =>
              api.previewRange(sound.key, start, end).catch((e) => {
                setError(String(e));
              })
            }
          >
            Listen
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={share}
            disabled={busy}
          >
            {busy ? "Sharing…" : "Share with everyone"}
          </button>
        </div>
      </div>
    </div>
  );
}
