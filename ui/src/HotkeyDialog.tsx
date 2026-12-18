import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "./api";
import { codeOf, comboFromEvent } from "./keys";
import { Keycaps } from "./SoundRow";

type Props = {
  /** What the hotkey fires, e.g. "Airhorn" or "Stop all". */
  label: string;
  current: string | null;
  /** Records one key, any key (a game's push-to-talk key), instead of a combination. */
  singleKey?: boolean;
  /** Saves (or removes with null); resolves to an error message, or null when saved. */
  onSave: (combo: string | null) => Promise<string | null>;
  onClose: () => void;
};

export function HotkeyDialog({
  label,
  current,
  singleKey,
  onSave,
  onClose,
}: Props) {
  const [combo, setCombo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLDivElement>(null);

  // Hotkeys are off while recording, so pressing a combo that is already bound reaches here.
  useEffect(() => {
    api.suspendHotkeys(true);
    field.current?.focus();
    return () => {
      api.suspendHotkeys(false);
    };
  }, []);

  function record(e: KeyboardEvent) {
    const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey) return; // keep keyboard navigation
    e.preventDefault();
    if (plain && e.key === "Escape") return onClose();
    if (singleKey) {
      setCombo(codeOf(e));
      setError(null);
      return;
    }
    const result = comboFromEvent(e);
    if (!result) return;
    if ("error" in result) {
      setCombo(null);
      setError(result.error);
    } else {
      setCombo(result.combo);
      setError(null);
    }
  }

  async function save(value: string | null) {
    setSaving(true);
    const err = await onSave(value);
    setSaving(false);
    if (err) setError(err);
    else onClose();
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hotkey-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="hotkey-title">{singleKey ? label : `Hotkey for ${label}`}</h2>
        <div
          ref={field}
          className="key-field"
          tabIndex={0}
          role="textbox"
          aria-label="Press the key combination"
          aria-describedby="hotkey-help"
          onKeyDown={record}
        >
          {combo ? (
            <Keycaps combo={combo} />
          ) : current ? (
            <Keycaps combo={current} />
          ) : (
            "Press keys"
          )}
        </div>
        <p id="hotkey-help" className="help">
          {singleKey
            ? "Press the key your game uses for push-to-talk, and set the game's voice input to CABLE Output."
            : "Works in every app and game. If nothing shows up when you press a combination, another app is already using it."}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {current && (
            <button
              type="button"
              className="btn quiet"
              onClick={() => save(null)}
              disabled={saving}
            >
              Remove hotkey
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => save(combo)}
            disabled={!combo || saving}
          >
            Save hotkey
          </button>
        </div>
      </div>
    </div>
  );
}
