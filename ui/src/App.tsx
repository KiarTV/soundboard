import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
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
import { TrimDialog } from "./TrimDialog";
import { useAccount } from "./account";
import { remote, supabase, type LibraryRow } from "./supabase";

type MenuState = { sound: Sound; x: number; y: number };
type HotkeyEdit = { target: Target; label: string };

export function App() {
  const account = useAccount();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [rows, setRows] = useState<LibraryRow[] | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(0);
  const [fileErrors, setFileErrors] = useState<[string, string][]>([]);
  const [dragging, setDragging] = useState(false);
  // Latest session without re-running effects on every token refresh.
  const sessionRef = useRef(account?.session);
  useEffect(() => {
    sessionRef.current = account?.session;
  });
  // undefined while the stored session is read, null when signed out.
  const userId =
    account === undefined ? undefined : (account?.session.user.id ?? null);
  const [playing, setPlaying] = useState<Record<string, number>>({});
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [levels, setLevels] = useState<[number, number]>([0, 0]);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hotkeyEdit, setHotkeyEdit] = useState<HotkeyEdit | null>(null);
  const [trimming, setTrimming] = useState<Sound | null>(null);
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
      listen<[number, number]>("levels", (e) => setLevels(e.payload)),
    ];
    return () => {
      stops.forEach((stop) => stop.then((f) => f()));
    };
  }, []);

  const onSnap = useCallback((s: Snapshot) => setSnap(s), []);

  // The library: load it, hand it to Rust (which downloads what is missing), and again on
  // every insert, rename or delete anyone makes. Signed out, only the user's own sounds show.
  useEffect(() => {
    if (userId === undefined) return;
    let alive = true;
    if (userId === null) {
      api.syncLibrary(null, []).then((next) => alive && setSnap(next));
      return () => {
        alive = false;
      };
    }
    async function sync() {
      const { data, error } = await supabase
        .from("sounds")
        .select("id, name, storage_path, uploader");
      if (!alive) return;
      if (error)
        return setLibraryError(`Could not load the library: ${error.message}`);
      setLibraryError(null);
      setRows(data);
      const sounds = data.map((r) => ({
        id: r.id,
        name: r.name,
        storagePath: r.storage_path,
      }));
      const session = sessionRef.current;
      if (!session) return;
      const next = await api.syncLibrary(remote(session), sounds);
      if (alive) setSnap(next);
    }
    sync();
    const channel = supabase
      .channel("sounds")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "sounds" },
        sync,
      )
      .subscribe();
    return () => {
      alive = false;
      supabase.removeChannel(channel);
    };
  }, [userId]);

  // Files dropped on the window become the user's own sounds; sharing them is a separate step.
  useEffect(() => {
    const stop = getCurrentWebview().onDragDropEvent(async (e) => {
      if (e.payload.type === "enter" || e.payload.type === "over")
        setDragging(true);
      else if (e.payload.type === "leave") setDragging(false);
      else if (e.payload.type === "drop") {
        setDragging(false);
        setFileErrors(await api.addSounds(e.payload.paths));
      }
    });
    return () => {
      stop.then((f) => f());
    };
  }, []);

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
  const profile = account?.profile;
  const isAdmin = profile?.role === "admin";

  async function deleteSound(sound: Sound) {
    const row = rows?.find((r) => r.id === sound.key);
    if (!row || !window.confirm(`Delete “${sound.name}” for everyone?`)) return;
    const { error } = await supabase.from("sounds").delete().eq("id", row.id);
    if (error) return setLibraryError(`Could not delete: ${error.message}`);
    await supabase.storage.from("sounds").remove([row.storage_path]);
  }

  async function deleteLocal(sound: Sound) {
    if (!window.confirm(`Delete “${sound.name}” from this PC?`)) return;
    try {
      setSnap(await api.deleteLocalSound(sound.key));
    } catch (e) {
      setFileErrors([[sound.name, String(e)]]);
    }
  }

  async function rename(sound: Sound) {
    const name = window.prompt("New name", sound.name)?.trim();
    if (!name || name === sound.name) return;
    if (sound.local) {
      try {
        setSnap(await api.renameLocalSound(sound.key, name));
      } catch (e) {
        setFileErrors([[sound.name, String(e)]]);
      }
      return;
    }
    if (name.length > 40)
      return setFileErrors([
        [sound.name, "Names can be 40 characters at most."],
      ]);
    // The new name reaches every board through realtime.
    const { error } = await supabase
      .from("sounds")
      .update({ name })
      .eq("id", sound.key);
    if (error)
      setFileErrors([[sound.name, `Could not rename: ${error.message}`]]);
  }

  async function share(
    sound: Sound,
    startMs: number,
    endMs: number,
  ): Promise<string | null> {
    if (!account) return "Sign in first.";
    setSharing((n) => n + 1);
    try {
      setSnap(
        await api.shareSound(
          remote(account.session),
          account.session.user.id,
          sound.key,
          startMs,
          endMs,
        ),
      );
      return null;
    } catch (e) {
      return String(e);
    } finally {
      setSharing((n) => n - 1);
    }
  }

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
      ...(sound.local
        ? [
            ...(profile?.approved
              ? [
                  {
                    label: "Share with everyone",
                    onSelect: () => setTrimming(sound),
                  },
                ]
              : []),
            { label: "Rename…", onSelect: () => rename(sound) },
            {
              label: "Delete from this PC",
              onSelect: () => deleteLocal(sound),
            },
          ]
        : isAdmin || rows?.find((r) => r.id === sound.key)?.uploader === userId
          ? [
              { label: "Rename…", onSelect: () => rename(sound) },
              {
                label: "Delete from library",
                onSelect: () => deleteSound(sound),
              },
            ]
          : []),
    ];
  }

  const empty = snap.sounds.length === 0;
  const syncing = (userId !== null && rows === null) || snap.loading;

  return (
    <div className="app" data-dragging={dragging || undefined}>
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
          {!snap.activeDevices.cable && (
            <button
              type="button"
              className="btn small"
              onClick={() => api.openVbCable()}
            >
              Get VB-Cable
            </button>
          )}
          <button
            type="button"
            className="btn small"
            onClick={() => setSettingsOpen(true)}
          >
            Open settings
          </button>
        </div>
      )}
      {libraryError && (
        <div className="notice" role="alert">
          <span>{libraryError}</span>
        </div>
      )}
      {sharing > 0 && (
        <div className="notice quiet" role="status">
          <span>
            Sharing {sharing} {sharing === 1 ? "sound" : "sounds"}…
          </span>
        </div>
      )}
      {fileErrors.length > 0 && (
        <div className="notice" role="alert">
          <span>
            {fileErrors.map(([file, reason]) => (
              <span key={file} className="line">
                {file}: {reason}
              </span>
            ))}
          </span>
          <button
            type="button"
            className="btn small"
            onClick={() => setFileErrors([])}
          >
            Dismiss
          </button>
        </div>
      )}
      {snap.failed.length > 0 && (
        <div className="notice quiet">
          <span>
            Could not load{" "}
            {snap.failed.length === 1 ? "this sound" : "these sounds"}:{" "}
            {snap.failed.map(([name, reason]) => (
              <span key={name} title={reason} className="file">
                {name}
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
        {syncing && empty ? (
          <p className="empty-text">Loading sounds…</p>
        ) : empty ? (
          <div className="empty">
            <h1>No sounds yet</h1>
            <p>
              Drop MP3, WAV, OGG or FLAC files onto this window to add them.
              {!account &&
                " Sign in with your email in Settings to get the shared sounds too."}
            </p>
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

      <footer className="meters">
        <Meter label="Sounds" peak={levels[0]} />
        <Meter label="Voice" peak={levels[1]} />
      </footer>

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
          account={account ?? null}
          latencyMs={latencyMs ?? snap.lastLatencyMs}
          onSnap={onSnap}
          onEditHotkey={(target, label) => setHotkeyEdit({ target, label })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {trimming && (
        <TrimDialog
          sound={trimming}
          onShare={(startMs, endMs) => share(trimming, startMs, endMs)}
          onClose={() => setTrimming(null)}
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

const FLOOR_DB = -48;
const CEIL_DB = 12;

/** One level going into the call, before the limiter. Red: the limiter squashes it. */
function Meter({ label, peak }: { label: string; peak: number }) {
  const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  const shown = Math.max(FLOOR_DB, Math.min(CEIL_DB, db));
  const fill = ((shown - FLOOR_DB) / (CEIL_DB - FLOOR_DB)) * 100;
  const zero = (-FLOOR_DB / (CEIL_DB - FLOOR_DB)) * 100;
  const text = db < FLOOR_DB ? "–" : `${Math.round(db)} dB`;
  const style = { "--fill": `${fill}%`, "--zero": `${zero}%` } as CSSProperties;
  return (
    <div
      className="meter"
      role="meter"
      aria-label={`${label} in the call`}
      aria-valuemin={FLOOR_DB}
      aria-valuemax={CEIL_DB}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={db < FLOOR_DB ? "silent" : text}
      data-level={db >= 0 ? "over" : db >= -6 ? "hot" : undefined}
      style={style}
    >
      <span className="meter-label">{label}</span>
      <span className="meter-bar">
        <span className="meter-fill" />
        <span className="meter-zero" />
      </span>
      <span className="meter-value">{text}</span>
    </div>
  );
}
