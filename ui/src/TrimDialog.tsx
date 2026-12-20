import { useEffect, useState } from "react";
import { api, type Sound } from "./api";

/** Longest part the shared library takes (ADR 0004). */
const SHARE_MAX_MS = 15_000;
const STEP_MS = 10;

type Props = {
  sound: Sound;
  /** "trim" sets the part that plays; "share" uploads a part to the library. */
  mode: "trim" | "share";
  /** The part picked when the dialog opens, e.g. the current trim. */
  initial?: [number, number];
  /** Returns an error message, or null once done. */
  onSave: (startMs: number, endMs: number) => Promise<string | null>;
  onClose: () => void;
};

const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

/** Pick a part of a sound on its waveform and listen to it first. */
export function TrimDialog({ sound, mode, initial, onSave, onClose }: Props) {
  const share = mode === "share";
  const maxMs = share ? SHARE_MAX_MS : Infinity;
  const [peaks, setPeaks] = useState<number[]>([]);
  // The whole sound, even when it is trimmed; 0 until the waveform is in.
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .soundWaveform(sound.key)
      .then((w) => {
        const [s, e] = initial ?? [0, w.durationMs];
        const from = Math.min(s, w.durationMs - STEP_MS);
        setPeaks(w.peaks);
        setDuration(w.durationMs);
        setStart(Math.max(from, 0));
        setEnd(
          Math.min(Math.max(e, from + STEP_MS), from + maxMs, w.durationMs),
        );
      })
      .catch((e) => setError(String(e)));
    // Only when the dialog opens for a sound; `initial` is a fresh array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sound.key]);

  // Moving one end drags the other along when the part would get too long or empty.
  function moveStart(v: number) {
    setStart(v);
    setEnd((e) => Math.min(Math.max(e, v + STEP_MS), v + maxMs, duration));
  }
  function moveEnd(v: number) {
    setEnd(v);
    setStart((s) => Math.max(Math.min(s, v - STEP_MS), v - maxMs, 0));
  }

  async function save() {
    setBusy(true);
    setError(null);
    const err = await onSave(start, end);
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  const n = Math.max(peaks.length, 1);
  const from = duration ? (start / duration) * n : 0;
  const to = duration ? (end / duration) * n : n;
  const loading = duration === 0;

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
        <h2 id="trim-title">
          {share ? "Share" : "Trim"} “{sound.name}”
        </h2>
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
            disabled={loading}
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
            disabled={loading}
            onChange={(e) => moveEnd(Number(e.target.value))}
          />
          <output>{secs(end)}</output>
        </label>
        <p className="help">
          {((end - start) / 1000).toFixed(1)} s of{" "}
          {(duration / 1000).toFixed(1)} s.{" "}
          {share
            ? "Shared sounds can be 15 s at most and are evened out to the same loudness as the others."
            : "The trim is saved on this PC; the file and the shared library stay as they are. Drag both ends out to use the whole sound again."}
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
            disabled={loading}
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
            onClick={save}
            disabled={busy || loading}
          >
            {busy
              ? share
                ? "Sharing…"
                : "Saving…"
              : share
                ? "Share with everyone"
                : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
