// Math for the trim view: moving the edges, zooming, labelling time and finding the sound.
// All times are ms; a part is [start, end].

export type Range = [number, number];
export type Limits = { duration: number; maxMs: number };

export const STEP_MS = 10;
/** Longest part the shared library takes (ADR 0004). */
export const SHARE_MAX_MS = 15_000;
/** Narrowest view when zoomed in. */
const MIN_VIEW_MS = 200;

const snap = (ms: number) => Math.round(ms / STEP_MS) * STEP_MS;
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(Math.max(v, lo), hi);

/** The start edge moved to `t`; the part stays STEP_MS..maxMs long. */
export function moveStart([, e]: Range, t: number, { maxMs }: Limits): Range {
  return [clamp(snap(t), Math.max(0, e - maxMs), e - STEP_MS), e];
}

/** The end edge moved to `t`; the part stays STEP_MS..maxMs long. */
export function moveEnd([s]: Range, t: number, l: Limits): Range {
  return [s, clamp(snap(t), s + STEP_MS, Math.min(l.duration, s + l.maxMs))];
}

/** The whole part moved by `by`, same length, inside the sound. */
export function shift([s, e]: Range, by: number, { duration }: Limits): Range {
  const from = clamp(snap(s + by), 0, duration - (e - s));
  return [from, from + (e - s)];
}

/** A new part dragged from `anchor` to `t`, in either direction. */
export function span(anchor: number, t: number, l: Limits): Range {
  const a = clamp(snap(anchor), 0, l.duration);
  const b = clamp(snap(t), 0, l.duration);
  if (b >= a) {
    const e = clamp(b, a + STEP_MS, Math.min(l.duration, a + l.maxMs));
    return [Math.min(a, e - STEP_MS), e];
  }
  const s = clamp(b, Math.max(0, a - l.maxMs), a - STEP_MS);
  return [s, Math.max(a, s + STEP_MS)];
}

/** The view zoomed by `factor` (< 1 is in) around `at`, inside the sound. */
export function zoom(
  [v0, v1]: Range,
  at: number,
  factor: number,
  duration: number,
): Range {
  const width = clamp(
    (v1 - v0) * factor,
    Math.min(MIN_VIEW_MS, duration),
    duration,
  );
  const left = clamp(at - (at - v0) * (width / (v1 - v0)), 0, duration - width);
  return [left, left + width];
}

/** The view moved by `by`, same width, inside the sound. */
export function pan([v0, v1]: Range, by: number, duration: number): Range {
  const left = clamp(v0 + by, 0, duration - (v1 - v0));
  return [left, left + (v1 - v0)];
}

/** Ms between time labels, so they are at least ~80 px apart. */
export function tickStep(viewMs: number, widthPx: number): number {
  const min = (viewMs * 80) / Math.max(widthPx, 1);
  const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000];
  return steps.find((s) => s >= min) ?? 60000;
}

/** Loudest bar per column, for `n` columns across the view. */
export function columns(
  peaks: number[],
  duration: number,
  [v0, v1]: Range,
  n: number,
): number[] {
  const perMs = peaks.length / duration;
  return Array.from({ length: n }, (_, i) => {
    const a = Math.floor((v0 + ((v1 - v0) * i) / n) * perMs);
    const b = Math.max(
      a + 1,
      Math.floor((v0 + ((v1 - v0) * (i + 1)) / n) * perMs),
    );
    let m = 0;
    for (let j = a; j < Math.min(b, peaks.length); j++)
      m = Math.max(m, peaks[j]);
    return m;
  });
}

/** The part from the first to the last bar that isn't near-silent, with 20 ms of air. */
export function soundBounds(peaks: number[], duration: number): Range | null {
  const threshold = Math.max(
    0.01,
    peaks.reduce((m, p) => Math.max(m, p), 0) * 0.03,
  );
  const first = peaks.findIndex((p) => p > threshold);
  if (first < 0) return null;
  let last = peaks.length - 1;
  while (peaks[last] <= threshold) last--;
  const bar = duration / peaks.length;
  const s = clamp(
    Math.floor((first * bar - 20) / STEP_MS) * STEP_MS,
    0,
    duration,
  );
  const e = clamp(
    Math.ceil(((last + 1) * bar + 20) / STEP_MS) * STEP_MS,
    0,
    duration,
  );
  return e - s >= STEP_MS ? [s, e] : null;
}

export const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
