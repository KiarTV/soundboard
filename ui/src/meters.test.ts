import { describe, expect, it } from "vitest";
import { MIN_DB, SILENT, step, toDb } from "./Meters";

describe("meter ballistics", () => {
  it("jumps up, then decays at 23.53 dB/s and keeps the peak hold", () => {
    const hit = step(SILENT, -6, -12, 0.033);
    expect(hit.peak).toBe(-6);
    const after = step(hit, MIN_DB, MIN_DB, 0.5);
    expect(after.peak).toBeCloseTo(-6 - 23.53 * 0.5);
    expect(after.hold).toBe(-6);
  });

  it("drops the peak hold after 20 s", () => {
    let b = step(SILENT, -6, -12, 0.033);
    for (let i = 0; i < 21; i++) b = step(b, -40, -40, 1);
    expect(b.hold).toBe(-40);
  });

  it("integrates the RMS over about 0.3 s", () => {
    const b = step(SILENT, -10, -10, 0.15);
    expect(b.mag).toBeCloseTo(MIN_DB + 50 * 0.5 * 0.99);
  });

  it("floors silence at -60 dB", () => {
    expect(toDb(0)).toBe(MIN_DB);
    expect(toDb(1)).toBe(0);
  });
});

describe("volume slider curve", () => {
  it("round-trips the common values and keeps the ends", async () => {
    const { sliderOf, percentOf } = await import("./Settings");
    for (const p of [0, 1, 37, 50, 100, 150, 200, 500, 1000])
      expect(Math.abs(percentOf(sliderOf(p / 100)) - p)).toBeLessThanOrEqual(
        p / 50,
      );
    expect(sliderOf(0.5)).toBe(250);
    expect(sliderOf(1)).toBe(500);
    expect(sliderOf(10)).toBe(1000);
  });
});
