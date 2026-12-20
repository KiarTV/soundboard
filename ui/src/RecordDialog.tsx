import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Circle, Square } from "lucide-react";
import { api, type Device, type Snapshot } from "./api";
import { MIN_DB, toDb } from "./Meters";

const DEVICE_KEY = "recordDevice";

type Props = {
  devices: Device[];
  /** The recording is saved as the user's own sound with this key. */
  onDone: (key: string, snap: Snapshot) => void;
  onClose: () => void;
};

const clock = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Records what plays on an output device: a sound in the browser, a video, anything. */
export function RecordDialog({ devices, onDone, onClose }: Props) {
  const outputs = devices.filter((d) => !d.isInput);
  const [device, setDevice] = useState(() => {
    const saved = localStorage.getItem(DEVICE_KEY);
    return (
      outputs.find((d) => d.id === saved)?.id ??
      outputs.find((d) => d.isDefault)?.id ??
      outputs[0]?.id ??
      ""
    );
  });
  const [phase, setPhase] = useState<"idle" | "recording" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [heard, setHeard] = useState(false);
  const recording = useRef(false);

  useEffect(() => {
    if (phase !== "recording") return;
    const started = Date.now();
    const t = setInterval(() => {
      setSeconds((Date.now() - started) / 1000);
      api.recordingLevel().then((l) => {
        setLevel(l);
        if (l > 0.003) setHeard(true);
      });
    }, 60);
    return () => clearInterval(t);
  }, [phase]);

  // Closing the dialog any way throws a running recording away.
  useEffect(
    () => () => {
      if (recording.current) api.stopRecording(false);
    },
    [],
  );

  async function start() {
    setError(null);
    localStorage.setItem(DEVICE_KEY, device);
    try {
      await api.startRecording(device);
      recording.current = true;
      setSeconds(0);
      setHeard(false);
      setPhase("recording");
    } catch (e) {
      setError(String(e));
    }
  }

  async function stop() {
    recording.current = false;
    setPhase("saving");
    setLevel(0);
    try {
      const saved = await api.stopRecording(true);
      if (saved) onDone(...saved);
      else setPhase("idle");
    } catch (e) {
      setError(String(e));
      setPhase("idle");
    }
  }

  const db = toDb(level);
  const busy = phase !== "idle";

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={phase === "saving" ? undefined : onClose}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="record-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && phase !== "saving") onClose();
        }}
      >
        <h2 id="record-title">Record a sound</h2>
        <p className="help">
          Start, then play the sound in your browser or any app. Everything that
          plays on this device is recorded, so pause music first. Silence at the
          start and end is cut off.
        </p>
        <label className="field">
          <span>Record from</span>
          <select
            value={device}
            disabled={busy}
            onChange={(e) => setDevice(e.target.value)}
          >
            {outputs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <div className="record-level meters" aria-hidden={!busy}>
          <span className="meter-label">
            {phase === "idle" ? "0:00" : clock(seconds)}
          </span>
          <div className="meter-bar">
            <div
              className="meter-fill"
              style={
                {
                  "--peak": `${((db - MIN_DB) / -MIN_DB) * 100}%`,
                } as CSSProperties
              }
            />
          </div>
        </div>
        {phase === "recording" && !heard && seconds > 3 && (
          <p className="help">
            Nothing plays on this device yet. If you hear the sound, it plays on
            another device: pick that one above.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <span className="spacer" />
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={phase === "saving"}
          >
            Cancel
          </button>
          {phase === "idle" ? (
            <button
              type="button"
              className="btn primary"
              onClick={start}
              disabled={!device}
            >
              <Circle size={12} fill="currentColor" strokeWidth={0} />
              Start recording
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={stop}
              disabled={phase === "saving"}
            >
              <Square size={12} fill="currentColor" strokeWidth={0} />
              {phase === "saving" ? "Saving…" : "Stop and keep"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
