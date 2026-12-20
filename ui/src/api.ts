// Types and calls for the Rust side (src-tauri/src/lib.rs).
import { invoke } from "@tauri-apps/api/core";

export type Device = {
  id: string;
  name: string;
  isInput: boolean;
  isDefault: boolean;
};
export type DeviceRef = { id: string; name: string };
export type PlayMode = "restart" | "overlap" | "stop";
export type VolumeKey = "mic" | "soundsToMic" | "monitor";

export type Settings = {
  mic: DeviceRef | null;
  cable: DeviceRef | null;
  monitor: DeviceRef | null;
  volumes: Record<VolumeKey, number>;
  playMode: PlayMode;
  hotkeys: Record<string, string>;
  stopAllHotkey: string | null;
  muteMicHotkey: string | null;
  pushToTalkKey: string | null;
  favorites: string[];
};

export type Sound = {
  key: string;
  name: string;
  /** One of the user's own files, not from the shared library. */
  local: boolean;
  /** Length of the part that plays (the trim, if any). */
  durationMs: number;
  /** [startMs, endMs] of the part that plays, when trimmed. */
  trim: [number, number] | null;
};

export type Snapshot = {
  settings: Settings;
  devices: Device[];
  activeDevices: {
    mic: string | null;
    cable: string | null;
    monitor: string | null;
  };
  sounds: Sound[];
  failed: [string, string][];
  hotkeyErrors: string[];
  audioRunning: boolean;
  audioError: string | null;
  loading: boolean;
  micMuted: boolean;
  lastLatencyMs: number | null;
};

type Remote = { url: string; key: string; token: string };
export type LibrarySound = {
  id: string;
  name: string;
  storagePath: string;
  /** The signed-in user's own trim of it. */
  trim: [number, number] | null;
};

export type Target =
  | { kind: "sound"; key: string }
  | { kind: "stopAll" }
  | { kind: "muteMic" }
  // UI only: one key, saved with setPushToTalk.
  | { kind: "pushToTalk" };
export type Playing = { key: string; progress: number };

export const api = {
  snapshot: () => invoke<Snapshot>("snapshot"),
  refreshDevices: () => invoke<Snapshot>("refresh_devices"),
  setDevices: (mic: string, cable: string, monitor: string) =>
    invoke<Snapshot>("set_devices", { mic, cable, monitor }),
  setVolume: (which: VolumeKey, value: number) =>
    invoke("set_volume", { which, value }),
  setPlayMode: (mode: PlayMode) => invoke<Snapshot>("set_play_mode", { mode }),
  play: (key: string) => invoke("play", { key }),
  preview: (key: string) => invoke("preview", { key }),
  stopAll: () => invoke("stop_all"),
  toggleFavorite: (key: string) => invoke<Snapshot>("toggle_favorite", { key }),
  toggleMicMute: () => invoke<Snapshot>("toggle_mic_mute"),
  suspendHotkeys: (suspended: boolean) =>
    invoke("suspend_hotkeys", { suspended }),
  setHotkey: (target: Target, combo: string | null) =>
    invoke<Snapshot>("set_hotkey", { target, combo }),
  setPushToTalk: (code: string | null) =>
    invoke<Snapshot>("set_push_to_talk", { code }),
  /** Signed out: no remote and no sounds, which leaves only the user's own. */
  syncLibrary: (remote: Remote | null, sounds: LibrarySound[]) =>
    invoke<Snapshot>("sync_library", { remote, sounds }),
  addSounds: (paths: string[]) =>
    invoke<[string, string][]>("add_sounds", { paths }),
  deleteLocalSound: (key: string) =>
    invoke<Snapshot>("delete_local_sound", { key }),
  renameLocalSound: (key: string, name: string) =>
    invoke<Snapshot>("rename_local_sound", { key, name }),
  openVbCable: () => invoke("open_vb_cable"),
  /** Records what plays on an output device until stopRecording. */
  startRecording: (device: string) => invoke("start_recording", { device }),
  recordingLevel: () => invoke<number>("recording_level"),
  /** With keep, saves the recording as the user's own sound and returns its key. */
  stopRecording: (keep: boolean) =>
    invoke<[string, Snapshot] | null>("stop_recording", { keep }),
  soundWaveform: (key: string) =>
    invoke<{ durationMs: number; peaks: number[] }>("sound_waveform", { key }),
  previewRange: (key: string, startMs: number, endMs: number) =>
    invoke("preview_range", { key, startMs, endMs }),
  setTrim: (key: string, startMs: number, endMs: number) =>
    invoke<Snapshot>("set_trim", { key, startMs, endMs }),
  /** Brings one of the user's shared sounds back as their own file; returns its new key. */
  unshareSound: (key: string) =>
    invoke<[string, Snapshot]>("unshare_sound", { key }),
  /** Returns the new library sound, already on the board. */
  shareSound: (
    remote: Remote,
    userId: string,
    key: string,
    name: string,
    startMs: number,
    endMs: number,
  ) =>
    invoke<[LibrarySound, Snapshot]>("share_sound", {
      remote,
      userId,
      key,
      name,
      startMs,
      endMs,
    }),
};

export function hotkeyOf(settings: Settings, target: Target): string | null {
  switch (target.kind) {
    case "sound":
      return settings.hotkeys[target.key] ?? null;
    case "stopAll":
      return settings.stopAllHotkey;
    case "muteMic":
      return settings.muteMicHotkey;
    case "pushToTalk":
      return settings.pushToTalkKey;
  }
}
