import { useEffect, useRef, useState, type CSSProperties } from "react";
import { listen } from "@tauri-apps/api/event";

// OBS volume meter: scale, zones and ballistics (default "Fast" decay).
export const MIN_DB = -60;
const WARNING_DB = -20;
const ERROR_DB = -9;
const DECAY_DB_PER_S = 23.53;
const PEAK_HOLD_S = 20;
const MAGNITUDE_INTEGRATION_S = 0.3;
const ATTACK_RATE = 0.99;

export type Ballistics = {
  peak: number;
  hold: number;
  holdAge: number;
  mag: number;
};

export const SILENT: Ballistics = {
  peak: MIN_DB,
  hold: MIN_DB,
  holdAge: 0,
  mag: MIN_DB,
};

export const toDb = (amp: number) =>
  amp > 0 ? Math.max(MIN_DB, 20 * Math.log10(amp)) : MIN_DB;

/** One display update, `dt` seconds after the last, for a new peak and RMS in dB. */
export function step(
  b: Ballistics,
  peakDb: number,
  rmsDb: number,
  dt: number,
): Ballistics {
  const peak =
    peakDb >= b.peak ? peakDb : Math.max(b.peak - DECAY_DB_PER_S * dt, peakDb);
  const age = b.holdAge + dt;
  const fresh = peakDb >= b.hold || age > PEAK_HOLD_S;
  const attack = Math.min(1, dt / MAGNITUDE_INTEGRATION_S) * ATTACK_RATE;
  return {
    peak,
    hold: fresh ? peakDb : b.hold,
    holdAge: fresh ? 0 : age,
    mag: b.mag + (rmsDb - b.mag) * attack,
  };
}

const pos = (db: number) =>
  `${((Math.min(0, Math.max(MIN_DB, db)) - MIN_DB) / -MIN_DB) * 100}%`;
const zone = (db: number) =>
  db >= ERROR_DB ? "error" : db >= WARNING_DB ? "warning" : "nominal";
const TICKS = Array.from({ length: -MIN_DB / 5 + 1 }, (_, i) => MIN_DB + i * 5);

/** The levels going into the call, before the limiter, like the OBS audio mixer. */
export function Meters() {
  const [shown, setShown] = useState<[Ballistics, Ballistics]>([
    SILENT,
    SILENT,
  ]);
  const last = useRef<number | null>(null);

  useEffect(() => {
    const stop = listen<[[number, number], [number, number]]>("levels", (e) => {
      const now = performance.now();
      const dt =
        last.current === null ? 0 : Math.min(0.25, (now - last.current) / 1000);
      last.current = now;
      setShown(
        (prev) =>
          e.payload.map(([peak, rms], i) =>
            step(prev[i], toDb(peak), toDb(rms), dt),
          ) as [Ballistics, Ballistics],
      );
    });
    return () => {
      stop.then((f) => f());
    };
  }, []);

  return (
    <footer className="meters">
      <Meter label="Sounds" b={shown[0]} />
      <Meter label="Voice" b={shown[1]} />
      <span />
      <div className="meter-scale" aria-hidden>
        {TICKS.map((db) => (
          <span key={db} style={{ left: pos(db) }}>
            {db}
          </span>
        ))}
      </div>
    </footer>
  );
}

function Meter({ label, b }: { label: string; b: Ballistics }) {
  const style = { "--peak": pos(b.peak) } as CSSProperties;
  return (
    <>
      <span className="meter-label">{label}</span>
      <div
        className="meter-bar"
        role="meter"
        aria-label={`${label} in the call`}
        aria-valuemin={MIN_DB}
        aria-valuemax={0}
        aria-valuenow={Math.round(Math.min(0, b.peak))}
        aria-valuetext={
          b.peak <= MIN_DB ? "silent" : `${Math.round(b.peak)} dB`
        }
        style={style}
      >
        <span className="meter-fill" />
        {b.mag > MIN_DB && (
          <span className="meter-mark meter-mag" style={{ left: pos(b.mag) }} />
        )}
        {b.hold > MIN_DB && (
          <span
            className="meter-mark"
            data-zone={zone(b.hold)}
            style={{ left: pos(b.hold) }}
          />
        )}
      </div>
    </>
  );
}
