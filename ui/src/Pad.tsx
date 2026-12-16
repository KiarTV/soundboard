import type { CSSProperties, MouseEvent } from "react";
import type { Sound } from "./api";
import { comboKeys } from "./keys";

const PAD_COLORS = [
  "#F2B33D",
  "#3CC6B4",
  "#9B8CFF",
  "#F27BA8",
  "#5AB0FF",
  "#B5D86A",
];

/** Stable colour per sound, so a pad keeps its light across restarts. */
function padColor(key: string): string {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PAD_COLORS[h % PAD_COLORS.length];
}

export function Keycaps({ combo }: { combo: string }) {
  return (
    <span className="keycaps">
      {comboKeys(combo).map((k, i) => (
        <kbd key={i}>{k}</kbd>
      ))}
    </span>
  );
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

type Props = {
  sound: Sound;
  /** 0..1 while playing. */
  progress: number | undefined;
  combo: string | null;
  favorite: boolean;
  onPlay: () => void;
  onMenu: (x: number, y: number) => void;
};

export function Pad({
  sound,
  progress,
  combo,
  favorite,
  onPlay,
  onMenu,
}: Props) {
  const playing = progress !== undefined;
  function contextMenu(e: MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    // Opened from the keyboard (menu key, Shift+F10): place it at the pad.
    if (e.clientX === 0 && e.clientY === 0) {
      const r = e.currentTarget.getBoundingClientRect();
      onMenu(r.left + 12, r.top + 12);
    } else {
      onMenu(e.clientX, e.clientY);
    }
  }
  return (
    <button
      type="button"
      className="pad"
      data-playing={playing || undefined}
      style={{ "--pad": padColor(sound.key) } as CSSProperties}
      onClick={onPlay}
      onContextMenu={contextMenu}
      aria-label={`${sound.name}${combo ? `, hotkey ${comboKeys(combo).join(" ")}` : ""}${playing ? ", playing" : ""}`}
    >
      <span className="pad-light" aria-hidden />
      <span className="pad-name">{sound.name}</span>
      <span className="pad-foot" aria-hidden>
        <span className="pad-time">{seconds(sound.durationMs)}</span>
        {favorite && <span className="pad-fav">★</span>}
        {combo && <Keycaps combo={combo} />}
      </span>
      {playing && (
        <span
          className="pad-meter"
          aria-hidden
          style={{ transform: `scaleX(${Math.max(0, 1 - progress)})` }}
        />
      )}
    </button>
  );
}
