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
  favorites: string[];
};

export type Sound = { key: string; name: string; durationMs: number };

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
export type LibrarySound = { id: string; name: string; storagePath: string };

export type Target =
  { kind: "sound"; key: string } | { kind: "stopAll" } | { kind: "muteMic" };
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
  syncLibrary: (remote: Remote, sounds: LibrarySound[]) =>
    invoke<Snapshot>("sync_library", { remote, sounds }),
  uploadSounds: (remote: Remote, userId: string, paths: string[]) =>
    invoke<[string, string][]>("upload_sounds", { remote, userId, paths }),
  openLogin: (url: string, projectUrl: string) =>
    invoke("open_login", { url, projectUrl }),
};

export function hotkeyOf(settings: Settings, target: Target): string | null {
  if (target.kind === "sound") return settings.hotkeys[target.key] ?? null;
  return target.kind === "stopAll"
    ? settings.stopAllHotkey
    : settings.muteMicHotkey;
}
