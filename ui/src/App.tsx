// Phase 1 audio test screen. The real board and its look come in Phase 2.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type Device = {
  id: string;
  name: string;
  isInput: boolean;
  isDefault: boolean;
};
type Volume = "mic" | "soundsToMic" | "monitor";

// The cable's own capture side would loop the app into itself, so it is never the default mic.
// Sonar's "Microphone" is fine: it is the real mic after Sonar's noise cancelling, which also
// removes the call leaking from the headset into the mic.
const CABLE = /cable/i;

const VOLUME_LABELS: Record<Volume, string> = {
  mic: "Mic into the cable",
  soundsToMic: "Sounds into the cable",
  monitor: "Sounds on my headset",
};

function firstId(devices: Device[], match: (d: Device) => boolean): string {
  return devices.find(match)?.id ?? "";
}

export function App() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [mic, setMic] = useState("");
  const [cable, setCable] = useState("");
  const [monitor, setMonitor] = useState("");
  const [volumes, setVolumes] = useState<Record<Volume, number>>({
    mic: 100,
    soundsToMic: 100,
    monitor: 100,
  });
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("Stopped");
  const [latency, setLatency] = useState<number | null>(null);

  useEffect(() => {
    invoke<Device[]>("list_devices").then(
      (list) => {
        const inputs = list.filter((d) => d.isInput);
        const outputs = list.filter((d) => !d.isInput);
        setDevices(list);
        setMic(
          firstId(inputs, (d) => d.isDefault && !CABLE.test(d.name)) ||
            firstId(inputs, (d) => !CABLE.test(d.name)),
        );
        setCable(firstId(outputs, (d) => /cable input/i.test(d.name)));
        setMonitor(firstId(outputs, (d) => d.isDefault));
      },
      (e) => setStatus(`Could not list devices: ${e}`),
    );
    const unlisten = listen<number>("latency", (e) => setLatency(e.payload));
    return () => {
      unlisten.then((stop) => stop());
    };
  }, []);

  async function start() {
    setStatus("Startingâ€¦");
    try {
      const rate = await invoke<number>("start_engine", {
        mic,
        cable,
        monitor,
      });
      for (const [which, value] of Object.entries(volumes)) {
        await invoke("set_volume", { which, value: value / 100 });
      }
      setRunning(true);
      setStatus(`Running at ${rate} Hz`);
    } catch (e) {
      setRunning(false);
      setStatus(`Could not start: ${e}`);
    }
  }

  function changeVolume(which: Volume, value: number) {
    setVolumes((v) => ({ ...v, [which]: value }));
    if (running) invoke("set_volume", { which, value: value / 100 });
  }

  const select = (
    label: string,
    value: string,
    onChange: (id: string) => void,
    input: boolean,
  ) => (
    <p>
      <label>
        {label}{" "}
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Chooseâ€¦</option>
          {devices
            .filter((d) => d.isInput === input)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
        </select>
      </label>
    </p>
  );

  const hasCable = devices.some(
    (d) => !d.isInput && /cable input/i.test(d.name),
  );

  return (
    <main>
      <h1>Audio test</h1>
      {select("Real mic", mic, setMic, true)}
      {select("Virtual cable (CABLE Input)", cable, setCable, false)}
      {!hasCable && devices.length > 0 && (
        <p>
          VB-Cable is not installed. Install it from vb-audio.com, restart the
          PC if asked, then restart this app.
        </p>
      )}
      {select("Headset (monitor)", monitor, setMonitor, false)}
      <p>
        <button onClick={start} disabled={!mic || !cable || !monitor}>
          {running ? "Restart audio" : "Start audio"}
        </button>
      </p>
      <p role="status">{status}</p>

      {(Object.keys(VOLUME_LABELS) as Volume[]).map((which) => (
        <p key={which}>
          <label>
            {VOLUME_LABELS[which]}{" "}
            <input
              type="range"
              min={0}
              max={100}
              value={volumes[which]}
              onChange={(e) => changeVolume(which, Number(e.target.value))}
            />{" "}
            {volumes[which]}%
          </label>
        </p>
      ))}

      <p>
        <button onClick={() => invoke("play_test")} disabled={!running}>
          Play test sound
        </button>{" "}
        <button onClick={() => invoke("stop_all")} disabled={!running}>
          Stop all
        </button>
      </p>
      <p>
        Ctrl+Alt+Shift+S plays the test sound too, also while a game has focus.
      </p>
      <p aria-live="polite">
        Last latency: {latency === null ? "â€”" : `${latency.toFixed(1)} ms`}
      </p>
    </main>
  );
}
