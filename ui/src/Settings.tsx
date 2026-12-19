import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  ArrowLeft,
  Keyboard,
  UserRound,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import {
  api,
  type PlayMode,
  type Snapshot,
  type Target,
  type VolumeKey,
} from "./api";
import { AccountSection } from "./AccountSection";
import type { Account } from "./account";
import { Keycaps } from "./SoundRow";

type Page = "audio" | "hotkeys" | "account";
const PAGES: [Page, string, LucideIcon][] = [
  ["audio", "Audio", Volume2],
  ["hotkeys", "Hotkeys", Keyboard],
  ["account", "Account", UserRound],
];

const VOLUMES: [VolumeKey, string][] = [
  ["mic", "My voice in the call"],
  ["soundsToMic", "Sounds in the call"],
  ["monitor", "Sounds on my headset"],
];

// Volume goes to 1000% (louder only distorts, see MAX_VOLUME). The first half of the slider is
// 0-100% in even steps, the second half 100-1000% in equal ratios (x2 always takes the same
// distance). The slider snaps to the labelled ticks.
const TRACK = 1000;
const HALF = TRACK / 2;
export const sliderOf = (gain: number) =>
  Math.round(gain <= 1 ? gain * HALF : HALF * (1 + Math.log10(gain)));
export const percentOf = (pos: number) =>
  Math.round(pos <= HALF ? (pos / HALF) * 100 : 100 * 10 ** (pos / HALF - 1));
const TICKS = [0, 25, 50, 75, 100, 200, 500, 1000];
const SNAP = 12;
const snapped = (pos: number) =>
  TICKS.find((t) => Math.abs(sliderOf(t / 100) - pos) <= SNAP) ??
  percentOf(pos);

const MODES: [PlayMode, string][] = [
  ["restart", "Start it again"],
  ["overlap", "Play another copy on top"],
  ["stop", "Stop it"],
];

type Props = {
  snap: Snapshot;
  account: Account | null;
  latencyMs: number | null;
  onSnap: (s: Snapshot) => void;
  onEditHotkey: (target: Target, label: string) => void;
  onClose: () => void;
};

/** Settings as a full page; the bottom bar with the meters stays visible under it. */
export function Settings({
  snap,
  account,
  latencyMs,
  onSnap,
  onEditHotkey,
  onClose,
}: Props) {
  const { settings, devices, activeDevices } = snap;
  const [page, setPage] = useState<Page>("audio");
  const [mic, setMic] = useState(activeDevices.mic ?? "");
  const [cable, setCable] = useState(activeDevices.cable ?? "");
  const [monitor, setMonitor] = useState(activeDevices.monitor ?? "");
  const [restarting, setRestarting] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Focus the page, not a button, so keyboard users start here without a focus ring flashing.
    root.current?.focus();
    api.refreshDevices().then(onSnap);
  }, [onSnap]);

  // Escape goes back to the sounds, unless a dialog (hotkey, trim) is open on top.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) =>
      e.key === "Escape" &&
      !document.querySelector('[aria-modal="true"]') &&
      onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const changed =
    mic !== activeDevices.mic ||
    cable !== activeDevices.cable ||
    monitor !== activeDevices.monitor;

  async function applyDevices() {
    setRestarting(true);
    onSnap(await api.setDevices(mic, cable, monitor));
    setRestarting(false);
  }

  // Written straight into the app's snapshot, so the page shows it again when reopened.
  function changeVolume(which: VolumeKey, percent: number) {
    const volumes = { ...settings.volumes, [which]: percent / 100 };
    onSnap({ ...snap, settings: { ...settings, volumes } });
    api.setVolume(which, percent / 100);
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
    <div className="setting-row">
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

  const audio = (
    <>
      <section>
        <h3>Devices</h3>
        {deviceSelect("Microphone", mic, setMic, true)}
        {deviceSelect("Virtual cable (CABLE Input)", cable, setCable, false)}
        {deviceSelect("Headset", monitor, setMonitor, false)}
        {snap.audioError && <p className="error">{snap.audioError}</p>}
        <div className="row center">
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
          {!changed && snap.audioRunning && (
            <span className="muted">
              In use
              {latencyMs !== null &&
                `. The last sound reached the call ${Math.round(latencyMs)} ms after the press.`}
            </span>
          )}
        </div>
      </section>

      <section>
        <h3>Volume</h3>
        <p className="muted">
          The meters at the bottom show the level going into the call.
          Double-click a slider to set it back to 100%.
        </p>
        {VOLUMES.map(([which, label]) => {
          const pos = sliderOf(settings.volumes[which]);
          const percent = Math.round(settings.volumes[which] * 100);
          return (
            <label key={which} className="field slider">
              <span>{label}</span>
              <input
                type="range"
                min={0}
                max={TRACK}
                value={pos}
                style={{ "--fill": `${pos / 10}%` } as CSSProperties}
                aria-valuetext={`${percent}%`}
                onChange={(e) =>
                  changeVolume(which, snapped(Number(e.target.value)))
                }
                onDoubleClick={() => changeVolume(which, 100)}
              />
              <output>{percent}%</output>
              <div className="slider-ticks" aria-hidden>
                {TICKS.map((t) => (
                  <span
                    key={t}
                    style={
                      { "--at": sliderOf(t / 100) / TRACK } as CSSProperties
                    }
                  >
                    {t}%
                  </span>
                ))}
              </div>
            </label>
          );
        })}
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
    </>
  );

  const hotkeys = (
    <section>
      <h3>Hotkeys that work in every app</h3>
      <div className="setting-rows">
        {hotkeyRow({ kind: "stopAll" }, "Stop all", settings.stopAllHotkey)}
        {hotkeyRow(
          { kind: "muteMic" },
          "Mute my voice",
          settings.muteMicHotkey,
        )}
        {hotkeyRow(
          { kind: "pushToTalk" },
          "Push-to-talk in games",
          settings.pushToTalkKey,
        )}
      </div>
      <p className="muted">
        Push-to-talk: the app holds your game&apos;s talk key while a sound
        plays, so your team hears it. A hotkey for a single sound: open the
        sound with Edit.
      </p>
    </section>
  );

  return (
    <div ref={root} className="settings" tabIndex={-1}>
      <header className="topbar">
        <button type="button" className="btn quiet" onClick={onClose}>
          <ArrowLeft size={15} />
          Sounds
        </button>
        <h1 className="settings-title">Settings</h1>
      </header>
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Settings">
          {PAGES.map(([p, label, Icon]) => (
            <button
              key={p}
              type="button"
              aria-current={page === p ? "page" : undefined}
              onClick={() => setPage(p)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>
        <main className="settings-content">
          <h2>{PAGES.find(([p]) => p === page)?.[1]}</h2>
          {page === "audio" && audio}
          {page === "hotkeys" && hotkeys}
          {page === "account" && <AccountSection account={account} />}
        </main>
      </div>
    </div>
  );
}
