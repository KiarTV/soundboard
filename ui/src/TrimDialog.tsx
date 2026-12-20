import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { Play, Scissors, Square, ZoomIn, ZoomOut } from "lucide-react";
import { api, type Sound } from "./api";
import {
  columns,
  moveEnd,
  moveStart,
  pan,
  secs,
  shift,
  soundBounds,
  span,
  STEP_MS,
  tickStep,
  zoom,
  type Range,
} from "./trim";

/** Longest part the shared library takes (ADR 0004). */
const SHARE_MAX_MS = 15_000;
/** Columns the waveform is drawn with, whatever the zoom. */
const COLUMNS = 600;

type Props = {
  sound: Sound;
  /** "trim" sets the part that plays; "share" uploads a part to the library. */
  mode: "trim" | "share";
  /** Returns an error message, or null once saved. */
  onTrim: (
    startMs: number,
    endMs: number,
    whole: boolean,
  ) => Promise<string | null>;
  onShare: (
    name: string,
    startMs: number,
    endMs: number,
  ) => Promise<string | null>;
  onClose: () => void;
};

type Drag =
  | { kind: "start" | "end" }
  | { kind: "move"; from: number; range: Range }
  | { kind: "new"; anchor: number };

/** Pick a part of a sound on its waveform: drag the edges or the part, zoom, listen. */
export function TrimDialog({ sound, mode, onTrim, onShare, onClose }: Props) {
  const share = mode === "share";
  // A library sound shared again becomes a new copy; one of the user's files moves there.
  const copy = share && !sound.local;
  const maxMs = share ? SHARE_MAX_MS : Infinity;
  const [wave, setWave] = useState<{
    durationMs: number;
    peaks: number[];
  } | null>(null);
  const [range, setRange] = useState<Range>([0, 0]);
  const [view, setView] = useState<Range>([0, 1]);
  const [name, setName] = useState(
    (copy ? `${sound.name} (trimmed)` : sound.name).slice(0, 40),
  );
  const [play, setPlay] = useState<{
    at: number;
    from: number;
    to: number;
  } | null>(null);
  const [playPos, setPlayPos] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(600);
  const waveRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const duration = wave?.durationMs ?? 0;
  const limits = { duration, maxMs };
  const [start, end] = range;
  const whole = start === 0 && end >= duration;

  useEffect(() => {
    api
      .soundWaveform(sound.key)
      .then((w) => {
        const d = w.durationMs;
        const [s, e] = sound.trim ?? [0, d];
        setWave(w);
        setRange(span(s, e, { duration: d, maxMs }));
        setView([0, d]);
      })
      .catch((e) => setError(String(e)));
  }, [sound, maxMs]);

  useEffect(() => {
    const el = waveRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Moves the playhead along while the part plays on the headset.
  useEffect(() => {
    if (!play) return;
    let raf = 0;
    const tick = () => {
      const at = play.from + (performance.now() - play.at);
      if (at >= play.to) {
        setPlay(null);
        setPlayPos(null);
        return;
      }
      setPlayPos(at);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [play]);

  const cols = useMemo(
    () => (wave ? columns(wave.peaks, wave.durationMs, view, COLUMNS) : []),
    [wave, view],
  );
  const bars = useMemo(
    () =>
      cols.map((p, i) => {
        const h = Math.max(p * 96, 0.8);
        return <rect key={i} x={i} y={50 - h / 2} width={0.72} height={h} />;
      }),
    [cols],
  );

  const [v0, v1] = view;
  const pct = (ms: number) => ((ms - v0) / (v1 - v0)) * 100;
  const clampPct = (ms: number) => Math.min(Math.max(pct(ms), 0), 100);
  const step = tickStep(v1 - v0, width);
  const ticks: number[] = [];
  for (let t = Math.ceil(v0 / step) * step; t <= v1; t += step) ticks.push(t);
  const label = (t: number) =>
    `${(t / 1000).toFixed(step < 100 ? 2 : step < 1000 ? 1 : 0)} s`;

  // Every pointer and wheel handler sits on the waveform itself.
  function timeAt(e: { clientX: number; currentTarget: HTMLElement }) {
    const r = e.currentTarget.getBoundingClientRect();
    return v0 + ((e.clientX - r.left) / r.width) * (v1 - v0);
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!wave || e.button !== 0) return;
    const t = timeAt(e);
    const edge = (e.target as HTMLElement).dataset.edge as
      "start" | "end" | undefined;
    if (edge) drag.current = { kind: edge };
    else if (t > start && t < end)
      drag.current = { kind: "move", from: t, range };
    else {
      drag.current = { kind: "new", anchor: t };
      setRange(span(t, t, limits));
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const t = timeAt(e);
    if (d.kind === "start") setRange((r) => moveStart(r, t, limits));
    else if (d.kind === "end") setRange((r) => moveEnd(r, t, limits));
    else if (d.kind === "move") setRange(shift(d.range, t - d.from, limits));
    else if (d.kind === "new") setRange(span(d.anchor, t, limits));
  }

  function onWheel(e: WheelEvent<HTMLDivElement>) {
    if (!wave) return;
    const sideways = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (sideways) {
      const dir = Math.sign(e.deltaX || e.deltaY);
      setView((v) => pan(v, (v[1] - v[0]) * 0.15 * dir, duration));
    } else {
      setView((v) => zoom(v, timeAt(e), e.deltaY < 0 ? 0.8 : 1.25, duration));
    }
  }

  // Arrow keys move an edge by 10 ms, with Shift by 100 ms.
  function onEdgeKey(edge: "start" | "end", e: KeyboardEvent<HTMLDivElement>) {
    const by = e.shiftKey ? 100 : STEP_MS;
    const at = edge === "start" ? start : end;
    const to =
      e.key === "ArrowLeft" || e.key === "ArrowDown"
        ? at - by
        : e.key === "ArrowRight" || e.key === "ArrowUp"
          ? at + by
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? duration
              : null;
    if (to === null) return;
    e.preventDefault();
    setRange((r) =>
      edge === "start" ? moveStart(r, to, limits) : moveEnd(r, to, limits),
    );
  }

  function listen() {
    if (play) {
      api.stopAll();
      setPlay(null);
      setPlayPos(null);
      return;
    }
    api
      .previewRange(sound.key, start, end)
      .then(() => setPlay({ at: performance.now(), from: start, to: end }))
      .catch((e) => setError(String(e)));
  }

  function zoomToPart() {
    const pad = (end - start) * 0.15 + 20;
    setView(zoom([start - pad, end + pad], start, 1, duration));
  }

  async function save() {
    setBusy(true);
    setError(null);
    const err = share
      ? await onShare(name.trim(), start, end)
      : await onTrim(start, end, whole);
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  const loading = !wave;
  const handle = (edge: "start" | "end", at: number) => (
    <div
      className="trim-handle"
      data-edge={edge}
      role="slider"
      tabIndex={0}
      aria-label={edge === "start" ? "Start" : "End"}
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={at}
      aria-valuetext={secs(at)}
      style={{ left: `${pct(at)}%` }}
      onKeyDown={(e) => onEdgeKey(edge, e)}
    />
  );

  return (
    <div className="dialog-backdrop" onMouseDown={busy ? undefined : onClose}>
      <div
        className="dialog trim"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trim-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) onClose();
          const typing = (e.target as HTMLElement).closest("input, button");
          if (e.key === " " && !typing && !loading) {
            e.preventDefault();
            listen();
          }
        }}
      >
        <h2 id="trim-title">
          {copy ? "Share a trimmed copy of" : share ? "Share" : "Trim"} “
          {sound.name}”
        </h2>
        {share && (
          <label className="field">
            Name in the library
            <input
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}

        <div
          ref={waveRef}
          className="trim-wave"
          data-loading={loading || undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onWheel={onWheel}
        >
          <svg
            viewBox={`0 0 ${COLUMNS} 100`}
            preserveAspectRatio="none"
            aria-hidden
          >
            {bars}
          </svg>
          {!loading && (
            <>
              <div
                className="trim-shade"
                style={{ left: 0, width: `${clampPct(start)}%` }}
              />
              <div
                className="trim-shade"
                style={{ left: `${clampPct(end)}%`, right: 0 }}
              />
              <div
                className="trim-part"
                style={{
                  left: `${pct(start)}%`,
                  width: `${pct(end) - pct(start)}%`,
                }}
              />
              {handle("start", start)}
              {handle("end", end)}
              {playPos !== null && (
                <div
                  className="trim-playhead"
                  style={{ left: `${pct(playPos)}%` }}
                />
              )}
            </>
          )}
        </div>
        <div className="trim-ruler" aria-hidden>
          {ticks.map((t) => (
            <span key={t} style={{ left: `${pct(t)}%` }}>
              {label(t)}
            </span>
          ))}
        </div>

        <div className="trim-tools">
          <button
            type="button"
            className="btn small"
            disabled={loading}
            onClick={listen}
            title="Space"
          >
            {play ? (
              <Square size={12} fill="currentColor" strokeWidth={0} />
            ) : (
              <Play size={13} fill="currentColor" strokeWidth={0} />
            )}
            {play ? "Stop" : "Listen"}
          </button>
          <button
            type="button"
            className="btn small"
            disabled={loading}
            onClick={() => {
              const b = wave && soundBounds(wave.peaks, duration);
              if (b) setRange(span(b[0], b[1], limits));
            }}
          >
            <Scissors size={13} />
            Cut silence
          </button>
          <button
            type="button"
            className="btn small quiet"
            disabled={loading}
            onClick={() => setRange(span(0, duration, limits))}
          >
            Whole sound
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="btn small quiet"
            aria-label="Zoom out"
            disabled={loading || (v0 === 0 && v1 === duration)}
            onClick={() =>
              setView((v) => zoom(v, (v[0] + v[1]) / 2, 2, duration))
            }
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="btn small quiet"
            aria-label="Zoom in"
            disabled={loading}
            onClick={() =>
              setView((v) => zoom(v, (start + end) / 2, 0.5, duration))
            }
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="btn small quiet"
            disabled={loading}
            onClick={zoomToPart}
          >
            Fit part
          </button>
        </div>

        <div className="trim-times">
          <TimeInput
            label="Start"
            ms={start}
            onCommit={(t) => setRange((r) => moveStart(r, t, limits))}
          />
          <span className="trim-length">
            <span className="muted">Length</span> {secs(end - start)}
            <span className="muted"> of {secs(duration)}</span>
          </span>
          <TimeInput
            label="End"
            ms={end}
            onCommit={(t) => setRange((r) => moveEnd(r, t, limits))}
          />
        </div>

        <p className="help">
          Drag the edges or the part, or drag across the waveform for a new
          part. Scroll to zoom, Shift+scroll to move along.{" "}
          {copy
            ? "The copy goes into the library for everyone; the original stays as it is."
            : share
              ? "Shared sounds can be 15 s at most and are evened out to the same loudness as the others."
              : sound.local
                ? "The trim is saved on this PC; the file stays as it is."
                : "The trim is saved to your account, for you only; the shared sound stays as it is."}
        </p>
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
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={save}
            disabled={
              busy || loading || (share && !name.trim()) || (copy && whole)
            }
            title={
              copy && whole ? "Pick a shorter part for the copy" : undefined
            }
          >
            {busy
              ? share
                ? "Sharing…"
                : "Saving…"
              : copy
                ? "Share copy"
                : share
                  ? "Share with everyone"
                  : "Save trim"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A time in seconds to type in; applied on Enter or when leaving the field. */
function TimeInput({
  label,
  ms,
  onCommit,
}: {
  label: string;
  ms: number;
  onCommit: (ms: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    if (draft === null) return;
    const v = Number(draft.replace(",", "."));
    if (Number.isFinite(v)) onCommit(v * 1000);
    setDraft(null);
  }
  return (
    <label className="trim-time">
      {label}
      <input
        inputMode="decimal"
        value={draft ?? (ms / 1000).toFixed(2)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <span className="muted">s</span>
    </label>
  );
}
