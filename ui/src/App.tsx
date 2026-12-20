import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import {
  Circle,
  Mic,
  MicOff,
  Plus,
  Search,
  Settings,
  Square,
} from "lucide-react";
import {
  api,
  hotkeyOf,
  type Playing,
  type Snapshot,
  type Sound,
  type Target,
} from "./api";
import { HotkeyDialog } from "./HotkeyDialog";
import { RecordDialog } from "./RecordDialog";
import { Meters } from "./Meters";
import { Keycaps, SoundEditor, SoundRow, type ShareStatus } from "./SoundRow";
import { Settings as SettingsPage } from "./Settings";
import { TrimDialog } from "./TrimDialog";
import { SHARE_MAX_MS } from "./trim";
import { UpdateNotice } from "./UpdateNotice";
import { useAccount } from "./account";
import { remote, supabase, type LibraryRow } from "./supabase";

/** What Add sound offers; the Rust side converts videos and M4A to WAV. */
const IMPORTABLE = [
  "mp3",
  "wav",
  "ogg",
  "opus",
  "flac",
  "m4a",
  "mp4",
  "m4v",
  "mov",
  "mkv",
  "webm",
];

type Filter = "all" | "favorites" | "shared" | "local";
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["favorites", "Favorites"],
  ["shared", "Shared"],
  ["local", "Not shared"],
];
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
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [hotkeyEdit, setHotkeyEdit] = useState<HotkeyEdit | null>(null);
  const [trimming, setTrimming] = useState<{
    sound: Sound;
    mode: "trim" | "share";
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);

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
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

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
      const [{ data, error }, trims] = await Promise.all([
        supabase.from("sounds").select("id, name, storage_path, uploader"),
        supabase.from("trims").select("sound_id, start_ms, end_ms"),
      ]);
      if (!alive) return;
      const failed = error ?? trims.error;
      if (failed || !data)
        return setLibraryError(
          `Could not load the library: ${failed?.message}`,
        );
      setLibraryError(null);
      setRows(data);
      const trimOf = new Map(
        (trims.data ?? []).map((t) => [
          t.sound_id,
          [t.start_ms, t.end_ms] as [number, number],
        ]),
      );
      const sounds = data.map((r) => ({
        id: r.id,
        name: r.name,
        storagePath: r.storage_path,
        trim: trimOf.get(r.id) ?? null,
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
      // The user's trims, also when changed on another PC.
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trims" },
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

  async function addFiles() {
    const paths = await pickFiles({
      multiple: true,
      filters: [{ name: "Sounds and videos", extensions: IMPORTABLE }],
    });
    if (paths?.length) setFileErrors(await api.addSounds(paths));
  }

  /** Sharing is a sound's status on the one board, not a place: shared sounds are on every
   * friend's board too, the user's own files only here. */
  const statusOf = useCallback(
    (s: Sound): ShareStatus =>
      s.local
        ? "local"
        : rows?.find((r) => r.id === s.key)?.uploader === userId
          ? "yours"
          : "friend",
    [rows, userId],
  );

  const visible = useMemo(() => {
    if (!snap) return [];
    const q = query.trim().toLowerCase();
    return snap.sounds.filter(
      (s) =>
        (!q || s.name.toLowerCase().includes(q)) &&
        (filter === "all" ||
          (filter === "favorites"
            ? snap.settings.favorites.includes(s.key)
            : s.local === (filter === "local"))),
    );
  }, [snap, query, filter]);

  if (!snap) return <div className="app" />;
  const { settings } = snap;
  const profile = account?.profile;
  const isAdmin = profile?.role === "admin";

  async function deleteSound(sound: Sound) {
    const row = rows?.find((r) => r.id === sound.key);
    if (!row) return;
    const { error } = await supabase.from("sounds").delete().eq("id", row.id);
    if (error) return setLibraryError(`Could not delete: ${error.message}`);
    await supabase.storage.from("sounds").remove([row.storage_path]);
  }

  async function deleteLocal(sound: Sound) {
    try {
      setSnap(await api.deleteLocalSound(sound.key));
    } catch (e) {
      setFileErrors([[sound.name, String(e)]]);
    }
  }

  async function rename(sound: Sound, name: string) {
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

  /** Uploads `startMs..endMs` of a sound. The new sound is on the board at once and an open
   * editor follows it there. */
  async function share(
    sound: Sound,
    startMs: number,
    endMs: number,
  ): Promise<string | null> {
    if (!account) return "Sign in first.";
    const uploader = account.session.user.id;
    // A group sound shared again is a new sound: the part this user trimmed.
    const name = sound.local
      ? sound.name
      : `${sound.name.slice(0, 30).trimEnd()} (trimmed)`;
    setSharing((n) => n + 1);
    try {
      const [added, next] = await api.shareSound(
        remote(account.session),
        uploader,
        sound.key,
        name,
        startMs,
        endMs,
      );
      // Marks it as the user's until realtime brings the row.
      setRows((r) =>
        !r || r.some((x) => x.id === added.id)
          ? r
          : [
              ...r,
              {
                id: added.id,
                name: added.name,
                storage_path: added.storagePath,
                uploader,
              },
            ],
      );
      setSnap(next);
      setEditing((open) => (open === sound.key ? added.id : open));
      return null;
    } catch (e) {
      return String(e);
    } finally {
      setSharing((n) => n - 1);
    }
  }

  /** Share shares what plays (the trim, if any); past 15 s the user picks a part first. */
  async function shareNow(sound: Sound) {
    const [start, end] = sound.trim ?? [0, sound.durationMs];
    if (end - start > SHARE_MAX_MS)
      return setTrimming({ sound, mode: "share" });
    const err = await share(sound, start, end);
    if (err) setFileErrors([[sound.name, err]]);
  }

  /** Takes one of the user's shared sounds off the friends' boards; it stays on this one. */
  async function stopSharing(sound: Sound) {
    try {
      // The file comes onto this PC before the shared one goes, so a failed delete loses nothing.
      const [key, next] = await api.unshareSound(sound.key);
      setSnap(next);
      setEditing((open) => (open === sound.key ? key : open));
    } catch (e) {
      return setFileErrors([[sound.name, String(e)]]);
    }
    await deleteSound(sound);
  }

  /** A library sound's trim goes to the account (every PC); a local file's stays on this PC. */
  async function saveTrim(
    sound: Sound,
    startMs: number,
    endMs: number,
    whole: boolean,
  ): Promise<string | null> {
    try {
      if (!sound.local && userId) {
        const trims = supabase.from("trims");
        const { error } = whole
          ? await trims.delete().eq("sound_id", sound.key)
          : await trims.upsert({
              user_id: userId,
              sound_id: sound.key,
              start_ms: startMs,
              end_ms: endMs,
            });
        if (error) return `Could not save the trim: ${error.message}`;
      }
      setSnap(await api.setTrim(sound.key, startMs, endMs));
      return null;
    } catch (e) {
      return String(e);
    }
  }

  async function saveHotkey(
    target: Target,
    combo: string | null,
  ): Promise<string | null> {
    try {
      setSnap(
        await (target.kind === "pushToTalk"
          ? api.setPushToTalk(combo)
          : api.setHotkey(target, combo)),
      );
      return null;
    } catch (e) {
      return String(e);
    }
  }

  function editor(sound: Sound) {
    const target: Target = { kind: "sound", key: sound.key };
    const combo = settings.hotkeys[sound.key] ?? null;
    const status = statusOf(sound);
    const mayEdit = status !== "friend" || isAdmin;
    return (
      <SoundEditor
        key={sound.key + sound.name}
        sound={sound}
        status={status}
        combo={combo}
        favorite={settings.favorites.includes(sound.key)}
        canRename={mayEdit}
        canShare={!!profile?.approved}
        deleteLabel={
          sound.local
            ? "Delete from this PC"
            : mayEdit
              ? "Delete for everyone"
              : null
        }
        onRename={(name) => rename(sound, name)}
        onHotkey={() => setHotkeyEdit({ target, label: sound.name })}
        onRemoveHotkey={() => saveHotkey(target, null)}
        onFavorite={() => api.toggleFavorite(sound.key).then(setSnap)}
        onListen={() => api.preview(sound.key)}
        trimmed={sound.trim !== null}
        onTrim={() => setTrimming({ sound, mode: "trim" })}
        onShare={() => shareNow(sound)}
        onStopSharing={() => stopSharing(sound)}
        onDelete={() => (sound.local ? deleteLocal(sound) : deleteSound(sound))}
        onClose={() => setEditing(null)}
      />
    );
  }

  const empty = snap.sounds.length === 0;
  const playingKeys = Object.keys(playing);
  const nowPlaying =
    playingKeys.length > 1
      ? `${playingKeys.length} sounds`
      : snap.sounds.find((s) => s.key === playingKeys[0])?.name;
  const syncing = (userId !== null && rows === null) || snap.loading;

  return (
    <div className="app" data-dragging={dragging || undefined}>
      {settingsOpen ? (
        <SettingsPage
          snap={snap}
          account={account ?? null}
          latencyMs={latencyMs ?? snap.lastLatencyMs}
          onSnap={onSnap}
          onEditHotkey={(target, label) => setHotkeyEdit({ target, label })}
          onClose={closeSettings}
        />
      ) : (
        <>
          <header className="topbar">
            <span className="wordmark">Soundboard</span>
            <div className="tabs" role="group" aria-label="Show">
              {FILTERS.map(([f, label]) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="search">
              <Search size={15} />
              <input
                type="search"
                placeholder="Search sounds"
                aria-label="Search sounds"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <span className="spacer" />
            <button
              type="button"
              className="btn mic"
              aria-pressed={snap.micMuted}
              onClick={() => api.toggleMicMute().then(setSnap)}
            >
              {snap.micMuted ? <MicOff size={15} /> : <Mic size={15} />}
              {snap.micMuted ? "Voice muted" : "Mute my voice"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={15} />
              Settings
            </button>
          </header>

          <UpdateNotice />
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
            <div className="add-bar">
              <button type="button" className="btn" onClick={addFiles}>
                <Plus size={15} />
                Add sound
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setRecordOpen(true)}
              >
                <Circle size={11} fill="currentColor" strokeWidth={0} />
                Record
              </button>
              <span>
                Add audio or video files, or record a sound while it plays in
                your browser. Dropping files onto the window works too.
              </span>
            </div>
            {syncing && empty ? (
              <p className="empty-text">Loading sounds…</p>
            ) : empty ? (
              <div className="empty">
                <h1>No sounds yet</h1>
                {!account && (
                  <p>
                    Sign in with your email in Settings to get your friends'
                    sounds too.
                  </p>
                )}
              </div>
            ) : visible.length === 0 ? (
              <p className="empty-text">
                {filter === "favorites" && !query
                  ? "No favorites yet. Open a sound with Edit to add it."
                  : query
                    ? `No sound matches “${query}”.`
                    : filter === "shared"
                      ? !account
                        ? "Sign in with your email in Settings to get your friends' sounds and share yours."
                        : profile?.approved
                          ? "Nothing shared yet. Open one of your sounds with Edit and choose Share with the group."
                          : "Nothing shared yet."
                      : filter === "local"
                        ? "Every sound here is shared. Add a sound or record one to have your own."
                        : "Nothing here yet."}
              </p>
            ) : (
              <div className="list">
                {visible.map((s) => {
                  const open = editing === s.key;
                  return (
                    <Fragment key={s.key}>
                      <SoundRow
                        sound={s}
                        progress={playing[s.key]}
                        combo={settings.hotkeys[s.key] ?? null}
                        status={statusOf(s)}
                        favorite={settings.favorites.includes(s.key)}
                        open={open}
                        onPlay={() => api.play(s.key)}
                        onEdit={() => setEditing(open ? null : s.key)}
                      />
                      {open && editor(s)}
                    </Fragment>
                  );
                })}
              </div>
            )}
          </main>
        </>
      )}

      <footer className="bottombar">
        <span className="status" role="status">
          {nowPlaying ? (
            <>
              <span className="status-dot" aria-hidden />
              Playing: {nowPlaying}
            </>
          ) : (
            "Nothing playing"
          )}
        </span>
        <Meters />
        <button
          type="button"
          className="btn stop-all"
          onClick={() => api.stopAll()}
        >
          <Square size={12} fill="currentColor" strokeWidth={0} />
          Stop all
          {settings.stopAllHotkey && <Keycaps combo={settings.stopAllHotkey} />}
        </button>
      </footer>

      {trimming && (
        <TrimDialog
          sound={trimming.sound}
          mode={trimming.mode}
          onTrim={(startMs, endMs, whole) =>
            saveTrim(trimming.sound, startMs, endMs, whole)
          }
          onShare={(startMs, endMs) => share(trimming.sound, startMs, endMs)}
          onClose={() => setTrimming(null)}
        />
      )}
      {recordOpen && (
        <RecordDialog
          devices={snap.devices}
          onDone={(key, next) => {
            setSnap(next);
            setRecordOpen(false);
            const sound = next.sounds.find((s) => s.key === key);
            if (sound) setTrimming({ sound, mode: "trim" });
          }}
          onClose={() => setRecordOpen(false)}
        />
      )}
      {hotkeyEdit && (
        <HotkeyDialog
          label={hotkeyEdit.label}
          current={hotkeyOf(settings, hotkeyEdit.target)}
          singleKey={hotkeyEdit.target.kind === "pushToTalk"}
          onSave={(combo) => saveHotkey(hotkeyEdit.target, combo)}
          onClose={() => setHotkeyEdit(null)}
        />
      )}
    </div>
  );
}
