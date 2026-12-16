import { describe, expect, it } from "vitest";
import { comboFromEvent, comboKeys } from "./keys";

const key = (
  code: string,
  mods: Partial<
    Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>
  > = {},
  keyName = "",
) => ({
  code,
  key: keyName,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe("comboFromEvent", () => {
  it("builds modifiers + code in a fixed order", () => {
    expect(
      comboFromEvent(key("KeyA", { shiftKey: true, ctrlKey: true })),
    ).toEqual({
      combo: "Ctrl+Shift+KeyA",
    });
  });

  it("waits while only modifiers are held", () => {
    expect(comboFromEvent(key("ControlLeft", { ctrlKey: true }))).toBeNull();
  });

  it("allows F-keys and numpad alone but not typing keys", () => {
    expect(comboFromEvent(key("F9"))).toEqual({ combo: "F9" });
    expect(comboFromEvent(key("Numpad4"))).toEqual({ combo: "Numpad4" });
    expect(comboFromEvent(key("KeyQ"))).toHaveProperty("error");
    expect(comboFromEvent(key("Space"))).toHaveProperty("error");
    expect(comboFromEvent(key("KeyQ", { metaKey: true }))).toHaveProperty(
      "error",
    );
  });

  it("rebuilds the code for keys sent by software", () => {
    expect(
      comboFromEvent(key("", { ctrlKey: true, altKey: true }, "t")),
    ).toEqual({ combo: "Ctrl+Alt+KeyT" });
    expect(comboFromEvent(key("", { altKey: true }, "1"))).toEqual({
      combo: "Alt+Digit1",
    });
    expect(comboFromEvent(key("", {}, "t"))).toHaveProperty("error");
    expect(comboFromEvent(key("", { ctrlKey: true }, "Control"))).toBeNull();
  });
});

describe("comboKeys", () => {
  it("shows readable keycaps", () => {
    expect(comboKeys("Ctrl+Alt+KeyA")).toEqual(["Ctrl", "Alt", "A"]);
    expect(comboKeys("Shift+Digit7")).toEqual(["Shift", "7"]);
    expect(comboKeys("Numpad3")).toEqual(["Num 3"]);
    expect(comboKeys("Ctrl+ArrowUp")).toEqual(["Ctrl", "↑"]);
  });
});
