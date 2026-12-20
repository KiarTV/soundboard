import {
  useEffect,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import type { Sound } from "./api";
import { Pencil, Play, Square, Users, X } from "lucide-react";
import { comboKeys } from "./keys";

/** Who has a sound: only this user (one of their files), everyone because this user shared
 * it, or everyone because a friend did. */
export type ShareStatus = "local" | "yours" | "friend";
/** [in the row, in full]. */
const STATUS: Record<ShareStatus, [string, string]> = {
  local: ["Not shared", "Not shared"],
  yours: ["Shared", "Shared by you"],
  friend: ["Friend", "Shared by a friend"],
};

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
  status: ShareStatus;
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
  status,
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
        aria-label={`Play ${sound.name}, ${STATUS[status][1].toLowerCase()}${combo ? `, hotkey ${comboKeys(combo).join(" ")}` : ""}${playing ? ", playing" : ""}`}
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
        <span
          className="row-meta row-status"
          data-status={status}
          title={STATUS[status][1]}
        >
          {status !== "local" && <Users size={12} aria-hidden />}
          {STATUS[status][0]}
        </span>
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
  status: ShareStatus;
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
  /** Takes the user's shared sound off the friends' boards; it stays on this one. */
  onStopSharing: () => Promise<void>;
  onDelete: () => void;
  onClose: () => void;
};

/** Settings for one sound, shown across the list under its row. */
export function SoundEditor(p: EditorProps) {
  // App keys the editor by sound and name, so a rename elsewhere resets this field.
  const [name, setName] = useState(p.sound.name);
  // Delete and Stop sharing ask once more on the button itself instead of a popup.
  const [confirm, setConfirm] = useState<"delete" | "unshare" | null>(null);
  const [busy, setBusy] = useState<"share" | "unshare" | null>(null);
  // Share shares what plays: one of the user's files, or a shared sound they trimmed (as a
  // new sound). An untrimmed shared sound has nothing new to share.
  const shareLabel = !p.canShare
    ? null
    : p.status === "local"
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

  function run(what: "share" | "unshare", action: () => Promise<void>) {
    setBusy(what);
    action().finally(() => setBusy(null));
  }

  return (
    <section className="editor" aria-label={`Edit ${p.sound.name}`}>
      <div className="editor-head">
        <div>
          <h2>{p.sound.name}</h2>
          <span className="muted">
            {STATUS[p.status][1]} · {seconds(p.sound.durationMs)}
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
            className={confirm === "delete" ? "btn danger" : "btn"}
            onClick={() =>
              confirm === "delete" ? p.onDelete() : setConfirm("delete")
            }
            onBlur={() => setConfirm(null)}
          >
            {confirm === "delete"
              ? p.sound.local
                ? "Click again to delete"
                : "Click again: deletes it for everyone"
              : p.deleteLabel}
          </button>
        )}
        <span className="spacer" />
        {p.status === "yours" && (
          <button
            type="button"
            className={confirm === "unshare" ? "btn danger" : "btn"}
            disabled={busy !== null}
            onClick={() =>
              confirm === "unshare"
                ? run("unshare", p.onStopSharing)
                : setConfirm("unshare")
            }
            onBlur={() => setConfirm(null)}
          >
            {busy === "unshare"
              ? "Unsharing…"
              : confirm === "unshare"
                ? "Click again: removes it from friends' boards"
                : "Stop sharing"}
          </button>
        )}
        {shareLabel && (
          <button
            type="button"
            className={p.status === "local" ? "btn primary" : "btn"}
            disabled={busy !== null}
            title={
              p.status === "local"
                ? undefined
                : "Shares your trimmed part as a sound of its own; this one stays as it is."
            }
            onClick={() => run("share", p.onShare)}
          >
            {busy === "share" ? "Sharing…" : shareLabel}
          </button>
        )}
      </div>
    </section>
  );
}
