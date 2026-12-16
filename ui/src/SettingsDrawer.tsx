import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  api,
  type PlayMode,
  type Snapshot,
  type Target,
  type VolumeKey,
} from "./api";
import { Keycaps } from "./Pad";

const VOLUMES: [VolumeKey, string][] = [
  ["mic", "My voice in the call"],
  ["soundsToMic", "Sounds in the call"],
  ["monitor", "Sounds on my headset"],
];

const MODES: [PlayMode, string][] = [
  ["restart", "Start it again"],
  ["overlap", "Play another copy on top"],
  ["stop", "Stop it"],
];

type Props = {
  snap: Snapshot;
  latencyMs: number | null;
  onSnap: (s: Snapshot) => void;
  onEditHotkey: (target: Target, label: string) => void;
  onClose: () => void;
};

export function SettingsDrawer({
  snap,
  latencyMs,
  onSnap,
  onEditHotkey,
  onClose,
}: Props) {
  const { settings, devices, activeDevices } = snap;
  const [mic, setMic] = useState(activeDevices.mic ?? "");
  const [cable, setCable] = useState(activeDevices.cable ?? "");
  const [monitor, setMonitor] = useState(activeDevices.monitor ?? "");
  const [volumes, setVolumes] = useState(settings.volumes);
  const [restarting, setRestarting] = useState(false);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    panel.current?.focus();
    api.refreshDevices().then(onSnap);
  }, [onSnap]);

  const changed =
    mic !== activeDevices.mic ||
    cable !== activeDevices.cable ||
    monitor !== activeDevices.monitor;

  async function applyDevices() {
    setRestarting(true);
    onSnap(await api.setDevices(mic, cable, monitor));
    setRestarting(false);
  }

  function changeVolume(which: VolumeKey, percent: number) {
    setVolumes((v) => ({ ...v, [which]: percent / 100 }));
    api.setVolume(which, percent / 100);
  }

  function keyDown(e: KeyboardEvent) {
    if (e.key === "Escape") onClose();
  }

  const deviceSelect = (
    label: string,
    value: string,
    onChange: (id: string) => void,
    input: boolean,
  ) => (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {devices
          .filter((d) => d.isInput === input)
          .map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
      </select>
    </label>
  );

  const hotkeyRow = (target: Target, label: string, combo: string | null) => (
    <div className="hotkey-row">
      <span>{label}</span>
      {combo ? (
        <Keycaps combo={combo} />
      ) : (
        <span className="muted">No hotkey</span>
      )}
      <button
        type="button"
        className="btn small"
        onClick={() => onEditHotkey(target, label)}
      >
        {combo ? "Change" : "Set hotkey"}
      </button>
    </div>
  );

  return (
    <div className="drawer-backdrop" onMouseDown={onClose}>
      <aside
        ref={panel}
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={keyDown}
      >
        <header className="drawer-head">
          <h2 id="settings-title">Settings</h2>
          <button type="button" className="btn quiet" onClick={onClose}>
            Close
          </button>
        </header>

        <section>
          <h3>Audio devices</h3>
          {deviceSelect("Microphone", mic, setMic, true)}
          {deviceSelect("Virtual cable (CABLE Input)", cable, setCable, false)}
          {deviceSelect("Headset", monitor, setMonitor, false)}
          {snap.audioError && <p className="error">{snap.audioError}</p>}
          <button
            type="button"
            className="btn primary"
            onClick={applyDevices}
            disabled={
              !mic ||
              !cable ||
              !monitor ||
              restarting ||
              (!changed && snap.audioRunning)
            }
          >
            {restarting ? "Restarting audio…" : "Use these devices"}
          </button>
          {latencyMs !== null && (
            <p className="muted">
              The last sound reached the call {Math.round(latencyMs)} ms after
              the press.
            </p>
          )}
        </section>

        <section>
          <h3>Volume</h3>
          {VOLUMES.map(([which, label]) => (
            <label key={which} className="field slider">
              <span>{label}</span>
              <input
                type="range"
                min={0}
                max={500}
                step={5}
                value={Math.round(volumes[which] * 100)}
                onChange={(e) => changeVolume(which, Number(e.target.value))}
              />
              <output>{Math.round(volumes[which] * 100)}%</output>
            </label>
          ))}
        </section>

        <section>
          <fieldset>
            <legend>Pressing a sound that is still playing</legend>
            {MODES.map(([mode, label]) => (
              <label key={mode} className="radio">
                <input
                  type="radio"
                  name="play-mode"
                  checked={settings.playMode === mode}
                  onChange={() => api.setPlayMode(mode).then(onSnap)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        </section>

        <section>
          <h3>Hotkeys</h3>
          {hotkeyRow({ kind: "stopAll" }, "Stop all", settings.stopAllHotkey)}
          {hotkeyRow(
            { kind: "muteMic" },
            "Mute my voice",
            settings.muteMicHotkey,
          )}
          <p className="muted">
            Hotkeys for single sounds: right-click a sound.
          </p>
        </section>

        <section>
          <h3>Sounds folder</h3>
          <p className="path">{snap.soundsDir}</p>
          <div className="row">
            <button
              type="button"
              className="btn"
              onClick={() => api.openSoundsFolder()}
            >
              Open folder
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => api.reload().then(onSnap)}
            >
              Reload sounds
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
