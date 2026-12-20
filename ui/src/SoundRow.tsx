import {
  useEffect,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import type { Sound } from "./api";
import { Pencil, Play, Square, X } from "lucide-react";
import { comboKeys } from "./keys";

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

type RowProps = {
  sound: Sound;
  /** 0..1 while playing. */
  progress: number | undefined;
  combo: string | null;
  owner: string;
  favorite: boolean;
  open: boolean;
  onPlay: () => void;
  onEdit: () => void;
};

/** One sound: click plays it, right-click or Edit opens its settings under the row. */
export function SoundRow({
  sound,
  progress,
  combo,
  owner,
  favorite,
  open,
  onPlay,
  onEdit,
}: RowProps) {
  const playing = progress !== undefined;
  function contextMenu(e: MouseEvent) {
    e.preventDefault();
    onEdit();
  }
  return (
    <div
      className="row-item"
      data-playing={playing || undefined}
      data-open={open || undefined}
      style={
        playing
          ? ({ "--left": Math.max(0, 1 - progress) } as CSSProperties)
          : undefined
      }
      onContextMenu={contextMenu}
    >
      <button
        type="button"
        className="row-play"
        onClick={onPlay}
        aria-label={`Play ${sound.name}${combo ? `, hotkey ${comboKeys(combo).join(" ")}` : ""}${playing ? ", playing" : ""}`}
      >
        <span className="row-icon">
          {playing ? (
            <Square size={12} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={13} fill="currentColor" strokeWidth={0} />
          )}
        </span>
        <span className="row-name">
          {sound.name}
          {favorite && <span className="row-fav"> ★</span>}
        </span>
        <span className="row-meta">{owner}</span>
        <span className="row-meta num">{seconds(sound.durationMs)}</span>
        {combo ? (
          <Keycaps combo={combo} />
        ) : (
          <span className="row-meta">No hotkey</span>
        )}
      </button>
      <button
        type="button"
        className="row-edit"
        aria-expanded={open}
        onClick={onEdit}
      >
        <Pencil size={13} />
        Edit
      </button>
    </div>
  );
}

type EditorProps = {
  sound: Sound;
  owner: string;
  combo: string | null;
  favorite: boolean;
  canRename: boolean;
  canShare: boolean;
  /** Plays only the part the user picked. */
  trimmed: boolean;
  /** Label of the delete button, or null when this user may not delete it. */
  deleteLabel: string | null;
  onRename: (name: string) => void;
  onHotkey: () => void;
  onRemoveHotkey: () => void;
  onFavorite: () => void;
  onListen: () => void;
  onTrim: () => void;
  /** Shares the part that plays; settles once shared or failed. */
  onShare: () => Promise<void>;
  onDelete: () => void;
  onClose: () => void;
};

/** Settings for one sound, shown across the list under its row. */
export function SoundEditor(p: EditorProps) {
  // App keys the editor by sound and name, so a rename elsewhere resets this field.
  const [name, setName] = useState(p.sound.name);
  // Delete asks once more on the button itself instead of a popup.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sharing, setSharing] = useState(false);
  // Share shares what plays: one of the user's files, or a group sound they trimmed (as a
  // new sound). An untrimmed group sound has nothing new to share.
  const shareLabel = !p.canShare
    ? null
    : p.sound.local
      ? "Share with the group"
      : p.trimmed
        ? "Share as a new sound"
        : null;
  const { onClose } = p;
  // Escape closes the editor, unless a dialog (hotkey, trim) is open on top of it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" &&
      !document.querySelector('[aria-modal="true"]') &&
      onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function save() {
    const next = name.trim();
    if (next && next !== p.sound.name) p.onRename(next);
    else setName(p.sound.name);
  }

  return (
    <section className="editor" aria-label={`Edit ${p.sound.name}`}>
      <div className="editor-head">
        <div>
          <h2>{p.sound.name}</h2>
          <span className="muted">
            {p.sound.local
              ? "Only on this PC"
              : p.owner === "You"
                ? "Shared by you"
                : "Shared by the group"}{" "}
            · {seconds(p.sound.durationMs)}
            {p.trimmed && " (trimmed)"}
          </span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close"
          onClick={p.onClose}
        >
          <X size={16} />
        </button>
      </div>
      <label className="field">
        Name
        <input
          value={name}
          maxLength={p.sound.local ? undefined : 40}
          disabled={!p.canRename}
          onChange={(e) => setName(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </label>
      <div className="field">
        Hotkey
        <div className="editor-hotkey">
          {p.combo ? (
            <Keycaps combo={p.combo} />
          ) : (
            <span className="muted">None</span>
          )}
          <span className="spacer" />
          {p.combo && (
            <button
              type="button"
              className="btn small quiet"
              onClick={p.onRemoveHotkey}
            >
              Remove
            </button>
          )}
          <button type="button" className="btn small" onClick={p.onHotkey}>
            {p.combo ? "Change" : "Set hotkey"}
          </button>
        </div>
      </div>
      <div className="editor-actions">
        <button type="button" className="btn" onClick={p.onListen}>
          Listen on my headset
        </button>
        <button type="button" className="btn" onClick={p.onTrim}>
          {p.trimmed ? "Change trim" : "Trim"}
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={p.favorite}
          onClick={p.onFavorite}
        >
          {p.favorite ? "Remove from favorites" : "Add to favorites"}
        </button>
        {p.deleteLabel && (
          <button
            type="button"
            className={confirmDelete ? "btn danger" : "btn"}
            onClick={() =>
              confirmDelete ? p.onDelete() : setConfirmDelete(true)
            }
            onBlur={() => setConfirmDelete(false)}
          >
            {confirmDelete
              ? p.sound.local
                ? "Click again to delete"
                : "Click again: deletes it for everyone"
              : p.deleteLabel}
          </button>
        )}
        <span className="spacer" />
        {shareLabel && (
          <button
            type="button"
            className={p.sound.local ? "btn primary" : "btn"}
            disabled={sharing}
            title={
              p.sound.local
                ? undefined
                : "Your trimmed part goes into the library as its own sound; the original stays."
            }
            onClick={() => {
              setSharing(true);
              p.onShare().finally(() => setSharing(false));
            }}
          >
            {sharing ? "Sharing…" : shareLabel}
          </button>
        )}
      </div>
    </section>
  );
}
