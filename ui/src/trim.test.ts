import { describe, expect, it } from "vitest";
import {
  columns,
  moveEnd,
  moveStart,
  pan,
  shift,
  soundBounds,
  span,
  tickStep,
  zoom,
} from "./trim";

const l = { duration: 5000, maxMs: Infinity };
const share = { duration: 30000, maxMs: 15000 };

describe("trim edges", () => {
  it("snaps to 10 ms and never crosses the other edge", () => {
    expect(moveStart([0, 3000], 1234, l)).toEqual([1230, 3000]);
    expect(moveStart([0, 3000], 9000, l)).toEqual([2990, 3000]);
    expect(moveEnd([1000, 3000], -50, l)).toEqual([1000, 1010]);
    expect(moveEnd([1000, 3000], 9000, l)).toEqual([1000, 5000]);
  });

  it("keeps shared parts at 15 s at most", () => {
    expect(moveEnd([0, 10000], 20000, share)).toEqual([0, 15000]);
    expect(moveStart([0, 20000], 0, share)).toEqual([5000, 20000]);
    expect(span(1000, 25000, share)).toEqual([1000, 16000]);
    expect(span(20000, 0, share)).toEqual([5000, 20000]);
  });

  it("moves the whole part inside the sound", () => {
    expect(shift([1000, 2000], 500, l)).toEqual([1500, 2500]);
    expect(shift([1000, 2000], 9000, l)).toEqual([4000, 5000]);
    expect(shift([1000, 2000], -9000, l)).toEqual([0, 1000]);
  });

  it("draws a new part in either direction", () => {
    expect(span(2000, 3000, l)).toEqual([2000, 3000]);
    expect(span(3000, 2000, l)).toEqual([2000, 3000]);
    expect(span(2000, 2000, l)).toEqual([2000, 2010]);
    expect(span(5000, 5000, l)).toEqual([4990, 5000]);
  });
});

describe("trim view", () => {
  it("zooms around the cursor and stays inside the sound", () => {
    expect(zoom([0, 5000], 2500, 0.5, 5000)).toEqual([1250, 3750]);
    expect(zoom([0, 5000], 0, 0.5, 5000)).toEqual([0, 2500]);
    expect(zoom([1250, 3750], 2500, 4, 5000)).toEqual([0, 5000]);
    const [a, b] = zoom([0, 5000], 100, 0.0001, 5000);
    expect(b - a).toBe(200);
    expect(pan([0, 1000], -500, 5000)).toEqual([0, 1000]);
    expect(pan([0, 1000], 9000, 5000)).toEqual([4000, 5000]);
  });

  it("spaces time labels and keeps the loudest bar per column", () => {
    expect(tickStep(5000, 600)).toBe(1000);
    expect(tickStep(300, 600)).toBe(50);
    expect(columns([0.1, 0.9, 0.2, 0.3], 4, [0, 4], 2)).toEqual([0.9, 0.3]);
  });

  it("finds the sound between the silence", () => {
    const peaks = [0, 0, 0, 0.5, 0.8, 0.4, 0, 0, 0, 0];
    expect(soundBounds(peaks, 1000)).toEqual([280, 620]);
    expect(soundBounds([0, 0, 0], 300)).toBeNull();
  });
});
