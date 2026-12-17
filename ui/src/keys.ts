// Key combos as the Rust side stores them: modifiers + KeyboardEvent.code, e.g. "Ctrl+Alt+KeyA".

const MODIFIERS = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

// Keys that are typed in every app; bound globally on their own they would stop working.
const TYPING_KEY =
  /^(Key[A-Z]|Digit\d|Space|Enter|Tab|Backspace|Minus|Equal|Comma|Period|Slash|Semicolon|Quote|Backquote|BracketLeft|BracketRight|Backslash|Arrow\w+)$/;

type KeyInfo = Pick<
  KeyboardEvent,
  "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

// Keys sent by software (macro tools, SendKeys) often have no code; rebuild it from key.
export function codeOf(e: KeyInfo): string {
  if (e.code && e.code !== "Unidentified") return e.code;
  if (/^[a-z]$/i.test(e.key)) return "Key" + e.key.toUpperCase();
  if (/^\d$/.test(e.key)) return "Digit" + e.key;
  return e.key === " " ? "Space" : e.key;
}
export type Capture = { combo: string } | { error: string } | null;

/** The combo for a keydown, an error to show, or null while only modifiers are held. */
export function comboFromEvent(e: KeyInfo): Capture {
  const code = codeOf(e);
  if (MODIFIERS.has(code) || ["Control", "Alt", "Shift", "Meta"].includes(code))
    return null;
  if (e.metaKey)
    return {
      error: "Windows-key combinations belong to Windows. Pick another.",
    };
  const mods = [
    e.ctrlKey && "Ctrl",
    e.altKey && "Alt",
    e.shiftKey && "Shift",
  ].filter((m): m is string => !!m);
  if (mods.length === 0 && TYPING_KEY.test(code)) {
    return {
      error:
        "Add Ctrl, Alt or Shift. On its own this key would stop working in other apps.",
    };
  }
  return { combo: [...mods, code].join("+") };
}

const NAMES: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num -",
  NumpadMultiply: "Num *",
  NumpadDivide: "Num /",
  NumpadDecimal: "Num .",
  NumpadEnter: "Num Enter",
  PageUp: "Page up",
  CapsLock: "Caps Lock",
  ShiftLeft: "Left Shift",
  ShiftRight: "Right Shift",
  ControlLeft: "Left Ctrl",
  ControlRight: "Right Ctrl",
  AltLeft: "Left Alt",
  AltRight: "Right Alt",
  PageDown: "Page down",
};

/** Keycap labels for a stored combo: "Ctrl+Alt+KeyA" -> ["Ctrl", "Alt", "A"]. */
export function comboKeys(combo: string): string[] {
  return combo.split("+").map(
    (part) =>
      NAMES[part] ??
      part
        .replace(/^Key([A-Z])$/, "$1")
        .replace(/^Digit(\d)$/, "$1")
        .replace(/^Numpad(\d)$/, "Num $1"),
  );
}
