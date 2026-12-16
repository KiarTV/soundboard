import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  hotkeyOf,
  type Playing,
  type Snapshot,
  type Sound,
  type Target,
} from "./api";
import { HotkeyDialog } from "./HotkeyDialog";
import { Menu } from "./Menu";
import { Pad } from "./Pad";
import { SettingsDrawer } from "./SettingsDrawer";

type MenuState = { sound: Sound; x: number; y: number };
type HotkeyEdit = { target: Target; label: string };

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [playing, setPlaying] = useState<Record<string, number>>({});
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hotkeyEdit, setHotkeyEdit] = useState<HotkeyEdit | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    api.snapshot().then(setSnap);
    const stops = [
      listen<Snapshot>("snapshot", (e) => setSnap(e.payload)),
      listen<Playing[]>("playing", (e) =>
        setPlaying(
          Object.fromEntries(e.payload.map((p) => [p.key, p.progress])),
        ),
      ),
      listen<number>("latency", (e) => setLatencyMs(e.payload)),
    ];
    return () => {
      stops.forEach((stop) => stop.then((f) => f()));
    };
  }, []);

  const onSnap = useCallback((s: Snapshot) => setSnap(s), []);

  const visible = useMemo(() => {
    if (!snap) return [];
    const q = query.trim().toLowerCase();
    return snap.sounds.filter(
      (s) =>
        (!q || s.name.toLowerCase().includes(q)) &&
        (!favoritesOnly || snap.settings.favorites.includes(s.key)),
    );
  }, [snap, query, favoritesOnly]);

  if (!snap) return <div className="app" />;
  const { settings } = snap;

  async function saveHotkey(
    target: Target,
    combo: string | null,
  ): Promise<string | null> {
    try {
      setSnap(await api.setHotkey(target, combo));
      return null;
    } catch (e) {
      return String(e);
    }
  }

  function menuItems(sound: Sound) {
    const favorite = settings.favorites.includes(sound.key);
    const combo = settings.hotkeys[sound.key];
    const target: Target = { kind: "sound", key: sound.key };
    return [
      {
        label: "Play on my headset only",
        onSelect: () => api.preview(sound.key),
      },
      {
        label: favorite ? "Remove from favorites" : "Add to favorites",
        onSelect: () => api.toggleFavorite(sound.key).then(setSnap),
      },
      {
        label: combo ? "Change hotkey…" : "Set hotkey…",
        onSelect: () => setHotkeyEdit({ target, label: sound.name }),
      },
      ...(combo
        ? [{ label: "Remove hotkey", onSelect: () => saveHotkey(target, null) }]
        : []),
    ];
  }

  const empty = snap.sounds.length === 0;

  return (
    <div className="app">
      <header className="topbar">
        <span className="wordmark">Soundboard</span>
        <input
          type="search"
          className="search"
          placeholder="Search sounds"
          aria-label="Search sounds"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="segmented" role="group" aria-label="Show">
          <button
            type="button"
            aria-pressed={!favoritesOnly}
            onClick={() => setFavoritesOnly(false)}
          >
            All
          </button>
          <button
            type="button"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly(true)}
          >
            Favorites
          </button>
        </div>
        <span className="spacer" />
        <button
          type="button"
          className="mic"
          aria-pressed={snap.micMuted}
          onClick={() => api.toggleMicMute().then(setSnap)}
        >
          <span className="mic-dot" aria-hidden />
          {snap.micMuted ? "Voice muted" : "Voice on"}
        </button>
        <button
          type="button"
          className="btn stop-all"
          onClick={() => api.stopAll()}
        >
          Stop all
        </button>
        <button
          type="button"
          className="btn quiet"
          onClick={() => setSettingsOpen(true)}
        >
          Settings
        </button>
      </header>

      {snap.audioError && !snap.loading && (
        <div className="notice" role="alert">
          <span>{snap.audioError}</span>
          <button
            type="button"
            className="btn small"
            onClick={() => setSettingsOpen(true)}
          >
            Open settings
          </button>
        </div>
      )}
      {snap.failed.length > 0 && (
        <div className="notice quiet">
          <span>
            Could not read{" "}
            {snap.failed.length === 1 ? "this file" : "these files"}:{" "}
            {snap.failed.map(([file, reason]) => (
              <span key={file} title={reason} className="file">
                {file}
              </span>
            ))}
          </span>
        </div>
      )}
      {snap.hotkeyErrors.length > 0 && (
        <div className="notice quiet">
          <span>
            Another app uses {snap.hotkeyErrors.join(", ")}, so{" "}
            {snap.hotkeyErrors.length === 1
              ? "that hotkey does"
              : "those hotkeys do"}{" "}
            nothing here. Pick a different combination.
          </span>
        </div>
      )}

      <main className="board">
        {snap.loading && empty ? (
          <p className="empty-text">Loading sounds…</p>
        ) : empty ? (
          <div className="empty">
            <h1>No sounds yet</h1>
            <p>
              Put MP3, WAV, OGG or FLAC files into your sounds folder, then
              reload.
            </p>
            <div className="row">
              <button
                type="button"
                className="btn primary"
                onClick={() => api.openSoundsFolder()}
              >
                Open sounds folder
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => api.reload().then(setSnap)}
              >
                Reload sounds
              </button>
            </div>
          </div>
        ) : visible.length === 0 ? (
          <p className="empty-text">
            {favoritesOnly && !query
              ? "No favorites yet. Right-click a sound to add it."
              : `No sound matches “${query}”.`}
          </p>
        ) : (
          <div className="grid">
            {visible.map((s) => (
              <Pad
                key={s.key}
                sound={s}
                progress={playing[s.key]}
                combo={settings.hotkeys[s.key] ?? null}
                favorite={settings.favorites.includes(s.key)}
                onPlay={() => api.play(s.key)}
                onMenu={(x, y) => setMenu({ sound: s, x, y })}
              />
            ))}
          </div>
        )}
      </main>

      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.sound)}
          onClose={() => setMenu(null)}
        />
      )}
      {settingsOpen && (
        <SettingsDrawer
          snap={snap}
          latencyMs={latencyMs ?? snap.lastLatencyMs}
          onSnap={onSnap}
          onEditHotkey={(target, label) => setHotkeyEdit({ target, label })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {hotkeyEdit && (
        <HotkeyDialog
          label={hotkeyEdit.label}
          current={hotkeyOf(settings, hotkeyEdit.target)}
          onSave={(combo) => saveHotkey(hotkeyEdit.target, combo)}
          onClose={() => setHotkeyEdit(null)}
        />
      )}
    </div>
  );
}
